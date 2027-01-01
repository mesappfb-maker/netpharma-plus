"""Moteur du rapport mensuel : CMV vérifié, achats valorisés, dépenses classées, comparaison de périodes.

Les exports (PDF et classeur Excel) sont testés ici : ils doivent sortir les mêmes chiffres que l'écran.
"""

import io
from datetime import date, datetime, time, timedelta
from decimal import Decimal
from zoneinfo import ZoneInfo

import pytest

from cash import services as cash_services
from cash.models import CashRegister, Expense
from inventory.models import MovementType, Stock, StockMovement
from inventory.services import apply_movement, initial_stock
from reports import exports, services
from sales import services as sales_services
from sales.models import PaymentMethod

pytestmark = pytest.mark.django_db


@pytest.fixture(autouse=True)
def _mois_revolu(monkeypatch):
    """Ces tests rejouent un mois comptable clos (septembre-octobre 2026).

    La limite des 45 jours protège la caisse hors-ligne ; elle n'a pas à dater les écritures
    d'un rapport déjà arrêté. On l'élargit ici pour que la suite reste vraie quelle que soit
    la date d'exécution, sans toucher au contrôle lui-même (testé dans sales/tests.py).
    """
    monkeypatch.setattr(sales_services, "MAX_OFFLINE_BACKDATE", timedelta(days=3650))


COUT = Decimal("420")
PRIX = Decimal("600")
DEBUT_MOIS = date(2026, 10, 1)
FIN_MOIS = date(2026, 10, 31)
MOMENT = datetime.combine(date(2026, 10, 15), time(9), tzinfo=ZoneInfo("UTC"))


def _dater(queryset, moment=MOMENT):
    queryset.update(created_at=moment)


def _stock_initial(branch, variant, manager, quantite=Decimal("100"), moment=None):
    mouvement = initial_stock(branch, variant, quantite, created_by=manager)
    _dater(StockMovement.objects.filter(pk=mouvement.pk), moment or MOMENT)
    return mouvement


def _caisse(branch, company, manager):
    register = CashRegister.objects.create(company=company, branch=branch, name="Caisse 1", code="C1")
    return register, cash_services.open_session(register, manager, Decimal("50000"))


def _vente(branch, variant, manager, quantite=Decimal("2"), moment=MOMENT, caisse=None, caissier=None):
    register, session = caisse or _caisse(branch, branch.company, manager)
    vente, _ = sales_services.create_sale(
        branch=branch,
        cashier=caissier or manager,
        lines=[{"variant": variant.id, "quantity": quantite}],
        payments=[{"method": PaymentMethod.CASH, "amount": PRIX * quantite, "tendered": PRIX * quantite}],
        register=register,
        session=session,
        occurred_at=moment,
    )
    _dater(StockMovement.objects.filter(reference_type="Sale", reference_id=str(vente.pk)), moment)
    return vente, (register, session)


def _depense(branch, manager, libelle, categorie, montant, moment=MOMENT):
    depense = Expense.objects.create(
        company=branch.company, branch=branch, label=libelle, category=categorie,
        amount=montant, reason="Rapport mensuel", created_by=manager,
    )
    _dater(Expense.objects.filter(pk=depense.pk), moment)
    return depense


def _rapport(branch, debut=DEBUT_MOIS, fin=FIN_MOIS):
    return services.rapport([branch.id], debut, fin)


def test_le_chiffre_d_affaires_et_le_cmv_tombent_juste(branch, variant, manager):
    _stock_initial(branch, variant, manager, moment=datetime.combine(date(2026, 9, 25), time(9), tzinfo=ZoneInfo("UTC")))
    _vente(branch, variant, manager)

    resultat = _rapport(branch)["resultat"]

    assert resultat["chiffre_affaires"] == "1200.00"
    assert resultat["stock_initial"] == "42000.00"
    assert resultat["stock_final"] == "41160.00"
    assert resultat["cout_marchandises_vendues"] == "840.00"
    assert resultat["cout_direct_des_ventes"] == "840.00"
    assert resultat["ecart_cout"] == "0.00"
    assert resultat["benefice_brut"] == "360.00"
    assert resultat["marge_brute"] == "30.00"
    assert resultat["taux_de_marque"] == "70.00"


def test_une_reception_de_marchandise_est_un_achat_et_releve_le_stock_final(branch, variant, manager):
    _stock_initial(branch, variant, manager, moment=datetime.combine(date(2026, 9, 25), time(9), tzinfo=ZoneInfo("UTC")))
    _vente(branch, variant, manager)
    reception = apply_movement(
        branch=branch, variant=variant, quantity=Decimal("50"), unit_cost=COUT,
        movement_type=MovementType.PURCHASE_IN, created_by=manager,
    )
    _dater(StockMovement.objects.filter(pk=reception.pk))

    rapport = _rapport(branch)

    assert rapport["achats"]["marchandises"] == "21000.00"
    assert rapport["resultat"]["stock_final"] == "62160.00"
    assert rapport["resultat"]["cout_marchandises_vendues"] == "840.00"


def test_le_stock_saisi_dans_le_mois_entre_dans_le_compte(branch, variant, manager):
    """Un commerçant qui ouvre sa boutique saisit son stock sans bon d'achat : le compte de résultat
    doit lire cette entrée, sinon le coût des marchandises sort négatif et la marge dépasse 500 %.
    """
    _stock_initial(branch, variant, manager, moment=MOMENT)
    _vente(branch, variant, manager)

    resultat = _rapport(branch)["resultat"]

    assert resultat["stock_initial"] == "0.00"
    assert resultat["achats"] == "0.00"
    assert resultat["autres_entrees"] == "42000.00"
    assert resultat["entrees_de_marchandise"] == "42000.00"
    assert resultat["stock_final"] == "41160.00"
    assert resultat["cout_marchandises_vendues"] == "840.00"
    assert resultat["ecart_cout"] == "0.00"
    assert resultat["benefice_brut"] == "360.00"
    assert resultat["marge_brute"] == "30.00"


