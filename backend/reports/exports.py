"""Le rapport mensuel en fichier : les chiffres de l'écran, posés sur une A4 ou dans un classeur Excel.

Ni le PDF ni le XLSX ne recalculent quoi que ce soit : ils reçoivent le dictionnaire exact que l'écran
« Rapport mensuel » affiche. Un gérant qui compare sa feuille au moniteur doit retrouver le même franc,
au centime près — c'est aussi ce qui rend la pièce opposable à un associé ou à un comptable.
"""

import calendar
from datetime import date
from decimal import Decimal

from reports.services import jour_lisible, lisible

PAYEMENTS = {
    "cash": "Espèces",
    "card": "Carte bancaire",
    "mobile_money": "Mobile Money",
    "bank": "Virement / chèque",
    "credit": "Crédit client",
}


def _nombre(valeur):
    return Decimal(str(valeur or 0))


def _montant(valeur, devise):
    return "{} {}".format(lisible(valeur), devise).strip()


def _quantite_lisible(valeur):
    """Quantité façon Excel : virgule de milliers, point décimal, jusqu'à 3 décimales sans zéro inutile."""
    texte = f"{_nombre(valeur):,.3f}".rstrip("0").rstrip(".")
    return texte or "0"


def _pourcentage(valeur):
    return "{} %".format(lisible(valeur))


def _part(valeur, total):
    """La part d'un poste dans son total ; vide quand le total est nul, pour n'écrire aucun 0 mensonger."""
    total = _nombre(total)
    if total == 0:
        return "—"
    return _pourcentage(_nombre(valeur) * 100 / total)


def _signifie(valeur):
    """Une évolution en pourcentage, précédée de son signe, ou un tiret si la période d'avant était vide."""
    if valeur is None:
        return "—"
    nombre = _nombre(valeur)
    return "{}{} %".format("+" if nombre > 0 else "", lisible(nombre))


def _rogné(texte, taille):
    """Un libellé trop long ne déborde pas du tableau : il s'arrête sur une ellipse."""
    texte = str(texte or "")
    return texte if len(texte) <= taille else texte[: taille - 1].rstrip() + "…"


def nom_fichier(rapport, extension):
    """rapport-2026-09.pdf quand la période est un mois plein, sinon la période écrite en clair."""
    debut = date.fromisoformat(rapport["periode"]["debut"])
    fin = date.fromisoformat(rapport["periode"]["fin"])
    plein_mois = (
        debut.day == 1
        and debut.month == fin.month
        and debut.year == fin.year
        and fin.day == calendar.monthrange(debut.year, debut.month)[1]
    )
    base = f"rapport-{debut:%Y-%m}" if plein_mois else f"rapport-{debut:%Y-%m-%d}_au_{fin:%Y-%m-%d}"
    return f"{base}.{extension}"


def periode_lisible(rapport):
    return "{} – {}".format(
        jour_lisible(rapport["periode"]["debut"]), jour_lisible(rapport["periode"]["fin"])
    )


def total_recu(achats):
    """La valeur cumulée des réceptions par fournisseur, qui fait seul 100 % dans ce tableau.

    Le montant « Achats de marchandises » vient du ledger de stock et peut différer de la somme des
    réceptions (corrections, retours fournisseurs). Rapporter les parts des fournisseurs à ce ledger
    en afficherait qui s'additionnent à plus de 100 %, ce qu'un comptable refuserait de signer.
    """
    return sum((_nombre(ligne["total"]) for ligne in achats["par_fournisseur"]), Decimal("0"))


