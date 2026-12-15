"""Factures PDF : rend chaque vente avec la mise en page de l'aperçu d'impression du poste."""

import csv
import re
from datetime import datetime
from decimal import Decimal
from pathlib import Path
from urllib.parse import urlparse

from django.conf import settings
from django.core.management.base import BaseCommand, CommandError
from django.utils import timezone

from sales.models import Sale
from sales.receipts import shop_tz, ticket_payload

PAYMENT_LABELS = {
    "cash": "Espèces",
    "card": "Carte bancaire",
    "mobile_money": "Mobile Money",
    "bank": "Virement / chèque",
    "credit": "Crédit client",
}

STATUS_LABELS = {
    "completed": "PAYÉE",
    "partially_returned": "PARTIELLEMENT RETOURNÉE",
    "returned": "RETOURNÉE",
    "voided": "ANNULÉE",
}

# Les numéros de pièce entrent dans les noms de fichiers Windows.
CARACTERES_INTERDITS = re.compile(r"[^0-9A-Za-z._-]+")


def montant(value):
    """Même écriture que l'interface : milliers séparés, devise en suffixe, pas de décimales."""
    return f"{Decimal(value or 0):,.0f}".replace(",", " ") + " FC"


def quantite(value):
    return f"{Decimal(value or 0).normalize():f}".replace(".", ",")


def pourcentage(value):
    return f"{Decimal(value or 0).normalize():f}".replace(".", ",")


class Command(BaseCommand):
    help = "Écrit les factures (PDF) des ventes enregistrées, dans un dossier du Bureau."

    def add_arguments(self, parser):
        parser.add_argument("--from", dest="depuis", help="première journée incluse (JJ/MM/AAAA)")
        parser.add_argument("--to", dest="jusqua", help="dernière journée incluse (JJ/MM/AAAA)")
        parser.add_argument("--branche", help="code de la branche, par exemple BLV01")
        parser.add_argument("--caissier", help="début du nom du caissier")
        parser.add_argument("--dossier", help="répertoire de destination (défaut : Bureau/Factures)")
        parser.add_argument("--limite", type=int, help="nombre maximum de factures à écrire")

    def handle(self, *args, **options):
        try:
            rendu = FacturesPDF()
        except ImportError as exc:
            raise CommandError(
                "Les factures PDF exigent la bibliothèque « reportlab » : "
                f"« python -m pip install reportlab ». ({exc})"
            )

        requete = (
            Sale.objects.select_related("company", "branch", "cashier", "customer", "currency")
            .prefetch_related("lines", "payments", "approvals__approver")
            .order_by("occurred_at")
        )
        for borne, libelle in (("depuis", "gte"), ("jusqua", "lte")):
            brut = options[borne]
            if not brut:
                continue
            try:
                journee = datetime.strptime(brut, "%d/%m/%Y").date()
            except ValueError:
                raise CommandError(f"« --{borne} » attend une date en JJ/MM/AAAA, reçu « {brut} ».")
            requete = requete.filter(**{f"occurred_at__date__{libelle}": journee})
        if options["branche"]:
            requete = requete.filter(branch__code=options["branche"].upper())
        if options["caissier"]:
            requete = requete.filter(cashier__full_name__istartswith=options["caissier"])
        if options["limite"]:
            requete = requete[: options["limite"]]

        destination = self._dossier(options["dossier"])
        ecrits = []
        resumes = []
        for vente in requete:
            payload = ticket_payload(vente)
            for ligne, origine in zip(payload["lines"], vente.lines.all()):
                # « Standard » seul ne désigne rien sur une facture : la fiche complète s'écrit
                # « désignation du produit · variante », comme le tableau des ventes.
                ligne["designation"] = " · ".join(
                    x for x in (origine.product_name, origine.variant_name) if x
                )
            moment = timezone.localtime(vente.occurred_at, shop_tz(vente))
            nom = CARACTERES_INTERDITS.sub("-", payload["number"]).strip("-") + ".pdf"
            chemin = destination / payload["branch_code"] / moment.strftime("%Y-%m") / nom
            rendu.ecrire(chemin, payload, moment)
            ecrits.append(chemin)
            resumes.append(
                [
                    payload["number"],
                    moment.strftime("%d/%m/%Y %H:%M"),
                    payload["branch"],
                    payload["cashier"] or "—",
                    payload["customer"] or "Client de passage",
                    len(payload["lines"]),
                    montant(payload["grand_total"]),
                    STATUS_LABELS.get(payload["status"], payload["status"]),
                    str(chemin.relative_to(destination)),
                ]
            )

        if not ecrits:
            raise CommandError("Aucune vente ne correspond à ces filtres.")

        recap = destination / "resume-des-factures.csv"
        with recap.open("w", newline="", encoding="utf-8-sig") as fichier:
            ecrivain = csv.writer(fichier, delimiter=";")
            ecrivain.writerow(
                ["N° de facture", "Date", "Établissement", "Caissier", "Client", "Lignes",
                 "Total", "Statut", "Fichier"]
            )
            ecrivain.writerows(resumes)

        self.stdout.write(
            self.style.SUCCESS(
                f"{len(ecrits)} facture(s) PDF dans {destination} — recapitulatif : {recap.name}"
            )
        )

    @staticmethod
    def _dossier(choisi):
        if choisi:
            return Path(choisi)
        bureau = Path.home() / "Desktop"
        return (bureau if bureau.exists() else Path.home()) / "Factures"