def test_le_cout_des_marchandises_ne_peut_pas_devenir_negatif(branch, variant, manager):
    """Quel que soit le mélange d'entrées, le compte rendu un coût à signer, pas un trou d'air."""
    _stock_initial(branch, variant, manager, moment=MOMENT)
    _vente(branch, variant, manager)
    gain = apply_movement(
        branch=branch, variant=variant, quantity=Decimal("7"), unit_cost=COUT,
        movement_type=MovementType.INVENTORY_GAIN, created_by=manager, reason="Comptage du 20",
    )
    _dater(StockMovement.objects.filter(pk=gain.pk))

    resultat = _rapport(branch)["resultat"]

    assert Decimal(resultat["cout_marchandises_vendues"]) >= 0
    assert Decimal(resultat["benefice_brut"]) <= Decimal(resultat["chiffre_affaires"])


def test_une_vente_annulee_sort_du_chiffre_d_affaires_et_du_cmv(branch, variant, manager):
    _stock_initial(branch, variant, manager, moment=datetime.combine(date(2026, 9, 25), time(9), tzinfo=ZoneInfo("UTC")))
    vente, _ = _vente(branch, variant, manager)
    sales_services.void_sale(vente, manager, "Erreur de caisse")
    # Annulation le jour même : le retour en stock doit tomber dans le mois clos, comme la vente.
    # (Une annulation d'un mois ultérieur relève d'un avoir, pas de ce scénario.)
    _dater(
        StockMovement.objects.filter(
            reference_type="Sale",
            reference_id=str(vente.pk),
            movement_type=MovementType.SALE_REVERSAL,
        )
    )

    rapport = _rapport(branch)

    assert rapport["ventes"]["total"] == "0.00"
    assert rapport["ventes"]["transactions"] == 0
    assert rapport["resultat"]["cout_marchandises_vendues"] == "0.00"
    assert rapport["resultat"]["stock_final"] == "42000.00"


def test_les_receptions_rattachees_au_bon_comptent_dans_les_achats(branch, variant, manager):
    from purchases import services as purchase_services
    from purchases.models import GoodsReceipt, PurchaseOrder, PurchaseOrderLine, Supplier

    _stock_initial(branch, variant, manager, moment=datetime.combine(date(2026, 9, 25), time(9), tzinfo=ZoneInfo("UTC")))
    fournisseur = Supplier.objects.create(company=branch.company, code="FOU-CACAO", name="Cacao du Sud")
    commande = PurchaseOrder.objects.create(
        company=branch.company, branch=branch, supplier=fournisseur, reference="BC-2610-0001",
        order_date=date(2026, 10, 12),
    )
    PurchaseOrderLine.objects.create(
        order=commande, variant=variant, quantity=Decimal("10"), unit_cost=COUT, margin_value=Decimal("0")
    )
    purchase_services.receive_purchase_order(commande, manager, note="Réception conforme")
    GoodsReceipt.objects.update(received_at=MOMENT)
    StockMovement.objects.filter(movement_type=MovementType.PURCHASE_IN).update(created_at=MOMENT)

    achats = _rapport(branch)["achats"]

    assert achats["marchandises"] == "4200.00"
    assert achats["receptions"] == 1
    assert achats["par_fournisseur"] == [{"fournisseur": "Cacao du Sud", "total": "4200.00", "receptions": 1}]


def test_les_depenses_sont_rangees_par_famille(branch, manager):
    _depense(branch, manager, "Loyer de la boutique", "loyer", Decimal("80000"))
    _depense(branch, manager, "Plein carburant", "transport", Decimal("15000"))
    _depense(branch, manager, "Cadeau anniversaire", "", Decimal("5000"))

    depenses = _rapport(branch)["depenses"]
    families = {item["code"]: item["total"] for item in depenses["par_famille"]}

    assert depenses["total"] == "100000.00"
    assert depenses["nombre"] == 3
    assert families == {"rent": "80000.00", "transport": "15000.00", "other": "5000.00"}


def test_le_benefice_net_soustrait_les_charges_du_benefice_brut(branch, variant, manager):
    _stock_initial(branch, variant, manager, moment=datetime.combine(date(2026, 9, 25), time(9), tzinfo=ZoneInfo("UTC")))
    _vente(branch, variant, manager)
    _depense(branch, manager, "Facture d'électricité", "electricite", Decimal("30000"))

    resultat = _rapport(branch)["resultat"]

    assert resultat["benefice_brut"] == "360.00"
    assert resultat["depenses_exploitation"] == "30000.00"
    assert resultat["benefice_net"] == "-29640.00"
    assert resultat["situation"] == "perte"


def test_les_rayons_les_caissiers_et_les_reglements_sont_repartis(branch, variant, manager, cashier):
    _stock_initial(branch, variant, manager, moment=datetime.combine(date(2026, 9, 25), time(9), tzinfo=ZoneInfo("UTC")))
    _vente(branch, variant, manager)

    ventes = _rapport(branch)["ventes"]
    rayon = {item["categorie"]: item["total"] for item in ventes["par_rayon"]}
    caissiers = {item["nom"]: item["total"] for item in ventes["par_caissier"]}

    assert rayon["Boissons"] == "1200.00"
    assert caissiers["Marc Kouassi"] == "1200.00"
    assert ventes["par_reglement"][0]["total"] == "1200.00"
    assert ventes["jour_record"]["date"] == "2026-10-15"
    assert ventes["produit_le_plus_vendu"]["nom"] == variant.product.name
    assert len(ventes["par_jour"]) == 31


def test_la_comparaison_porte_sur_la_periode_immediatement_avant(branch, variant, manager):
    septembre = datetime.combine(date(2026, 9, 10), time(9), tzinfo=ZoneInfo("UTC"))
    _stock_initial(branch, variant, manager, moment=datetime.combine(date(2026, 9, 1), time(9), tzinfo=ZoneInfo("UTC")))
    caisse = _caisse(branch, branch.company, manager)
    _vente(branch, variant, manager, quantite=Decimal("4"), moment=septembre, caisse=caisse)
    _vente(branch, variant, manager, caisse=caisse)

    comparaison = _rapport(branch)["comparaison"]

    assert comparaison["periode_precedente"] == {"debut": "2026-08-31", "fin": "2026-09-30"}
    assert comparaison["ventes"] == {
        "actuel": "1200.00",
        "precedent": "2400.00",
        "evolution": "-50.00",
    }
    assert Decimal(comparaison["stock_final"]["actuel"]) < Decimal(comparaison["stock_final"]["precedent"])
    assert comparaison["transactions"] == {"actuel": 1, "precedent": 1, "evolution": "0.00"}