class FeuilleA4:
    """Une A4 française : en-tête société, compte de résultat, détail par rayon, achats, alertes de stock."""

    def __init__(self):
        from reportlab.lib import colors
        from reportlab.lib.enums import TA_RIGHT
        from reportlab.lib.pagesizes import A4
        from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
        from reportlab.lib.units import mm
        from reportlab.platypus import KeepTogether, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

        self.A4 = A4
        self.mm = mm
        self.Paragraph = Paragraph
        self.Spacer = Spacer
        self.Table = Table
        self.TableStyle = TableStyle
        self.KeepTogether = KeepTogether
        self.SimpleDocTemplate = SimpleDocTemplate

        self.encre = colors.HexColor("#0f172a")
        self.gris = colors.HexColor("#475569")
        self.delie = colors.HexColor("#e2e8f0")
        self.fond = colors.HexColor("#f1f5f9")
        self.blanc = colors.HexColor("#ffffff")
        self.ardoise = colors.HexColor("#334155")

        base = getSampleStyleSheet()["Normal"]
        self.titre = ParagraphStyle("titre", parent=base, fontSize=15, leading=17,
                                    fontName="Helvetica-Bold", textColor=self.encre)
        self.piece = ParagraphStyle("piece", parent=base, fontSize=11.5, leading=13.5,
                                    fontName="Helvetica-Bold", textColor=self.encre, alignment=TA_RIGHT)
        self.infime = ParagraphStyle("infime", parent=base, fontSize=7.6, leading=9.6, textColor=self.gris)
        self.rubrique = ParagraphStyle("rubrique", parent=base, fontSize=9.6, leading=12,
                                       fontName="Helvetica-Bold", textColor=self.encre)
        self.corps = ParagraphStyle("corps", parent=base, fontSize=8.2, leading=10.4)
        self.corps_droit = ParagraphStyle("corps_droit", parent=self.corps, alignment=TA_RIGHT)
        self.strong = ParagraphStyle("strong", parent=self.corps, fontName="Helvetica-Bold")
        self.strong_droit = ParagraphStyle("strong_droit", parent=self.strong, alignment=TA_RIGHT)
        self.entete = ParagraphStyle("entete", parent=base, fontSize=7.4, leading=9,
                                     fontName="Helvetica-Bold", textColor=self.blanc)
        self.entete_droit = ParagraphStyle("entete_droit", parent=self.entete, alignment=TA_RIGHT)

    def ecrire(self, tampon, rapport, contexte):
        feuille = self.SimpleDocTemplate(
            tampon,
            pagesize=self.A4,
            leftMargin=16 * self.mm,
            rightMargin=16 * self.mm,
            topMargin=14 * self.mm,
            bottomMargin=16 * self.mm,
            title="Rapport {} – {}".format(contexte["entreprise"], periode_lisible(rapport)),
            author=contexte["entreprise"],
        )
        pieces = [self._en_tete(rapport, contexte), self.Spacer(1, 10)]
        pieces += self._bloc_compte(rapport, contexte)
        pieces += [self.Paragraph(self._controle(rapport, contexte), self.infime), self.Spacer(1, 12)]
        pieces += self._ventes(rapport, contexte)
        pieces += self._produits(rapport, contexte)
        pieces += self._achats(rapport, contexte)
        pieces += self._depenses(rapport, contexte)
        pieces += self._stock(rapport, contexte)
        pieces += self._comparaison(rapport, contexte)
        pieces += self._alertes(rapport, contexte)
        pieces += self._analyse(rapport)
        feuille.build(pieces, canvasmaker=_compteur_de_pages(
            "{} · {} · NetPharma+ — fabricefb · +243 999 071 754".format(
                contexte["entreprise"], periode_lisible(rapport)
            )
        ))

    # -- briques de mise en page -------------------------------------------

    def _en_tete(self, rapport, contexte):
        gauche = [self.Paragraph(_rogné(contexte["entreprise"], 60), self.titre)]
        for texte in (
            ", ".join(x for x in (contexte["adresse"], contexte["ville"]) if x),
            " · ".join(x for x in (contexte["telephone"], contexte["email"]) if x),
            contexte["immatriculation"],
        ):
            if texte:
                gauche.append(self.Paragraph(texte, self.infime))
        gauche.append(self.Paragraph("<b>Établissement(s) :</b> {}".format(
            " · ".join(contexte["etablissements"]) or "—"), self.infime))
        droite = [
            self.Paragraph("RAPPORT MENSUEL", self.piece),
            self.Paragraph(periode_lisible(rapport), self.infime),
            self.Paragraph("{} jour(s) · fuseau {}".format(
                rapport["periode"]["jours"], rapport["perimetre"]["fuseau"]), self.infime),
            self.Paragraph("Montants en {}".format(contexte["devise"]), self.infime),
        ]
        return self.Table(
            [[gauche, droite]],
            colWidths=[112 * self.mm, 66 * self.mm],
            style=self.TableStyle(
                [
                    ("VALIGN", (0, 0), (-1, -1), "TOP"),
                    ("LINEBELOW", (0, 0), (-1, -1), 1.4, self.encre),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
                    ("LEFTPADDING", (0, 0), (-1, -1), 0),
                    ("RIGHTPADDING", (0, 0), (-1, -1), 0),
                ]
            ),
        )

    def _tableau(self, en_tete, lignes, largeurs, droites=(), gras=()):
        corps = [
            [
                self.Paragraph(str(cellule), self.entete_droit if index in droites else self.entete)
                for index, cellule in enumerate(en_tete)
            ]
        ]
        for numero, ligne in enumerate(lignes):
            corps.append(
                [
                    self.Paragraph(
                        str(cellule),
                        self._style(index in droites, numero in gras),
                    )
                    for index, cellule in enumerate(ligne)
                ]
            )
        style = [
            ("VALIGN", (0, 0), (-1, -1), "TOP"),
            ("BACKGROUND", (0, 0), (-1, 0), self.ardoise),
            ("LINEBELOW", (0, 0), (-1, -2), 0.25, self.delie),
            ("LINEBELOW", (0, -1), (-1, -1), 0.8, self.encre),
            ("TOPPADDING", (0, 0), (-1, -1), 3),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
            ("LEFTPADDING", (0, 0), (-1, -1), 4),
            ("RIGHTPADDING", (0, 0), (-1, -1), 4),
            ("ROWBACKGROUNDS", (0, 1), (-1, -2), [self.blanc, self.fond]),
        ]
        for numero in gras:
            style.append(("BACKGROUND", (0, numero + 1), (-1, numero + 1), self.fond))
            style.append(("LINEBELOW", (0, numero + 1), (-1, numero + 1), 0.6, self.encre))
        return self.Table(
            corps,
            colWidths=[largeur * self.mm for largeur in largeurs],
            style=self.TableStyle(style),
        )

    def _style(self, droite, gras):
        if gras:
            return self.strong_droit if droite else self.strong
        return self.corps_droit if droite else self.corps

    def _bloc(self, titre, entete, lignes, largeurs, droites=(), gras=()):
        return [
            self.KeepTogether(
                [
                    self.Paragraph(titre, self.rubrique),
                    self.Spacer(1, 4),
                    self._tableau(entete, lignes, largeurs, droites=droites, gras=gras),
                ]
            ),
            self.Spacer(1, 8),
        ]

    def _synthese(self, titre, lignes):
        return self._bloc(titre, ("Indicateur", "Valeur"), lignes, [118, 60], droites=(1,))

    def _vide(self, titre):
        """Une section sans matière ne doit pas disparaître : le gérant doit voir qu'elle est vide."""
        return [
            self.Paragraph(titre, self.rubrique),
            self.Spacer(1, 3),
            self.Paragraph("Aucun élément sur la période.", self.infime),
            self.Spacer(1, 8),
        ]

    # -- sections ----------------------------------------------------------

    def _bloc_compte(self, rapport, contexte):
        compte = rapport["resultat"]
        chiffre = _nombre(compte["chiffre_affaires"])
        devise = contexte["devise"]
        lignes = [
            ("Chiffre d’affaires", _montant(compte["chiffre_affaires"], devise), _part(chiffre, chiffre)),
            ("Stock initial (premier jour de la période)", _montant(compte["stock_initial"], devise),
             _part(compte["stock_initial"], chiffre)),
            ("Achats de marchandises reçus", _montant(compte["achats"], devise), _part(compte["achats"], chiffre)),
            ("Autres entrées de marchandise", _montant(compte["autres_entrees"], devise),
             _part(compte["autres_entrees"], chiffre)),
            ("Total des entrées de marchandise", _montant(compte["entrees_de_marchandise"], devise),
             _part(compte["entrees_de_marchandise"], chiffre)),
            ("Stock final (dernier jour de la période)", _montant(compte["stock_final"], devise),
             _part(compte["stock_final"], chiffre)),
            ("Coût des marchandises vendues", _montant(compte["cout_marchandises_vendues"], devise),
             _part(compte["cout_marchandises_vendues"], chiffre)),
            ("Bénéfice brut", _montant(compte["benefice_brut"], devise), _pourcentage(compte["marge_brute"])),
            ("Taux de marque", "—", _pourcentage(compte["taux_de_marque"])),
            ("Dépenses d’exploitation", _montant(compte["depenses_exploitation"], devise),
             _part(compte["depenses_exploitation"], chiffre)),
        ]
        libelle = "PERTE NETTE" if compte["situation"] == "perte" else "BÉNÉFICE NET"
        lignes.append((libelle, _montant(compte["benefice_net"], devise), _pourcentage(compte["marge_nette"])))
        return self._bloc(
            "Compte de résultat",
            ("Poste", "Montant", "Part du chiffre d’affaires"),
            lignes,
            [106, 40, 32],
            droites=(1, 2),
            gras=(len(lignes) - 1,),
        )

    def _controle(self, rapport, contexte):
        ecart = _nombre(rapport["resultat"]["ecart_cout"])
        if ecart == 0:
            return ("Contrôle du coût : le coût des marchandises vendues rejoint, au centime près, "
                    "le coût porté par les lignes de vente.")
        return (
            "Contrôle du coût : un écart de {} sépare le coût des marchandises vendues du coût porté par "
            "les lignes de vente (mouvements de stock non vendus, casse, saisies).".format(
                _montant(abs(ecart), contexte["devise"])
            )
        )

    def _ventes(self, rapport, contexte):
        devise = contexte["devise"]
        ventes = rapport["ventes"]
        tickets = _nombre(ventes["transactions"])
        record = ventes["jour_record"]
        synthese = [
            ("Chiffre d’affaires", _montant(ventes["total"], devise)),
            ("Nombre de tickets", "{:d}".format(int(tickets))),
            ("Ticket moyen", _montant(chiffre_ou_zero(ventes["total"], tickets), devise)),
            ("Jours d’activité", str(ventes["jours_actifs"])),
            ("Chiffre d’affaires par jour actif", _montant(ventes["moyenne_par_jour"], devise)),
            ("Encaissé", _montant(ventes["encaisse"], devise)),
            ("Crédit accordé aux clients", _montant(ventes["credit_accorde"], devise)),
            ("Remises consenties", _montant(ventes["remises"], devise)),
            ("Taxe collectée", _montant(ventes["taxe"], devise)),
            ("Retours", "{} pour {}".format(
                ventes["retours"]["nombre"], _montant(ventes["retours"]["montant"], devise))),
            (
                "Meilleure journée",
                "{} — {}".format(jour_lisible(record["date"]), _montant(record["total"], devise))
                if record
                else "—",
            ),
        ]
        pieces = self._synthese("Ventes sur la période", synthese)
        pieces += self._section(
            "Ventes par rayon",
            ("Rayon", "Unités", "Montant", "Part du chiffre d’affaires"),
            [[rayon["categorie"], _quantite_lisible(rayon["unites"]), _montant(rayon["total"], devise),
              _part(rayon["total"], ventes["total"])] for rayon in ventes["par_rayon"][:25]],
            [62, 22, 44, 50],
            droites=(1, 2, 3),
        )
        pieces += self._section(
            "Ventes par caissier",
            ("Caissier", "Tickets", "Montant", "Part du chiffre d’affaires"),
            [[caissier["nom"], str(caissier["transactions"]), _montant(caissier["total"], devise),
              _part(caissier["total"], ventes["total"])] for caissier in ventes["par_caissier"][:25]],
            [62, 22, 44, 50],
            droites=(1, 2, 3),
        )
        pieces += self._section(
            "Règlements",
            ("Mode de règlement", "Paiements", "Montant", "Part encaissée"),
            [[PAYEMENTS.get(reglement["mode"], reglement["mode"]), str(reglement["nombre"]),
              _montant(reglement["total"], devise), _part(reglement["total"], ventes["encaisse"])]
             for reglement in ventes["par_reglement"]],
            [62, 22, 44, 50],
            droites=(1, 2, 3),
        )
        return pieces

    def _produits(self, rapport, contexte):
        devise = contexte["devise"]
        pieces = self._section(
            "Produits les plus vendus",
            ("Référence", "Désignation", "Unités", "Chiffre d’affaires"),
            [[ligne["sku"], _rogné(ligne["nom"], 46), _quantite_lisible(ligne["unites"]), _montant(ligne["total"], devise)]
             for ligne in rapport["ventes"]["par_produit"][:20]],
            [26, 90, 20, 42],
            droites=(2, 3),
        )
        pieces += self._section(
            "Marges les plus fortes",
            ("Référence", "Désignation", "Bénéfice", "Marge"),
            [[ligne["sku"], _rogné(ligne["nom"], 46), _montant(ligne["benefice"], devise), _pourcentage(ligne["marge"])]
             for ligne in rapport["produits"]["forte_marge"][:20]],
            [26, 90, 30, 32],
            droites=(2, 3),
        )
        return pieces

    def _achats(self, rapport, contexte):
        devise = contexte["devise"]
        achats = rapport["achats"]
        recus = total_recu(achats)
        pieces = self._synthese(
            "Achats de marchandises",
            [
                ("Valeur des réceptions valorisées", _montant(achats["marchandises"], devise)),
                ("Réceptions", str(achats["receptions"])),
                ("Factures distinctes", str(achats["factures"])),
                ("Bons de commande", str(achats["commandes"])),
            ],
        )
        pieces += self._section(
            "Achats par fournisseur",
            ("Fournisseur", "Réceptions", "Montant", "Part des réceptions"),
            [[_rogné(ligne["fournisseur"], 52), str(ligne["receptions"]), _montant(ligne["total"], devise),
              _part(ligne["total"], recus)] for ligne in achats["par_fournisseur"][:25]],
            [82, 22, 40, 34],
            droites=(1, 2, 3),
        )
        return pieces

    def _depenses(self, rapport, contexte):
        devise = contexte["devise"]
        depenses = rapport["depenses"]
        pieces = self._section(
            "Dépenses d’exploitation par famille",
            ("Famille", "Écritures", "Montant", "Part des dépenses"),
            [[ligne["libelle"], str(ligne["nombre"]), _montant(ligne["total"], devise),
              _part(ligne["total"], depenses["total"])] for ligne in depenses["par_famille"]],
            [78, 22, 40, 38],
            droites=(1, 2, 3),
        )
        pieces += self._section(
            "Détail des dépenses",
            ("Date", "Libellé", "Famille", "Montant"),
            [[ligne["date"], _rogné(ligne["libelle"], 60), ligne["famille"], _montant(ligne["montant"], devise)]
             for ligne in depenses["detail"][:40]],
            [22, 88, 38, 30],
            droites=(3,),
        )
        return pieces

    def _stock(self, rapport, contexte):
        devise = contexte["devise"]
        inventaire = rapport["inventaire"]
        pieces = self._synthese(
            "Stock et mouvements",
            [
                ("Valeur du stock initial", _montant(inventaire["stock_initial"], devise)),
                ("Valeur du stock final", _montant(inventaire["stock_final"], devise)),
                ("Entrées valorisées", _montant(inventaire["entrees"], devise)),
                ("Sorties valorisées", _montant(inventaire["sorties"], devise)),
                ("Références en stock", "{} au premier jour, {} au dernier".format(
                    inventaire["references_initiales"], inventaire["references_finales"])),
                ("Unités en stock", "{} au premier jour, {} au dernier".format(
                    _quantite_lisible(inventaire["unites_initiales"]), _quantite_lisible(inventaire["unites_finale"]))),
                ("Écarts d’inventaire", _montant(inventaire["ecarts_inventaire"], devise)),
                ("Pertes constatées", _montant(inventaire["pertes_constatees"], devise)),
            ],
        )
        pieces += self._section(
            "Mouvements par nature",
            ("Nature", "Quantité", "Valeur"),
            [[ligne["nature"], _quantite_lisible(ligne["quantite"]), _montant(ligne["valeur"], devise)]
             for ligne in inventaire["par_nature"]],
            [108, 35, 35],
            droites=(1, 2),
        )
        return pieces

    def _comparaison(self, rapport, contexte):
        comparaison = rapport["comparaison"]
        precedent = comparaison["periode_precedente"]
        lignes = []
        for clef, libelle in (
            ("ventes", "Chiffre d’affaires"),
            ("achats", "Achats de marchandises"),
            ("depenses", "Dépenses d’exploitation"),
            ("benefice_brut", "Bénéfice brut"),
            ("benefice_net", "Bénéfice net"),
            ("stock_final", "Valeur du stock en fin de période"),
        ):
            ligne = comparaison[clef]
            lignes.append(
                (libelle, _montant(ligne["precedent"], contexte["devise"]),
                 _montant(ligne["actuel"], contexte["devise"]), _signifie(ligne["evolution"]))
            )
        tickets = comparaison["transactions"]
        lignes.append(
            ("Nombre de tickets", "{:d}".format(tickets["precedent"]), "{:d}".format(tickets["actuel"]),
             _signifie(tickets["evolution"]))
        )
        return self._bloc(
            "Comparaison avec la période précédente ({} – {})".format(
                jour_lisible(precedent["debut"]), jour_lisible(precedent["fin"])
            ),
            ("Indicateur", "Période précédente", "Période actuelle", "Évolution"),
            lignes,
            [64, 40, 40, 34],
            droites=(1, 2, 3),
        )

    def _alertes(self, rapport, contexte):
        stocks = rapport["produits"]
        pieces = []
        for clef, titre in (
            ("rupture", "Références en rupture de stock"),
            ("dormants", "Références sans aucune vente depuis 45 jours"),
        ):
            pieces += self._section(
                titre,
                ("Référence", "Désignation", "Établissement", "Valeur immobilisée"),
                [[ligne["sku"], _rogné(ligne["nom"], 40), _rogné(ligne["branche"], 26),
                  _montant(ligne["valeur"], contexte["devise"])] for ligne in stocks[clef][:20]],
                [26, 74, 42, 36],
                droites=(3,),
            )
        pieces += self._section(
            "Stock qui dort plus de 90 jours",
            ("Référence", "Désignation", "Couverture", "Valeur"),
            [[ligne["sku"], _rogné(ligne["nom"], 40), "{} jours".format(ligne["jours_de_couverture"]),
              _montant(ligne["valeur"], contexte["devise"])] for ligne in stocks["faible_rotation"][:20]],
            [26, 74, 42, 36],
            droites=(2, 3),
        )
        return pieces

    def _analyse(self, rapport):
        pieces = [self.Paragraph("Analyse automatique", self.rubrique), self.Spacer(1, 4)]
        for phrase in rapport["analyse"]:
            pieces.append(self.Paragraph("• {}".format(phrase.replace("&", "&amp;").replace("<", "&lt;")), self.corps))
            pieces.append(self.Spacer(1, 2))
        return pieces

    def _section(self, titre, en_tete, lignes, largeurs, droites=()):
        if not lignes:
            return self._vide(titre)
        return self._bloc(titre, en_tete, lignes, largeurs, droites=droites)