class FacturesPDF:
    """Feuille A4 reprenant l'en-tête société, l'établissement, les lignes, les totaux et les paiements."""

    def __init__(self):
        from reportlab.lib import colors
        from reportlab.lib.enums import TA_RIGHT
        from reportlab.lib.pagesizes import A4
        from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
        from reportlab.lib.units import mm
        from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

        self.colors = colors
        self.mm = mm
        self.crayon = colors.HexColor("#0f172a")
        self.gris = colors.HexColor("#475569")
        self.delie = colors.HexColor("#e2e8f0")
        self.Paragraph = Paragraph
        self.Spacer = Spacer
        self.Table = Table
        self.TableStyle = TableStyle
        self.SimpleDocTemplate = SimpleDocTemplate

        base = getSampleStyleSheet()["Normal"]
        self.infime = ParagraphStyle("infime", parent=base, fontSize=7.4, leading=9.4,
                                     textColor=self.gris)
        self.infime_droite = ParagraphStyle("infime_droite", parent=self.infime, alignment=TA_RIGHT)
        self.corps = ParagraphStyle("corps", parent=base, fontSize=8.6, leading=11)
        self.titre = ParagraphStyle("titre", parent=base, fontSize=13.5, leading=15,
                                    fontName="Helvetica-Bold", textColor=self.crayon)
        self.rubrique = ParagraphStyle("rubrique", parent=self.infime, fontName="Helvetica-Bold",
                                       textColor=self.gris)
        self.piece = ParagraphStyle("piece", parent=self.corps, alignment=TA_RIGHT,
                                    fontName="Courier-Bold")
        self.facture = ParagraphStyle("facture", parent=base, fontSize=11.5, leading=13.5,
                                      fontName="Helvetica-Bold", textColor=self.crayon,
                                      alignment=TA_RIGHT)
        self.A4 = A4

    def ecrire(self, chemin, payload, moment):
        chemin.parent.mkdir(parents=True, exist_ok=True)
        feuille = self.SimpleDocTemplate(
            str(chemin),
            pagesize=self.A4,
            leftMargin=16 * self.mm,
            rightMargin=16 * self.mm,
            topMargin=14 * self.mm,
            bottomMargin=14 * self.mm,
            title=f"Facture {payload['number']}",
            author=payload["company"],
        )
        date = moment.strftime("%d/%m/%Y à %H:%M")
        en_tete_droite = [
            self.Paragraph("FACTURE", self.facture),
            self.Paragraph(payload["number"], self.piece),
            self.Paragraph(date, self.infime_droite),
            self.Paragraph(
                "<b>{}</b>".format(STATUS_LABELS.get(payload["status"], payload["status"].upper())),
                self.infime_droite,
            ),
        ]
        gauche = []
        logo = self._logo(payload)
        if logo is not None:
            gauche.extend([logo, self.Spacer(1, 4)])
        gauche.append(self.Paragraph(payload["company"], self.titre))
        for texte in (
            payload["company_legal_name"],
            ", ".join(x for x in [payload["company_address"], payload["company_city"]] if x),
            " · ".join(
                x for x in [
                    f"Tél. {payload['company_phone']}" if payload["company_phone"] else "",
                    payload["company_email"],
                ] if x
            ),
            f"NIF / ICE / RCCM : {payload['company_tax_id']}" if payload["company_tax_id"] else "",
        ):
            if texte:
                gauche.append(self.Paragraph(texte, self.infime))
        pieces = [
            self.Table(
                [[gauche, en_tete_droite]],
                colWidths=[104 * self.mm, 64 * self.mm],
                style=self.TableStyle(
                    [
                        ("VALIGN", (0, 0), (-1, -1), "TOP"),
                        ("LINEBELOW", (0, 0), (-1, -1), 1.4, self.crayon),
                        ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
                        ("LEFTPADDING", (0, 0), (-1, -1), 0),
                        ("RIGHTPADDING", (0, 0), (-1, -1), 0),
                    ]
                ),
            ),
            self.Spacer(1, 8),
            self._destinataires(payload),
            self.Spacer(1, 14),
            self._lignes(payload),
            self.Spacer(1, 12),
        ]
        pieces += self._bloc_droit("TOTAUX", self._totaux(payload))
        pieces.append(self.Spacer(1, 14))
        pieces += self._bloc_droit("PAIEMENTS", self._paiements(payload))
        if payload["points_earned"]:
            pieces += [self.Spacer(1, 10),
                       self.Paragraph(f"+{payload['points_earned']} points de fidélité", self.corps)]
        pieces += [
            self.Spacer(1, 22),
            self.Paragraph(payload["receipt_footer"] or "Merci de votre visite.", self.infime),
            self.Paragraph(
                "{} · {} · Montants en {}".format(
                    payload["company"],
                    payload["branch"],
                    payload["currency_symbol"] or payload["currency"] or "FC",
                ),
                self.infime,
            ),
        ]
        feuille.build(pieces)

    def _logo(self, payload):
        """Logo de la société, lu uniquement dans le dossier média local du poste.

        Le chemin peut être relatif (nouveaux imports) ou absolu (anciennes fiches) : dans les deux
        cas seule la partie /media/… est retenue, puis résolue sous MEDIA_ROOT. Une URL distante
        n'est jamais téléchargée (pas de SSRF), et ``..`` ne peut pas sortir du dossier.
        """
        brut = (payload.get("company_logo") or "").strip()
        if not brut:
            return None
        if "://" in brut:
            brut = urlparse(brut).path
        prefixe = "/media/"
        if not brut.startswith(prefixe):
            return None
        racine = Path(settings.MEDIA_ROOT).resolve()
        try:
            chemin = (racine / brut[len(prefixe):]).resolve()
            chemin.relative_to(racine)
        except (OSError, ValueError):
            return None
        if not chemin.is_file():
            return None

        from reportlab.lib.units import mm
        from reportlab.lib.utils import ImageReader
        from reportlab.platypus import Image

        try:
            largeur, hauteur = ImageReader(str(chemin)).getSize()
        except Exception:
            return None
        if not largeur or not hauteur:
            return None
        echelle = min(34 * mm / largeur, 16 * mm / hauteur)
        return Image(str(chemin), width=largeur * echelle, height=hauteur * echelle)

    def _destinataires(self, payload):
        etablissement = [payload["branch"]]
        if payload["branch_code"]:
            etablissement.append("Code " + payload["branch_code"])
        place = ", ".join(x for x in [payload["branch_address"], payload["branch_city"]] if x)
        if place:
            etablissement.append(place)
        if payload["branch_phone"]:
            etablissement.append("Tél. " + payload["branch_phone"])

        colonnes = []
        for titre, valeur in (
            ("ÉTABLISSEMENT", "<br/>".join(etablissement)),
            ("CLIENT", payload["customer"] or "Client de passage"),
            ("SERVI PAR", payload["cashier"] or "—"),
        ):
            colonnes.append(
                self.Paragraph(f"<b>{titre}</b><br/>{valeur}", self.infime)
            )
        tiers = self.Table(
            [colonnes],
            colWidths=[66 * self.mm, 62 * self.mm, 40 * self.mm],
            style=self.TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"), ("LEFTPADDING", (0, 0), (0, -1), 0)]),
        )
        return tiers

    def _lignes(self, payload):
        avec_tva = payload.get("tax_enabled", True)
        entetes = [
            self.Paragraph("<b>DÉSIGNATION</b>", self.infime),
            self.Paragraph("<para align='right'><b>QUANTITÉ</b></para>", self.infime),
            self.Paragraph("<para align='right'><b>P.U.</b></para>", self.infime),
            self.Paragraph("<para align='right'><b>REMISE</b></para>", self.infime),
        ]
        if avec_tva:
            entetes.append(self.Paragraph("<para align='right'><b>TVA</b></para>", self.infime))
        entetes.append(self.Paragraph("<para align='right'><b>MONTANT</b></para>", self.infime))
        tableau = [entetes]
        for ligne in payload["lines"]:
            remisé = Decimal(ligne["discount"] or 0)
            cellules = [
                self.Paragraph(
                    "<b>{}</b><br/><font name='Courier' size='7'>{}</font>".format(
                        ligne.get("designation") or ligne["name"], ligne["sku"]
                    ),
                    self.corps,
                ),
                self.Paragraph(f"<para align='right'>{quantite(ligne['quantity'])}</para>", self.corps),
                self.Paragraph(f"<para align='right'>{montant(ligne['unit_price'])}</para>", self.corps),
                self.Paragraph(
                    "<para align='right'>{}</para>".format(
                        "—" if remisé == 0 else "-" + montant(remisé)
                    ),
                    self.corps,
                ),
            ]
            if avec_tva:
                cellules.append(
                    self.Paragraph(
                        f"<para align='right'>{pourcentage(ligne['tax_rate'])} %</para>", self.corps
                    )
                )
            cellules.append(
                self.Paragraph(
                    f"<para align='right'><b>{montant(ligne['total'])}</b></para>", self.corps
                )
            )
            tableau.append(cellules)
        largeurs = (
            [64 * self.mm, 20 * self.mm, 26 * self.mm, 24 * self.mm, 16 * self.mm, 28 * self.mm]
            if avec_tva
            else [72 * self.mm, 22 * self.mm, 28 * self.mm, 26 * self.mm, 30 * self.mm]
        )
        return self.Table(
            tableau,
            colWidths=largeurs,
            style=self.TableStyle(
                [
                    ("LINEBELOW", (0, 0), (-1, 0), 1.1, self.crayon),
                    ("LINEBELOW", (0, 1), (-1, -1), 0.25, self.delie),
                    ("VALIGN", (0, 0), (-1, -1), "TOP"),
                    ("TOPPADDING", (0, 0), (-1, -1), 4),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
                    ("LEFTPADDING", (0, 0), (0, -1), 0),
                    ("RIGHTPADDING", (-1, 0), (-1, -1), 0),
                ]
            ),
        )

    def _totaux(self, payload):
        rangs = [["Sous-total", montant(payload["subtotal"])]]
        if Decimal(payload["discount_total"] or 0) > 0:
            rangs.append(["Remises", "-" + montant(payload["discount_total"])])
        if payload["discount_approval"]:
            accord = payload["discount_approval"]
            rangs.append(
                [
                    "",
                    f"remise approuvée par {accord['approver']} "
                    f"({pourcentage(accord['percent'])} %)",
                ]
            )
        if Decimal(payload["loyalty_discount"] or 0) > 0:
            rangs.append(
                [
                    f"Fidélité ({payload['points_redeemed']} pts)",
                    "-" + montant(payload["loyalty_discount"]),
                ]
            )
        if payload.get("tax_enabled", True):
            rangs += [
                ["Hors taxe", montant(payload["total_without_tax"])],
                ["TVA", montant(payload["tax_total"])],
                ["TOTAL TTC", montant(payload["grand_total"])],
            ]
        else:
            rangs.append(["TOTAL", montant(payload["grand_total"])])
        return self.Table(
            rangs,
            colWidths=[40 * self.mm, 44 * self.mm],
            style=self.TableStyle(
                [
                    ("FONTSIZE", (0, 0), (-1, -1), 8),
                    ("ALIGN", (1, 0), (1, -1), "RIGHT"),
                    ("LINEABOVE", (0, -1), (-1, -1), 1.1, self.crayon),
                    ("FONTNAME", (0, -1), (-1, -1), "Helvetica-Bold"),
                    ("TEXTCOLOR", (0, 0), (-1, -2), self.gris),
                    ("TOPPADDING", (0, 0), (-1, -1), 2.5),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 2.5),
                    ("LEFTPADDING", (0, 0), (0, -1), 0),
                    ("RIGHTPADDING", (-1, 0), (-1, -1), 0),
                ]
            ),
        )

    def _paiements(self, payload):
        rangs = []
        for reglement in payload["payments"]:
            libelle = PAYMENT_LABELS.get(reglement["method"], reglement["method"])
            if reglement["reference"]:
                libelle += f" · réf. {reglement['reference']}"
            rangs.append([libelle, montant(reglement["amount"])])
        if Decimal(payload["change_total"] or 0) > 0:
            rangs.append(["Monnaie rendue", montant(payload["change_total"])])
        if Decimal(payload["credit_amount"] or 0) > 0:
            rangs.append(["Dû par le client (crédit)", montant(payload["credit_amount"])])
        rangs.append(["Total payé", montant(payload["paid_total"])])
        return self.Table(
            rangs,
            colWidths=[60 * self.mm, 44 * self.mm],
            style=self.TableStyle(
                [
                    ("FONTSIZE", (0, 0), (-1, -1), 8),
                    ("ALIGN", (1, 0), (1, -1), "RIGHT"),
                    ("FONTNAME", (0, -1), (-1, -1), "Helvetica-Bold"),
                    ("TEXTCOLOR", (0, 0), (-1, -2), self.gris),
                    ("LINEBELOW", (0, 0), (-1, -2), 0.25, self.delie),
                    ("TOPPADDING", (0, 0), (-1, -1), 2.5),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 2.5),
                    ("LEFTPADDING", (0, 0), (0, -1), 0),
                    ("RIGHTPADDING", (-1, 0), (-1, -1), 0),
                ]
            ),
        )

    def _bloc_droit(self, rubrique, bloc):
        """Intitulé à gauche comme sur l'écran, chiffres calés à droite de la feuille."""
        bloc.hAlign = "RIGHT"
        return [
            self.Table(
                [[self.Paragraph(rubrique, self.rubrique), ""]],
                colWidths=[124 * self.mm, 44 * self.mm],
                style=self.TableStyle(
                    [
                        ("LEFTPADDING", (0, 0), (-1, -1), 0),
                        ("RIGHTPADDING", (0, 0), (-1, -1), 0),
                        ("BOTTOMPADDING", (0, 0), (-1, -1), 2),
                    ]
                ),
            ),
            bloc,
        ]