def test_les_ruptures_sont_signalées_dans_l_inventaire_et_l_analyse(branch, variant, manager):
    _stock_initial(branch, variant, manager, quantite=Decimal("2"),
                   moment=datetime.combine(date(2026, 9, 25), time(9), tzinfo=ZoneInfo("UTC")))
    _vente(branch, variant, manager, quantite=Decimal("2"))

    rapport = _rapport(branch)
    rupture = rapport["inventaire"]["stocks_actuels"]["rupture"]

    assert [item["sku"] for item in rupture] == [variant.sku]
    assert "1 référence(s) sont en rupture de stock." in rapport["analyse"]
    assert Stock.objects.get(branch=branch, variant=variant).quantity == Decimal("0.000")


def test_une_vente_de_minuit_est_comptee_dans_le_jour_du_magasin(company, currency, branch, variant, manager):
    """Kinshasa est UTC+1 : une vente locale du 1er octobre est enregistrée le 30 septembre en UTC."""
    locale = datetime(2026, 10, 1, 0, 30, tzinfo=ZoneInfo("Africa/Kinshasa"))
    assert locale.astimezone(ZoneInfo("UTC")).date() == date(2026, 9, 30)

    branch.timezone = "Africa/Kinshasa"
    branch.save(update_fields=["timezone"])
    _stock_initial(branch, variant, manager, moment=datetime.combine(date(2026, 9, 25), time(9), tzinfo=ZoneInfo("UTC")))
    _vente(branch, variant, manager, moment=locale)

    rapport = services.rapport([branch.id], date(2026, 10, 1), date(2026, 10, 1))

    assert rapport["perimetre"]["fuseau"] == "Africa/Kinshasa"
    assert rapport["ventes"]["total"] == "1200.00"
    assert [jour["date"] for jour in rapport["ventes"]["par_jour"] if Decimal(jour["total"]) > 0] == ["2026-10-01"]


def _depuis_le_web(client, **parametres):
    return client.get("/api/v1/reports/mensuel/", parametres)


def test_le_gerant_recoit_le_rapport_complet_par_le_web(login, branch, branch2, variant, manager):
    _stock_initial(branch, variant, manager, moment=datetime.combine(date(2026, 9, 25), time(9), tzinfo=ZoneInfo("UTC")))
    _vente(branch, variant, manager)

    response = _depuis_le_web(login(manager, branch), debut="2026-10-01", fin="2026-10-31")

    assert response.status_code == 200, response.data
    corps = response.data
    assert corps["resultat"]["chiffre_affaires"] == "1200.00"
    assert sorted(corps["perimetre"]["noms"]) == sorted(["Marché Central", "Cocody Mode"])
    assert corps["periode"] == {"debut": "2026-10-01", "fin": "2026-10-31", "jours": 31}
    for cle in ("ventes", "achats", "inventaire", "depenses", "produits", "comparaison", "analyse"):
        assert cle in corps


def test_le_parallele_d_un_autre_point_de_vente_refuse_le_rapport(login, branch, variant, manager, outsider):
    response = _depuis_le_web(login(outsider, branch), branche=branch.id)
    assert response.status_code == 403
    assert "périmètre" in response.data["error"]["message"]


def test_le_caissier_n_a_pas_acces_au_rapport_de_direccion(login, branch, cashier):
    assert _depuis_le_web(login(cashier, branch)).status_code == 403


def test_un_profil_sans_permission_cout_ne_lit_pas_les_rapports(login, company, branch):
    """Le rapport porte coût et marge : `report.financial` sans `product.cost` doit être refusé.

    Sans ce verrou, un rôle financier restreint contournerait le masquage des coûts par le
    rapport mensuel, ses exports ou le rapport journalier.
    """
    from accounts.models import Role, User, UserRole
    from conftest import PASSWORD

    user = User.objects.create_user(
        "finances-sans-cout@soleil.ci", PASSWORD, full_name="Finances sans coût", default_branch=branch
    )
    user.branches.set([branch])
    role = Role.objects.create(
        company=company,
        slug="finances_sans_cout",
        name="Finances sans coût",
        permissions=["report.view", "report.financial"],
    )
    UserRole.objects.create(user=user, role=role)
    client = login(user, branch)

    assert _depuis_le_web(client, mois="2026-10").status_code == 403
    assert _pdf(client, mois="2026-10").status_code == 403
    assert _classeur(client, mois="2026-10").status_code == 403
    assert client.get("/api/v1/reports/journalier/", {"date": "2026-10-15"}).status_code == 403

    role.permissions = ["report.view", "report.financial", "product.cost"]
    role.save()
    assert _depuis_le_web(login(user, branch), mois="2026-10").status_code == 200
    assert login(user, branch).get("/api/v1/reports/journalier/", {"date": "2026-10-15"}).status_code == 200


def test_sans_date_le_rapport_porte_sur_le_mois_en_cours(login, branch, variant, manager):
    _stock_initial(branch, variant, manager, moment=datetime.combine(date(2026, 9, 25), time(9), tzinfo=ZoneInfo("UTC")))
    client = login(manager, branch)

    corps = _depuis_le_web(client).data

    debut = date.fromisoformat(corps["periode"]["debut"])
    assert debut.day == 1
    assert debut.month == datetime.now(ZoneInfo("Africa/Abidjan")).month