def chiffre_ou_zero(total, tickets):
    return _nombre(total) / tickets if tickets else Decimal("0")


def _compteur_de_pages(pied):
    """Le pied de page porte le total : une pièce comptable se cite « page 3 sur 7 »."""
    from reportlab.lib import colors
    from reportlab.lib.units import mm
    from reportlab.pdfgen import canvas

    class FeuilleNumerotee(canvas.Canvas):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, **kwargs)
            self.pages_en_attente = []

        def showPage(self):
            self.pages_en_attente.append(dict(self.__dict__))
            self._startPage()

        def save(self):
            total = len(self.pages_en_attente)
            for etat in self.pages_en_attente:
                self.__dict__.update(etat)
                self._pied(total)
                super().showPage()
            super().save()

        def _pied(self, total):
            largeur = self._pagesize[0]
            self.setFont("Helvetica", 7)
            self.setFillColor(colors.HexColor("#64748b"))
            self.drawString(16 * mm, 10 * mm, _rogné(pied, 150))
            self.drawRightString(largeur - 16 * mm, 10 * mm, "Page {} sur {}".format(self._pageNumber, total))

    return FeuilleNumerotee


def pdf(rapport, contexte):
    """Les octets du PDF, produits en mémoire : aucune écriture sur disque pour un simple téléchargement."""
    from io import BytesIO

    tampon = BytesIO()
    FeuilleA4().ecrire(tampon, rapport, contexte)
    return tampon.getvalue()


# -- classeur Excel --------------------------------------------------------
# Les montants partent en vrais nombres, pas en chaînes déjà jolies : le comptable doit pouvoir
# trier, sommer et contester une ligne. L'écriture Excel (virgule de milliers, point décimal)
# vient du format de cellule.


def _texte(valeur):
    return ("texte", str(valeur if valeur not in (None, "") else "—"))


def _argent(valeur):
    return ("argent", float(_nombre(valeur)))


def _quantite(valeur):
    return ("quantite", float(_nombre(valeur)))


def _entier(valeur):
    return ("entier", int(_nombre(valeur)))


def _taux(valeur):
    return ("taux", None if valeur is None else float(_nombre(valeur)))


def _part_num(valeur, total):
    total = _nombre(total)
    if total == 0:
        return _texte("—")
    return _taux(_nombre(valeur) * 100 / total)


class FeuilleExcel:
    """Une feuille du classeur : quelques lignes d'en-tête, puis des blocs alignés sur les mêmes colonnes."""

    def __init__(self, classeur, styles, nom, lignes_d_en_tete, largeurs):
        from openpyxl.utils import get_column_letter

        self.styles = styles
        self.onglet = classeur.create_sheet(nom)
        for index, largeur in enumerate(largeurs, start=1):
            self.onglet.column_dimensions[get_column_letter(index)].width = largeur
        self.ligne = 0
        for index, texte in enumerate(lignes_d_en_tete):
            self._note(texte, "titre" if index == 0 else "note")
            if index == 0:
                self._saut()

    def bloc(self, entete, lignes):
        """Un tableau : en-tête sur fond ardoise, puis les lignes. Le premier en-tête reste figé."""
        self._saut()
        numero = self._suivante()
        for colonne, titre in enumerate(entete, start=1):
            cellule = self.onglet.cell(row=numero, column=colonne, value=titre)
            cellule.font = self.styles["entete"]
            cellule.fill = self.styles["fond_entete"]
            cellule.border = self.styles["fin"]
            if colonne > 1:
                cellule.alignment = self.styles["droite"]
        if self.onglet.freeze_panes is None:
            self.onglet.freeze_panes = "A{}".format(numero + 1)
        for ligne in lignes:
            numero = self._suivante()
            for colonne, (genre, valeur) in enumerate(ligne, start=1):
                cellule = self.onglet.cell(row=numero, column=colonne, value=valeur)
                cellule.font = self.styles["corps"]
                cellule.border = self.styles["fin"]
                if genre != "texte":
                    cellule.number_format = self.styles["formats"][genre]
                    cellule.alignment = self.styles["droite"]

    def note(self, texte):
        self._saut()
        self._note(texte, "note")

    def _note(self, texte, genre):
        cellule = self.onglet.cell(row=self._suivante(), column=1, value=texte)
        cellule.font = self.styles[genre]

    def _suivante(self):
        self.ligne += 1
        return self.ligne

    def _saut(self):
        self.ligne += 1