def test_un_mois_se_designe_en_annee_et_mois(login, branch, variant, manager):
    _stock_initial(branch, variant, manager, moment=datetime.combine(date(2026, 8, 25), time(9), tzinfo=ZoneInfo("UTC")))
    _vente(branch, variant, manager, moment=datetime.combine(date(2026, 9, 12), time(9), tzinfo=ZoneInfo("UTC")))

    corps = _depuis_le_web(login(manager, branch), mois="2026-09").data

    assert corps["periode"] == {"debut": "2026-09-01", "fin": "2026-09-30", "jours": 30}
    assert corps["resultat"]["chiffre_affaires"] == "1200.00"


def test_une_periode_invalide_est_refusee_en_francais(login, manager, branch):
    client = login(manager, branch)

    cas = [
        ({"mois": "septembre"}, "AAAA-MM"),
        ({"debut": "15/10/2026", "fin": "2026-10-31"}, "AAAA-MM-DD"),
        ({"debut": "2026-10-31", "fin": "2026-10-01"}, "avant le premier"),
        ({"debut": "2026-10-01", "fin": "2027-12-31"}, "dépasser un an"),
        ({"debut": "2026-10-01"}, "premier et un dernier"),
    ]
    for parametres, message in cas:
        response = _depuis_le_web(client, **parametres)
        assert response.status_code == 400, parametres
        assert response.data["error"]["code"] == "invalid_period"
        assert message in response.data["error"]["message"]


# -- export du rapport : PDF et classeur Excel -----------------------------


def _pdf(client, **parametres):
    return client.get("/api/v1/reports/mensuel/pdf/", parametres)


def _classeur(client, **parametres):
    return client.get("/api/v1/reports/mensuel/xlsx/", parametres)


def _contexte_pour_les_tests():
    return {
        "entreprise": "Aux bons produits",
        "adresse": "12 avenue du Marché",
        "ville": "Kinshasa",
        "telephone": "Tél. +243 80 000 0000",
        "email": "contact@bonsproduits.cd",
        "immatriculation": "NIF / ICE / RCCM : AB-102030",
        "etablissements": ["Marché Central", "Cocody Mode"],
        "devise": "FC",
    }


def test_un_mois_plein_se_designe_par_annee_et_mois():
    rapport = {"periode": {"debut": "2026-09-01", "fin": "2026-09-30", "jours": 30}}
    assert exports.nom_fichier(rapport, "pdf") == "rapport-2026-09.pdf"


def test_une_periode_libre_porte_ses_deux_bornes_dans_le_nom():
    rapport = {"periode": {"debut": "2026-09-02", "fin": "2026-09-15", "jours": 14}}
    assert exports.nom_fichier(rapport, "xlsx") == "rapport-2026-09-02_au_2026-09-15.xlsx"


def test_le_pdf_du_rapport_arrive_en_piece_jointe(login, branch, variant, manager):
    _stock_initial(branch, variant, manager, moment=datetime.combine(date(2026, 9, 25), time(9), tzinfo=ZoneInfo("UTC")))
    _vente(branch, variant, manager)

    response = _pdf(login(manager, branch), debut="2026-10-01", fin="2026-10-31")

    assert response.status_code == 200, response.data
    assert response["Content-Type"] == "application/pdf"
    assert response["Content-Disposition"] == 'attachment; filename="rapport-2026-10.pdf"'
    assert response.content.startswith(b"%PDF")
    assert response.content.rstrip().endswith(b"%%EOF")
    assert len(response.content) > 3000


def test_le_classeur_imprime_le_total_des_entrees(login, branch, variant, manager):
    """Le classeur que le comptable doit sommer : achats et autres entrées séparés, puis le total."""
    from openpyxl import load_workbook

    _stock_initial(branch, variant, manager, moment=MOMENT)
    _vente(branch, variant, manager)

    response = _classeur(login(manager, branch), mois="2026-10")

    classeur = load_workbook(io.BytesIO(response.content))
    lignes = {ligne[0]: ligne[1] for ligne in classeur["Résultat"].iter_rows(values_only=True) if ligne and ligne[0]}
    assert Decimal(str(lignes["Achats de marchandises reçus"])) == Decimal("0")
    assert Decimal(str(lignes["Autres entrées de marchandise"])) == Decimal("42000.00")
    assert Decimal(str(lignes["Total des entrées de marchandise"])) == Decimal("42000.00")
    assert Decimal(str(lignes["Coût des marchandises vendues"])) == Decimal("840.00")


def test_le_classeur_reprend_le_compte_de_resultat(login, branch, variant, manager):
    from openpyxl import load_workbook

    _stock_initial(branch, variant, manager, moment=datetime.combine(date(2026, 9, 25), time(9), tzinfo=ZoneInfo("UTC")))
    _vente(branch, variant, manager)

    response = _classeur(login(manager, branch), mois="2026-10")

    assert response.status_code == 200, response.data
    assert response["Content-Disposition"] == 'attachment; filename="rapport-2026-10.xlsx"'
    classeur = load_workbook(io.BytesIO(response.content))
    assert classeur.sheetnames == [
        "Résultat", "Ventes", "Produits", "Achats", "Dépenses", "Stock", "Comparaison", "Alertes", "Analyse",
    ]
    lignes = [[cellule.value for cellule in ligne] for ligne in classeur["Résultat"].iter_rows()]
    chiffre = next(ligne for ligne in lignes if ligne and ligne[0] == "Chiffre d’affaires")
    assert Decimal(str(chiffre[1])) == Decimal("1200.00")


def test_le_pdf_et_le_classeur_viennent_du_meme_rapport(branch, variant, manager):
    """Les deux pièces ne recalculent rien : celle qui divergerait de l'écran serait un défaut."""
    _stock_initial(branch, variant, manager, moment=datetime.combine(date(2026, 9, 25), time(9), tzinfo=ZoneInfo("UTC")))
    _vente(branch, variant, manager)
    rapport = _rapport(branch)

    assert exports.pdf(rapport, _contexte_pour_les_tests()).startswith(b"%PDF")
    assert len(exports.xlsx(rapport, _contexte_pour_les_tests())) > 3000


def test_un_mois_sans_ecriture_imprime_quand_meme(login, branch, manager):
    """Une période vide reste une pièce : le gérant la montre à son comptable ou à son banquier."""
    client = login(manager, branch)

    assert _pdf(client, mois="2026-05").content.startswith(b"%PDF")
    assert _classeur(client, mois="2026-05").status_code == 200