def _styles(devise):
    from openpyxl.styles import Alignment, Border, Font, PatternFill, Side

    return {
        "titre": Font(bold=True, size=12, color="FF0F172A"),
        "entete": Font(bold=True, color="FFFFFFFF", size=10),
        "corps": Font(size=10),
        "note": Font(size=9, color="FF475569"),
        "fond_entete": PatternFill("solid", fgColor="FF334155"),
        "fin": Border(bottom=Side("thin", color="FFE2E8F0")),
        "droite": Alignment(horizontal="right"),
        "formats": {
            "argent": '#,##0.00 "{}"'.format(devise),
            "quantite": "#,##0.###",
            "entier": "#,##0",
            "taux": '0.00" %"',
        },
    }


def xlsx(rapport, contexte):
    """Neuf feuilles qui reprennent écran par écran le rapport : le carnet du gérant en calculable."""
    from io import BytesIO

    from openpyxl import Workbook

    devise = contexte["devise"]
    styles = _styles(devise)
    classeur = Workbook()
    classeur.remove(classeur.active)
    classeur.properties.title = "Rapport mensuel {} – {}".format(
        contexte["entreprise"], periode_lisible(rapport)
    )
    classeur.properties.creator = "NetPharma+ · fabricefb · +243 999 071 754"

    en_tete = [
        "Rapport mensuel — {}".format(contexte["entreprise"]),
        "Période : {} ({} jour(s))".format(periode_lisible(rapport), rapport["periode"]["jours"]),
        "Établissement(s) : {}".format(" · ".join(contexte["etablissements"])),
        "Montants en {}".format(devise),
    ]
    ventes = rapport["ventes"]
    compte = rapport["resultat"]
    achats = rapport["achats"]
    inventaire = rapport["inventaire"]
    depenses = rapport["depenses"]
    comparaison = rapport["comparaison"]
    chiffre = _nombre(compte["chiffre_affaires"])
    tickets = _nombre(ventes["transactions"])
    recus = total_recu(achats)

    feuille = FeuilleExcel(classeur, styles, "Résultat", en_tete, [46, 20, 22])
    feuille.bloc(
        ("Poste", "Montant", "Part du chiffre d’affaires"),
        [
            (_texte("Chiffre d’affaires"), _argent(compte["chiffre_affaires"]), _part_num(chiffre, chiffre)),
            (_texte("Stock initial (premier jour)"), _argent(compte["stock_initial"]),
             _part_num(compte["stock_initial"], chiffre)),
            (_texte("Achats de marchandises reçus"), _argent(compte["achats"]), _part_num(compte["achats"], chiffre)),
            (_texte("Autres entrées de marchandise"), _argent(compte["autres_entrees"]),
             _part_num(compte["autres_entrees"], chiffre)),
            (_texte("Total des entrées de marchandise"), _argent(compte["entrees_de_marchandise"]),
             _part_num(compte["entrees_de_marchandise"], chiffre)),
            (_texte("Stock final (dernier jour)"), _argent(compte["stock_final"]), _part_num(compte["stock_final"], chiffre)),
            (_texte("Coût des marchandises vendues"), _argent(compte["cout_marchandises_vendues"]),
             _part_num(compte["cout_marchandises_vendues"], chiffre)),
            (_texte("Bénéfice brut"), _argent(compte["benefice_brut"]), _taux(compte["marge_brute"])),
            (_texte("Taux de marque"), _texte("—"), _taux(compte["taux_de_marque"])),
            (_texte("Dépenses d’exploitation"), _argent(compte["depenses_exploitation"]),
             _part_num(compte["depenses_exploitation"], chiffre)),
            (_texte("Bénéfice net"), _argent(compte["benefice_net"]), _taux(compte["marge_nette"])),
        ],
    )
    feuille.note("Contrôle : " + _montant(compte["ecart_cout"], devise) + " d'écart entre le coût des "
                 "marchandises vendues et le coût porté par les lignes de vente.")

    feuille = FeuilleExcel(classeur, styles, "Ventes", en_tete, [40, 18, 18, 20, 20])
    feuille.bloc(
        ("Indicateur", "Valeur"),
        [
            (_texte("Chiffre d’affaires"), _argent(ventes["total"])),
            (_texte("Nombre de tickets"), _entier(ventes["transactions"])),
            (_texte("Ticket moyen"), _argent(chiffre_ou_zero(ventes["total"], tickets))),
            (_texte("Jours d’activité"), _entier(ventes["jours_actifs"])),
            (_texte("Chiffre d’affaires par jour actif"), _argent(ventes["moyenne_par_jour"])),
            (_texte("Encaissé"), _argent(ventes["encaisse"])),
            (_texte("Crédit accordé"), _argent(ventes["credit_accorde"])),
            (_texte("Remises consenties"), _argent(ventes["remises"])),
            (_texte("Taxe collectée"), _argent(ventes["taxe"])),
            (_texte("Retours"), _entier(ventes["retours"]["nombre"])),
            (_texte("Montant des retours"), _argent(ventes["retours"]["montant"])),
        ],
    )
    feuille.bloc(
        ("Rayon", "Unités", "Montant", "Part du chiffre d’affaires"),
        [
            (_texte(rayon["categorie"]), _quantite(rayon["unites"]), _argent(rayon["total"]),
             _part_num(rayon["total"], ventes["total"]))
            for rayon in ventes["par_rayon"]
        ],
    )
    feuille.bloc(
        ("Caissier", "Tickets", "Montant", "Part du chiffre d’affaires"),
        [
            (_texte(caissier["nom"]), _entier(caissier["transactions"]), _argent(caissier["total"]),
             _part_num(caissier["total"], ventes["total"]))
            for caissier in ventes["par_caissier"]
        ],
    )
    feuille.bloc(
        ("Mode de règlement", "Paiements", "Montant", "Part encaissée"),
        [
            (_texte(PAYEMENTS.get(reglement["mode"], reglement["mode"])), _entier(reglement["nombre"]),
             _argent(reglement["total"]), _part_num(reglement["total"], ventes["encaisse"]))
            for reglement in ventes["par_reglement"]
        ],
    )
    feuille.bloc(
        ("Jour", "Tickets", "Montant"),
        [
            (_texte(jour["date"]), _entier(jour["transactions"]), _argent(jour["total"]))
            for jour in ventes["par_jour"]
        ],
    )

    feuille = FeuilleExcel(classeur, styles, "Produits", en_tete, [20, 44, 14, 20, 20, 12])
    feuille.bloc(
        ("Référence", "Désignation", "Unités", "Chiffre d’affaires"),
        [
            (_texte(ligne["sku"]), _texte(ligne["nom"]), _quantite(ligne["unites"]), _argent(ligne["total"]))
            for ligne in ventes["par_produit"]
        ],
    )
    feuille.bloc(
        ("Référence", "Désignation", "Unités", "Bénéfice", "Marge"),
        [
            (_texte(ligne["sku"]), _texte(ligne["nom"]), _quantite(ligne["unites"]), _argent(ligne["benefice"]),
             _taux(ligne["marge"]))
            for ligne in rapport["produits"]["forte_marge"]
        ],
    )

    feuille = FeuilleExcel(classeur, styles, "Achats", en_tete, [44, 18, 20, 20])
    feuille.bloc(
        ("Indicateur", "Valeur"),
        [
            (_texte("Valeur des réceptions valorisées"), _argent(achats["marchandises"])),
            (_texte("Réceptions"), _entier(achats["receptions"])),
            (_texte("Factures distinctes"), _entier(achats["factures"])),
            (_texte("Bons de commande"), _entier(achats["commandes"])),
        ],
    )
    feuille.bloc(
        ("Fournisseur", "Réceptions", "Montant", "Part des réceptions"),
        [
            (_texte(ligne["fournisseur"]), _entier(ligne["receptions"]), _argent(ligne["total"]),
             _part_num(ligne["total"], recus))
            for ligne in achats["par_fournisseur"]
        ],
    )

    feuille = FeuilleExcel(classeur, styles, "Dépenses", en_tete, [40, 16, 20, 22])
    feuille.bloc(
        ("Famille", "Écritures", "Montant", "Part des dépenses"),
        [
            (_texte(ligne["libelle"]), _entier(ligne["nombre"]), _argent(ligne["total"]),
             _part_num(ligne["total"], depenses["total"]))
            for ligne in depenses["par_famille"]
        ],
    )
    feuille.bloc(
        ("Date", "Libellé", "Famille", "Montant"),
        [
            (_texte(ligne["date"]), _texte(ligne["libelle"]), _texte(ligne["famille"]), _argent(ligne["montant"]))
            for ligne in depenses["detail"]
        ],
    )

    feuille = FeuilleExcel(classeur, styles, "Stock", en_tete, [40, 20, 20, 20])
    feuille.bloc(
        ("Indicateur", "Valeur"),
        [
            (_texte("Valeur du stock initial"), _argent(inventaire["stock_initial"])),
            (_texte("Valeur du stock final"), _argent(inventaire["stock_final"])),
            (_texte("Entrées valorisées"), _argent(inventaire["entrees"])),
            (_texte("Sorties valorisées"), _argent(inventaire["sorties"])),
            (_texte("Unités au premier jour"), _quantite(inventaire["unites_initiales"])),
            (_texte("Unités au dernier jour"), _quantite(inventaire["unites_finale"])),
            (_texte("Références au premier jour"), _entier(inventaire["references_initiales"])),
            (_texte("Références au dernier jour"), _entier(inventaire["references_finales"])),
            (_texte("Écarts d’inventaire"), _argent(inventaire["ecarts_inventaire"])),
            (_texte("Pertes constatées"), _argent(inventaire["pertes_constatees"])),
        ],
    )
    feuille.bloc(
        ("Nature de mouvement", "Quantité", "Valeur"),
        [(_texte(ligne["nature"]), _quantite(ligne["quantite"]), _argent(ligne["valeur"]))
         for ligne in inventaire["par_nature"]],
    )

    feuille = FeuilleExcel(classeur, styles, "Comparaison", en_tete, [40, 22, 22, 16])
    lignes_comparaison = []
    for clef, libelle in (
        ("ventes", "Chiffre d’affaires"),
        ("achats", "Achats de marchandises"),
        ("depenses", "Dépenses d’exploitation"),
        ("benefice_brut", "Bénéfice brut"),
        ("benefice_net", "Bénéfice net"),
        ("stock_final", "Valeur du stock en fin de période"),
    ):
        ligne = comparaison[clef]
        lignes_comparaison.append(
            (_texte(libelle), _argent(ligne["precedent"]), _argent(ligne["actuel"]), _taux(ligne["evolution"]))
        )
    tickets_comparaison = comparaison["transactions"]
    lignes_comparaison.append(
        (_texte("Nombre de tickets"), _entier(tickets_comparaison["precedent"]),
         _entier(tickets_comparaison["actuel"]), _taux(tickets_comparaison["evolution"]))
    )
    feuille.bloc(
        (
            "Indicateur",
            "Période précédente ({} – {})".format(
                jour_lisible(comparaison["periode_precedente"]["debut"]),
                jour_lisible(comparaison["periode_precedente"]["fin"]),
            ),
            "Période actuelle",
            "Évolution",
        ),
        lignes_comparaison,
    )

    feuille = FeuilleExcel(classeur, styles, "Alertes", en_tete, [20, 40, 26, 14, 20, 18])
    for clef, titre, couverture in (
        ("rupture", "Références en rupture", False),
        ("dormants", "Références sans vente depuis 45 jours", False),
        ("faible_rotation", "Stock qui dort plus de 90 jours", True),
    ):
        feuille.note(titre)
        entete = ["Référence", "Désignation", "Établissement", "Quantité", "Valeur"]
        if couverture:
            entete.append("Couverture")
        lignes = []
        for ligne in rapport["produits"][clef]:
            cellules = [
                _texte(ligne["sku"]),
                _texte(ligne["nom"]),
                _texte(ligne["branche"]),
                _quantite(ligne["quantite"]),
                _argent(ligne["valeur"]),
            ]
            if couverture:
                cellules.append(_entier(ligne["jours_de_couverture"]))
            lignes.append(tuple(cellules))
        feuille.bloc(tuple(entete), lignes)

    feuille = FeuilleExcel(classeur, styles, "Analyse", en_tete, [110])
    for phrase in rapport["analyse"]:
        feuille.note(phrase)

    tampon = BytesIO()
    classeur.save(tampon)
    return tampon.getvalue()