def test_les_pieces_acceptent_l_en_tete_accept_du_navigateur(login, branch, manager):
    """Le téléchargement envoie Accept: application/pdf ou le type Excel : pas de 406 avant la vue."""
    client = login(manager, branch)
    pdf = client.get("/api/v1/reports/mensuel/pdf/", {"mois": "2026-05"}, HTTP_ACCEPT="application/pdf")
    assert pdf.status_code == 200, pdf.content[:200]
    assert pdf["Content-Type"] == "application/pdf"
    xlsx = client.get(
        "/api/v1/reports/mensuel/xlsx/",
        {"mois": "2026-05"},
        HTTP_ACCEPT="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    )
    assert xlsx.status_code == 200, xlsx.content[:200]
    assert "spreadsheetml" in xlsx["Content-Type"]


def test_le_caissier_ne_recoit_ni_pdf_ni_classeur(login, branch, cashier):
    client = login(cashier, branch)
    for piece in (_pdf, _classeur):
        assert piece(client).status_code == 403


def test_une_boutique_hors_du_perimetre_refuse_le_pdf(login, branch, branch2, outsider):
    response = _pdf(login(outsider, branch), branche=branch2.id)

    assert response.status_code == 403
    assert "périmètre" in response.data["error"]["message"]


def test_un_seul_etablissement_peut_sortir_seul_en_pdf(login, branch2, variant, manager):
    _stock_initial(branch2, variant, manager, moment=datetime.combine(date(2026, 9, 25), time(9), tzinfo=ZoneInfo("UTC")))
    _vente(branch2, variant, manager)

    response = _pdf(login(manager, branch2), branche=branch2.id, mois="2026-10")

    assert response.status_code == 200
    assert response.content.startswith(b"%PDF")


def test_la_part_des_fournisseurs_se_calcule_sur_le_recu():
    """Le tableau des fournisseurs se lit par rapport aux réceptions, jamais par rapport au ledger."""
    achats = {
        "marchandises": "800.00",
        "par_fournisseur": [{"total": "900.00"}, {"total": "300.00"}],
    }

    assert exports.total_recu(achats) == Decimal("1200.00")


def test_aucun_tableau_de_parts_ne_somme_plus_de_100_pour_cent(branch, variant, manager):
    """Des réceptions valorisées au-dessus du ledger, ce que la démo montre : rapportées au ledger,
    les parts des fournisseurs dépasseraient 100 %, et un comptable refuserait une telle feuille."""
    from openpyxl import load_workbook

    _stock_initial(branch, variant, manager, moment=datetime.combine(date(2026, 9, 25), time(9), tzinfo=ZoneInfo("UTC")))
    _vente(branch, variant, manager)
    rapport = _rapport(branch)
    rapport["achats"]["par_fournisseur"] = [
        {"fournisseur": "Grossiste Nord", "receptions": 4, "total": "900.00"},
        {"fournisseur": "Grossiste Sud", "receptions": 2, "total": "300.00"},
    ]
    rapport["achats"]["marchandises"] = "800.00"

    classeur = load_workbook(io.BytesIO(exports.xlsx(rapport, _contexte_pour_les_tests())))
    lignes = [[cellule.value for cellule in ligne] for ligne in classeur["Achats"].iter_rows()]
    colonne = next(i for ligne in lignes for i, titre in enumerate(ligne) if titre == "Part des réceptions")
    parts = []
    sous_le_titre = False
    for ligne in lignes:
        if ligne[colonne] == "Part des réceptions":
            sous_le_titre = True
            continue
        if sous_le_titre and ligne[colonne] is not None:
            parts.append(float(ligne[colonne]))

    assert len(parts) == 2
    assert sum(parts) == pytest.approx(100.0, abs=0.01)


# -- Consolidation multi-devises dans la devise de référence -------------------------------------


def _devise_usd(company, currency, taux=Decimal("600")):
    from core.models import Currency, ExchangeRate

    dollar = Currency.objects.create(code="USD", name="Dollar américain", symbol="$", decimal_places=2)
    ExchangeRate.objects.create(
        from_currency=dollar,
        to_currency=currency,
        rate=taux,
        effective_at=date(2026, 10, 1),
        is_active=True,
    )
    return dollar


def test_une_vente_en_dollars_est_consolidee_dans_la_devise_de_reference(branch, variant, manager, currency):
    dollar = _devise_usd(branch.company, currency)
    variant.currency = dollar
    variant.cost = Decimal("0")
    variant.save(update_fields=["currency", "cost"])
    _stock_initial(branch, variant, manager, moment=datetime.combine(date(2026, 9, 25), time(9), tzinfo=ZoneInfo("UTC")))
    _vente(branch, variant, manager)
    _depense(branch, manager, "Loyer de la boutique", "loyer", Decimal("50000"))

    rapport = _rapport(branch)

    assert rapport["devise_reference"]["code"] == "XOF"
    assert rapport["ventes"]["total"] == "720000.00"
    assert rapport["ventes"]["encaisse"] == "720000.00"
    assert rapport["ventes"]["par_reglement"][0]["total"] == "720000.00"
    assert rapport["ventes"]["par_jour"][14]["total"] == "720000.00"
    assert rapport["ventes"]["par_produit"][0]["total"] == "720000.00"
    assert rapport["resultat"]["chiffre_affaires"] == "720000.00"
    # La dépense est déjà libellée dans la devise de référence : elle ne bouge pas.
    assert rapport["depenses"]["total"] == "50000.00"


def test_un_taux_manquant_empeche_la_consolidation_avec_un_message_clair(branch, variant, manager, currency):
    from core.exceptions import BusinessRuleViolation
    from core.models import ExchangeRate

    dollar = _devise_usd(branch.company, currency)
    # Le taux ne prend effet qu'après la vente : la consolidation ne peut pas l'utiliser.
    ExchangeRate.objects.filter(from_currency=dollar).update(effective_at=date(2026, 11, 15))
    variant.currency = dollar
    variant.cost = Decimal("0")
    variant.save(update_fields=["currency", "cost"])
    _stock_initial(branch, variant, manager, moment=datetime.combine(date(2026, 9, 25), time(9), tzinfo=ZoneInfo("UTC")))
    _vente(branch, variant, manager)

    with pytest.raises(BusinessRuleViolation) as error:
        _rapport(branch)

    message = str(error.value)
    assert "USD" in message
    assert "XOF" in message
    assert "2026-10-15" in message
    assert "Devises" in message


# -- Rapport journalier du gérant -------------------------------------------------------------


def _jour(moment):
    return datetime.combine(date(2026, 10, 15), moment, tzinfo=ZoneInfo("UTC"))


def test_le_rapport_journalier_donne_stock_ventes_reste_benefice_et_caissiers(
    branch, variant, manager, cashier
):
    _stock_initial(branch, variant, manager, moment=datetime.combine(date(2026, 9, 25), time(9), tzinfo=ZoneInfo("UTC")))
    caisse = _caisse(branch, branch.company, manager)
    _vente(
        branch, variant, manager, quantite=Decimal("1"),
        moment=datetime.combine(date(2026, 10, 14), time(12), tzinfo=ZoneInfo("UTC")), caisse=caisse,
    )
    vente_matin, _ = _vente(branch, variant, manager, quantite=Decimal("2"), moment=_jour(time(9)), caisse=caisse)
    vente_midi, _ = _vente(
        branch, variant, manager, quantite=Decimal("1"), moment=_jour(time(10)), caisse=caisse, caissier=cashier
    )
    _vente(
        branch, variant, manager, quantite=Decimal("1"),
        moment=datetime.combine(date(2026, 10, 16), time(9), tzinfo=ZoneInfo("UTC")), caisse=caisse,
    )

    rapport = services.rapport_journalier([branch.id], date(2026, 10, 15))

    assert rapport["periode"] == {"debut": "2026-10-15", "fin": "2026-10-15", "jours": 1}
    assert rapport["stock"]["valeur_ouverture"] == "41580.00"
    assert rapport["stock"]["valeur_cloture"] == "40320.00"
    assert rapport["stock"]["unites_ouverture"] == "99.000"
    assert rapport["stock"]["unites_cloture"] == "96.000"
    assert rapport["resultat"]["stock_initial"] == "41580.00"
    assert rapport["resultat"]["stock_final"] == "40320.00"
    assert rapport["resultat"]["chiffre_affaires"] == "1800.00"
    assert rapport["resultat"]["cout_marchandises_vendues"] == "1260.00"
    assert rapport["resultat"]["cout_direct_des_ventes"] == "1260.00"
    assert rapport["resultat"]["ecart_cout"] == "0.00"
    assert rapport["resultat"]["benefice_brut"] == "540.00"
    assert rapport["resultat"]["marge_brute"] == "30.00"
    assert rapport["ventes"]["total"] == "1800.00"
    assert rapport["ventes"]["transactions"] == 2
    assert [ticket["numero"] for ticket in rapport["ventes"]["tickets"]] == [
        vente_matin.number, vente_midi.number,
    ]
    caissiers = {ligne["nom"]: ligne for ligne in rapport["ventes"]["par_caissier"]}
    assert caissiers["Marc Kouassi"] == {
        "nom": "Marc Kouassi", "tickets": 1, "total": "1200.00", "cout": "840.00",
        "benefice": "360.00", "marge": "30.00",
    }
    assert caissiers["Koffi N’Guessan"] == {
        "nom": "Koffi N’Guessan", "tickets": 1, "total": "600.00", "cout": "420.00",
        "benefice": "180.00", "marge": "30.00",
    }
    assert rapport["ventes"]["par_produit"][0]["sku"] == variant.sku
    assert rapport["ventes"]["par_produit"][0]["total"] == "1800.00"
    assert rapport["ventes"]["par_produit"][0]["unites"] == "3.000"
    assert rapport["ventes"]["tickets"][0]["heure"] == "09:00"
    assert rapport["ventes"]["tickets"][1]["heure"] == "10:00"
    assert rapport["analyse"][0] == "Ventes à la caisse le 15 octobre 2026 : 1,800.00 pour 2 ticket(s)."


def test_le_rapport_journalier_compte_les_entrees_sans_fausser_le_benefice(branch, variant, manager):
    _stock_initial(branch, variant, manager, moment=datetime.combine(date(2026, 9, 25), time(9), tzinfo=ZoneInfo("UTC")))
    reception = apply_movement(
        branch=branch, variant=variant, quantity=Decimal("50"), unit_cost=COUT,
        movement_type=MovementType.PURCHASE_IN, created_by=manager,
    )
    _dater(StockMovement.objects.filter(pk=reception.pk), _jour(time(8)))
    _vente(branch, variant, manager, quantite=Decimal("2"), moment=_jour(time(9)))

    rapport = services.rapport_journalier([branch.id], date(2026, 10, 15))

    assert rapport["stock"]["achats"] == "21000.00"
    assert rapport["stock"]["entrees"] == "21000.00"
    assert rapport["stock"]["valeur_cloture"] == "62160.00"
    assert rapport["resultat"]["cout_marchandises_vendues"] == "840.00"
    assert rapport["resultat"]["benefice_brut"] == "360.00"
    assert rapport["resultat"]["marge_brute"] == "30.00"


def test_le_rapport_journalier_web_et_ses_permissions(login, branch, branch2, variant, manager, cashier, outsider):
    _stock_initial(branch, variant, manager, moment=datetime.combine(date(2026, 9, 25), time(9), tzinfo=ZoneInfo("UTC")))
    _vente(branch, variant, manager, moment=_jour(time(9)))
    client = login(manager, branch)

    response = client.get("/api/v1/reports/journalier/", {"date": "2026-10-15", "branche": branch.id})

    assert response.status_code == 200, response.data
    corps = response.data
    assert corps["periode"]["debut"] == "2026-10-15"
    assert corps["perimetre"]["noms"] == ["Marché Central"]
    assert corps["stock"]["valeur_ouverture"] == "42000.00"
    assert corps["resultat"]["benefice_brut"] == "360.00"
    assert corps["ventes"]["par_caissier"][0]["nom"] == "Marc Kouassi"

    sans_date = client.get("/api/v1/reports/journalier/").data
    aujourdhui = datetime.now(ZoneInfo("Africa/Abidjan")).date().isoformat()
    assert sans_date["periode"]["debut"] == aujourdhui

    invalide = client.get("/api/v1/reports/journalier/", {"date": "15/10/2026"})
    assert invalide.status_code == 400
    assert invalide.data["error"]["code"] == "invalid_period"
    assert "AAAA-MM-JJ" in invalide.data["error"]["message"]

    assert login(cashier, branch).get("/api/v1/reports/journalier/", {"date": "2026-10-15"}).status_code == 403
    refus = login(outsider, branch).get("/api/v1/reports/journalier/", {"date": "2026-10-15", "branche": branch.id})
    assert refus.status_code == 403
    assert "périmètre" in refus.data["error"]["message"]


def test_le_rapport_journalier_consolide_une_vente_en_dollars(branch, variant, manager, currency):
    dollar = _devise_usd(branch.company, currency)
    variant.currency = dollar
    variant.cost = Decimal("0")
    variant.save(update_fields=["currency", "cost"])
    _stock_initial(branch, variant, manager, moment=datetime.combine(date(2026, 9, 25), time(9), tzinfo=ZoneInfo("UTC")))
    _vente(branch, variant, manager, quantite=Decimal("1"), moment=_jour(time(9)))

    rapport = services.rapport_journalier([branch.id], date(2026, 10, 15))

    assert rapport["devise_reference"]["code"] == "XOF"
    assert rapport["ventes"]["total"] == "360000.00"
    assert rapport["resultat"]["benefice_brut"] == "360000.00"


def test_le_rapport_journalier_deduit_les_retours_rembourses_du_resultat(branch, variant, manager):
    from sales.models import Return

    _stock_initial(branch, variant, manager, moment=datetime.combine(date(2026, 9, 25), time(9), tzinfo=ZoneInfo("UTC")))
    caisse = _caisse(branch, branch.company, manager)
    vente, _ = _vente(
        branch, variant, manager, quantite=Decimal("2"),
        moment=datetime.combine(date(2026, 10, 14), time(12), tzinfo=ZoneInfo("UTC")), caisse=caisse,
    )
    retour, _ = sales_services.create_return(
        vente,
        lines=[{"sale_line": vente.lines.first().id, "quantity": Decimal("1")}],
        reason="Retour test",
        user=manager,
        restock=True,
        refund=True,
        refund_method=PaymentMethod.CASH,
        session=caisse[1],
    )
    _dater(Return.objects.filter(pk=retour.pk), _jour(time(10)))
    _dater(
        StockMovement.objects.filter(
            reference_type="Return", reference_id=str(retour.pk), movement_type=MovementType.RETURN_IN
        ),
        _jour(time(10)),
    )

    rapport = services.rapport_journalier([branch.id], date(2026, 10, 15))

    assert rapport["ventes"]["total"] == "0.00"
    assert rapport["ventes"]["retours"] == {"montant": "600.00", "nombre": 1}
    assert rapport["resultat"]["chiffre_affaires"] == "-600.00"
    assert rapport["resultat"]["ventes_brutes"] == "0.00"
    assert rapport["resultat"]["retours_deduits"] == "600.00"
    assert rapport["resultat"]["cout_marchandises_vendues"] == "-420.00"
    assert rapport["resultat"]["benefice_brut"] == "-180.00"


def test_le_rapport_journalier_montre_le_prix_de_vente_et_la_marge_potentielle(branch, variant, manager):
    variant.cost = Decimal("2000")
    variant.price = Decimal("3000")
    variant.save(update_fields=["cost", "price"])
    _stock_initial(branch, variant, manager, quantite=Decimal("5"), moment=datetime.combine(date(2026, 9, 25), time(9), tzinfo=ZoneInfo("UTC")))
    caisse = _caisse(branch, branch.company, manager)
    _vente_custom, _ = sales_services.create_sale(
        branch=branch,
        cashier=manager,
        lines=[{"variant": variant.id, "quantity": Decimal("1")}],
        payments=[{"method": PaymentMethod.CASH, "amount": Decimal("3000"), "tendered": Decimal("3000")}],
        register=caisse[0],
        session=caisse[1],
        occurred_at=_jour(time(9)),
    )
    _dater(StockMovement.objects.filter(reference_type="Sale", reference_id=str(_vente_custom.pk)), _jour(time(9)))

    rapport = services.rapport_journalier([branch.id], date(2026, 10, 15))

    assert rapport["stock"]["valeur_ouverture"] == "10000.00"
    assert rapport["stock"]["valeur_vente_ouverture"] == "15000.00"
    assert rapport["stock"]["marge_potentielle_ouverture"] == "5000.00"
    assert rapport["stock"]["valeur_cloture"] == "8000.00"
    assert rapport["stock"]["valeur_vente_cloture"] == "12000.00"
    assert rapport["stock"]["marge_potentielle_cloture"] == "4000.00"
    assert rapport["resultat"]["chiffre_affaires"] == "3000.00"
    assert rapport["resultat"]["cout_marchandises_vendues"] == "2000.00"
    assert rapport["resultat"]["benefice_brut"] == "1000.00"
    assert "15,000.00" in rapport["analyse"][2]
    assert "coût 10,000.00 + marge potentielle 5,000.00" in rapport["analyse"][2]
    assert "12,000.00" in rapport["analyse"][2]


def test_le_rapport_journalier_deduit_le_stock_negatif_de_la_cloture(branch, variant, manager):
    """Un stock négatif (ajustement) reste une dette : il doit réduire la clôture et le bénéfice."""
    _stock_initial(branch, variant, manager, quantite=Decimal("2"), moment=datetime.combine(date(2026, 9, 25), time(9), tzinfo=ZoneInfo("UTC")))
    caisse = _caisse(branch, branch.company, manager)
    vente, _ = sales_services.create_sale(
        branch=branch,
        cashier=manager,
        lines=[{"variant": variant.id, "quantity": Decimal("2")}],
        payments=[{"method": PaymentMethod.CASH, "amount": Decimal("1200"), "tendered": Decimal("1200")}],
        register=caisse[0],
        session=caisse[1],
        occurred_at=_jour(time(9)),
    )
    _dater(StockMovement.objects.filter(reference_type="Sale", reference_id=str(vente.pk)), _jour(time(9)))
    ecart = apply_movement(
        branch=branch,
        variant=variant,
        quantity=Decimal("-1"),
        movement_type=MovementType.ADJUSTMENT,
        reason="Écart d'inventaire",
        created_by=manager,
        allow_negative=True,
    )
    _dater(StockMovement.objects.filter(pk=ecart.pk), _jour(time(10)))

    rapport = services.rapport_journalier([branch.id], date(2026, 10, 15))

    assert Stock.objects.get(branch=branch, variant=variant).quantity == Decimal("-1.000")
    assert rapport["stock"]["valeur_cloture"] == "-420.00"
    assert rapport["stock"]["valeur_vente_cloture"] == "-600.00"
    assert rapport["stock"]["negatifs_nombre"] == 1
    assert rapport["stock"]["negatifs_valeur"] == "-420.00"
    assert rapport["stock"]["negatifs"][0]["sku"] == variant.sku
    assert rapport["stock"]["negatifs"][0]["branche_id"] == branch.id
    assert rapport["stock"]["negatifs"][0]["quantite"] == "-1.000"
    assert any("ALERTE stock négatif" in phrase for phrase in rapport["analyse"])
    assert rapport["resultat"]["cout_marchandises_vendues"] == "840.00"
    assert rapport["resultat"]["benefice_brut"] == "360.00"

    mensuel = services.rapport([branch.id], date(2026, 10, 1), date(2026, 10, 31))
    assert mensuel["inventaire"]["negatifs_nombre"] == 1
    assert mensuel["inventaire"]["negatifs"][0]["sku"] == variant.sku
    assert any("ALERTE stock négatif" in phrase for phrase in mensuel["analyse"])


def test_le_rapport_journalier_accepte_une_plage_de_dates(branch, variant, manager):
    _stock_initial(branch, variant, manager, moment=datetime.combine(date(2026, 9, 25), time(9), tzinfo=ZoneInfo("UTC")))
    caisse = _caisse(branch, branch.company, manager)
    _vente(branch, variant, manager, quantite=Decimal("1"), moment=datetime.combine(date(2026, 10, 12), time(9), tzinfo=ZoneInfo("UTC")), caisse=caisse)
    _vente(branch, variant, manager, quantite=Decimal("1"), moment=datetime.combine(date(2026, 10, 18), time(9), tzinfo=ZoneInfo("UTC")), caisse=caisse)
    _vente(branch, variant, manager, quantite=Decimal("1"), moment=datetime.combine(date(2026, 10, 21), time(9), tzinfo=ZoneInfo("UTC")), caisse=caisse)

    rapport = services.rapport_journalier([branch.id], date(2026, 10, 10), date(2026, 10, 20))

    assert rapport["periode"] == {"debut": "2026-10-10", "fin": "2026-10-20", "jours": 11}
    assert rapport["ventes"]["transactions"] == 2
    assert rapport["ventes"]["total"] == "1200.00"
    assert rapport["stock"]["valeur_ouverture"] == "42000.00"
    assert rapport["stock"]["valeur_cloture"] == "41160.00"
    assert rapport["resultat"]["benefice_brut"] == "360.00"


def test_le_rapport_journalier_web_accepte_debut_et_fin(login, branch, variant, manager):
    _stock_initial(branch, variant, manager, moment=datetime.combine(date(2026, 9, 25), time(9), tzinfo=ZoneInfo("UTC")))
    _vente(branch, variant, manager, quantite=Decimal("1"), moment=datetime.combine(date(2026, 10, 12), time(9), tzinfo=ZoneInfo("UTC")))
    client = login(manager, branch)
    response = client.get("/api/v1/reports/journalier/", {"debut": "2026-10-10", "fin": "2026-10-20"})
    assert response.status_code == 200, response.data
    assert response.data["periode"] == {"debut": "2026-10-10", "fin": "2026-10-20", "jours": 11}
    inverse = client.get("/api/v1/reports/journalier/", {"debut": "2026-10-20", "fin": "2026-10-10"})
    assert inverse.status_code == 400
    trop_long = client.get("/api/v1/reports/journalier/", {"debut": "2025-01-01", "fin": "2026-12-31"})
    assert trop_long.status_code == 400


def test_le_rapport_journalier_ne_fabrique_pas_de_benefice_avec_un_void_differe(branch, variant, manager):
    _stock_initial(branch, variant, manager, moment=datetime.combine(date(2026, 9, 25), time(9), tzinfo=ZoneInfo("UTC")))
    caisse = _caisse(branch, branch.company, manager)
    vente, _ = _vente(
        branch, variant, manager, quantite=Decimal("2"),
        moment=datetime.combine(date(2026, 10, 14), time(12), tzinfo=ZoneInfo("UTC")), caisse=caisse,
    )
    sales_services.void_sale(vente, manager, "Annulation différée")
    _dater(
        StockMovement.objects.filter(
            reference_type="Sale", reference_id=str(vente.pk), movement_type=MovementType.SALE_REVERSAL
        ),
        _jour(time(9)),
    )

    veille = services.rapport_journalier([branch.id], date(2026, 10, 14))
    lendemain = services.rapport_journalier([branch.id], date(2026, 10, 15))

    assert veille["ventes"]["total"] == "0.00"
    assert veille["resultat"]["cout_marchandises_vendues"] == "0.00"
    assert veille["resultat"]["benefice_brut"] == "0.00"
    assert lendemain["ventes"]["total"] == "0.00"
    assert lendemain["resultat"]["cout_marchandises_vendues"] == "0.00"
    assert lendemain["resultat"]["benefice_brut"] == "0.00"
