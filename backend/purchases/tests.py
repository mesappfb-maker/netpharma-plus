"""Règles métier des achats : unicité fournisseur, totaux serveur, réception et permissions."""

import io
from decimal import Decimal

import pytest
from django.core.files.uploadedfile import SimpleUploadedFile
from rest_framework import status
from rest_framework.test import APIRequestFactory, force_authenticate

from core.exceptions import BusinessRuleViolation
from inventory.services import available_quantity
from purchases import services
from purchases.models import PurchaseOrder, PurchaseOrderLine, Supplier
from purchases.views import PurchaseOrderViewSet, SupplierViewSet

pytestmark = pytest.mark.django_db

factory = APIRequestFactory()
PO_BASE = "/api/v1/purchase-orders/"
SUP_BASE = "/api/v1/suppliers/"


def call(view_class, action, base, user, data=None, **url_kwargs):
    request = factory.post(base, data or {}, format="json")
    force_authenticate(request, user=user)
    view = view_class.as_view({"post": action})
    response = view(request, **url_kwargs)
    response.render()
    return response


def make_supplier(company, code="FRS-01", name="Grossiste Nord"):
    return Supplier.objects.create(company=company, code=code, name=name)


def make_order(company, branch, supplier, variant, quantity="10", unit_cost="500.00"):
    order = PurchaseOrder.objects.create(company=company, branch=branch, supplier=supplier, reference="PO-001")
    PurchaseOrderLine.objects.create(
        order=order, variant=variant, quantity=Decimal(quantity), unit_cost=Decimal(unit_cost)
    )
    order.recalculate_totals()
    return order


def test_le_code_fournisseur_est_unique_par_entreprise(manager, company, branch):
    make_supplier(company, code="FRS-01")
    response = call(
        SupplierViewSet, "create", SUP_BASE, manager,
        {"company": company.id, "name": "Autre grossiste", "code": "frs-01"},
    )
    assert response.status_code == 422


def test_la_suppression_d_un_fournisseur_larchive_sans_le_detruire(manager, company):
    supplier = make_supplier(company)
    view = SupplierViewSet.as_view({"delete": "destroy"})
    request = factory.delete(f"{SUP_BASE}{supplier.id}/")
    force_authenticate(request, user=manager)
    response = view(request, pk=supplier.id)
    response.render()
    assert response.status_code == 204
    assert Supplier.objects.filter(pk=supplier.pk).exists()
    assert Supplier.objects.get(pk=supplier.pk).status == Supplier.Status.ARCHIVED


def test_la_creation_de_commande_calcule_les_totaux_cote_serveur(manager, company, branch, variant):
    supplier = make_supplier(company)
    response = call(
        PurchaseOrderViewSet, "create", PO_BASE, manager,
        {"branch": branch.id, "supplier": supplier.id,
         "lines": [{"variant": variant.id, "quantity": "10", "unit_cost": "500.00"}]},
    )
    assert response.status_code == 201, response.data
    assert response.data["subtotal"] == "5000.00"
    assert response.data["tax_total"] == "900.00"
    assert response.data["total"] == "5900.00"


def test_les_frais_de_transport_et_manutention_deviennent_des_depenses(manager, company, branch, variant):
    from cash.models import Expense
    from reports.services import famille_de_depense

    supplier = make_supplier(company)
    response = call(
        PurchaseOrderViewSet, "create", PO_BASE, manager,
        {
            "branch": branch.id,
            "supplier": supplier.id,
            "transport_cost": "5000",
            "handling_cost": "2000",
            "lines": [{"variant": variant.id, "quantity": "10", "unit_cost": "500.00"}],
        },
    )
    assert response.status_code == 201, response.data
    assert response.data["transport_cost"] == "5000.00"
    assert response.data["handling_cost"] == "2000.00"
    order = PurchaseOrder.objects.get(pk=response.data["id"])
    assert order.transport_cost == Decimal("5000.00")
    assert order.handling_cost == Decimal("2000.00")
    expenses = list(Expense.objects.filter(branch=branch).order_by("category"))
    assert [(row.category, row.amount) for row in expenses] == [
        ("manutention", Decimal("2000.00")),
        ("transport", Decimal("5000.00")),
    ]
    assert all(order.reference in row.label for row in expenses)
    assert famille_de_depense("manutention", "Manutention") == ("transport", "Transport")


def test_annuler_une_entree_validee_retire_le_stock_et_les_frais(login, manager, super_admin, company, branch, variant):
    from cash.models import Expense

    supplier = make_supplier(company)
    created = call(
        PurchaseOrderViewSet, "create", PO_BASE, manager,
        {
            "branch": branch.id,
            "supplier": supplier.id,
            "transport_cost": "3000",
            "handling_cost": "1000",
            "lines": [{"variant": variant.id, "quantity": "10", "unit_cost": "500.00"}],
        },
    )
    assert created.status_code == 201, created.data
    order = PurchaseOrder.objects.get(pk=created.data["id"])
    services.receive_purchase_order(order, super_admin)
    assert available_quantity(branch, variant) == Decimal("10.000")
    assert Expense.objects.filter(branch=branch).count() == 2

    refused = login(manager, branch).post(f"/api/v1/purchase-orders/{order.id}/cancel-entry/", {"reason": "Erreur"}, format="json")
    assert refused.status_code == 403
    cancelled = login(super_admin, branch).post(
        f"/api/v1/purchase-orders/{order.id}/cancel-entry/", {"reason": "Mauvaise facture"}, format="json"
    )
    assert cancelled.status_code == 200, cancelled.data
    assert cancelled.data["status"] == "cancelled"
    assert available_quantity(branch, variant) == Decimal("0.000")
    assert Expense.objects.filter(branch=branch).count() == 0
    order.refresh_from_db()
    assert order.status == PurchaseOrder.Status.CANCELLED
    again = login(super_admin, branch).post(f"/api/v1/purchase-orders/{order.id}/cancel-entry/", {}, format="json")
    assert again.status_code == 400


def test_modifier_une_entree_validee_annule_l_ancienne_et_cree_la_corrigee(login, manager, super_admin, company, branch, variant):
    from cash.models import Expense

    supplier = make_supplier(company)
    created = call(
        PurchaseOrderViewSet, "create", PO_BASE, manager,
        {
            "branch": branch.id,
            "supplier": supplier.id,
            "transport_cost": "1000",
            "lines": [{"variant": variant.id, "quantity": "10", "unit_cost": "500.00"}],
        },
    )
    order = PurchaseOrder.objects.get(pk=created.data["id"])
    services.receive_purchase_order(order, super_admin)
    assert available_quantity(branch, variant) == Decimal("10.000")

    response = login(super_admin, branch).post(
        f"/api/v1/purchase-orders/{order.id}/modify-entry/",
        {
            "supplier": supplier.id,
            "supplier_invoice_number": "FAC-CORRIGEE",
            "transport_cost": "2500",
            "handling_cost": "500",
            "lines": [{"variant": variant.id, "quantity": "7", "unit_cost": "600.00"}],
        },
        format="json",
    )
    assert response.status_code == 201, response.data
    order.refresh_from_db()
    assert order.status == PurchaseOrder.Status.CANCELLED
    replacement = PurchaseOrder.objects.get(pk=response.data["id"])
    assert replacement.status == PurchaseOrder.Status.RECEIVED
    assert replacement.branch_id == branch.id
    assert replacement.transport_cost == Decimal("2500.00")
    assert replacement.handling_cost == Decimal("500.00")
    assert response.data["receipts"]
    assert available_quantity(branch, variant) == Decimal("7.000")
    variant.refresh_from_db()
    assert variant.cost == Decimal("600.00")
    expenses = list(Expense.objects.filter(branch=branch).order_by("category"))
    assert [(row.category, row.amount) for row in expenses] == [
        ("manutention", Decimal("500.00")),
        ("transport", Decimal("2500.00")),
    ]
    assert all(replacement.reference in row.label for row in expenses)


def test_la_reception_incremente_le_stock_de_la_branche(company, branch, variant, manager):
    supplier = make_supplier(company)
    order = make_order(company, branch, supplier, variant, quantity="10")
    services.receive_purchase_order(order, manager, None)
    assert available_quantity(branch, variant) == Decimal("10.000")
    order.refresh_from_db()
    assert order.status == PurchaseOrder.Status.RECEIVED


def test_la_reception_partielle_laisse_la_commande_en_attente(company, branch, variant, manager):
    supplier = make_supplier(company)
    order = make_order(company, branch, supplier, variant, quantity="10")
    line = order.lines.first()
    services.receive_purchase_order(order, manager, {line.id: Decimal(4)})
    assert available_quantity(branch, variant) == Decimal("4.000")
    order.refresh_from_db()
    assert order.status == PurchaseOrder.Status.PARTIALLY_RECEIVED


def test_une_double_reception_complete_est_refusee(company, branch, variant, manager):
    supplier = make_supplier(company)
    order = make_order(company, branch, supplier, variant, quantity="10")
    services.receive_purchase_order(order, manager, None)
    with pytest.raises(BusinessRuleViolation):
        services.receive_purchase_order(order, manager, None)
    assert available_quantity(branch, variant) == Decimal("10.000")


def test_la_sur_reception_est_refusee(company, branch, variant, manager):
    supplier = make_supplier(company)
    order = make_order(company, branch, supplier, variant, quantity="10")
    line = order.lines.first()
    with pytest.raises(BusinessRuleViolation):
        services.receive_purchase_order(order, manager, {line.id: Decimal(11)})
    assert available_quantity(branch, variant) == Decimal("0.000")


def test_commander_pour_une_branche_d_une_autre_entreprise_est_refuse(manager, branch, variant):
    from companies.models import Company

    foreign = Company.objects.create(name="Autre Groupe", base_currency=branch.company.base_currency)
    other_company_branch = foreign.branches.create(name="Boutique X", code="BX", is_active=True)
    supplier = make_supplier(manager.branches.first().company)
    response = call(
        PurchaseOrderViewSet, "create", PO_BASE, manager,
        {"branch": other_company_branch.id, "supplier": supplier.id,
         "lines": [{"variant": variant.id, "quantity": "5", "unit_cost": "100.00"}]},
    )
    assert response.status_code == 422


def test_le_caissier_ne_peut_pas_creer_de_commande(cashier, company, branch, variant):
    supplier = make_supplier(company)
    response = call(
        PurchaseOrderViewSet, "create", PO_BASE, cashier,
        {"branch": branch.id, "supplier": supplier.id,
         "lines": [{"variant": variant.id, "quantity": "5", "unit_cost": "100.00"}]},
    )
    assert response.status_code == 403


def test_le_caissier_ne_peut_pas_creer_de_fournisseur(cashier, company):
    response = call(
        SupplierViewSet, "create", SUP_BASE, cashier,
        {"company": company.id, "name": "Grossiste Sud", "code": "FRS-02"},
    )
    assert response.status_code == 403


def test_annuler_un_bon_le_marque_cancelle_sans_le_detruire(manager, company, branch, variant):
    """Le geste « Annuler » de l'écran Achats : DELETE = annulation logique, jamais physique."""
    order = make_order(company, branch, make_supplier(company), variant)
    view = PurchaseOrderViewSet.as_view({"delete": "destroy"})
    request = factory.delete(f"{PO_BASE}{order.id}/")
    force_authenticate(request, user=manager)
    response = view(request, pk=order.id)
    response.render()
    assert response.status_code == 204
    assert PurchaseOrder.objects.filter(pk=order.pk).exists()
    assert PurchaseOrder.objects.get(pk=order.pk).status == PurchaseOrder.Status.CANCELLED


def test_un_bon_receptionne_ne_peut_plus_etre_annule(manager, company, branch, variant):
    order = make_order(company, branch, make_supplier(company), variant)
    services.receive_purchase_order(order, manager)
    view = PurchaseOrderViewSet.as_view({"delete": "destroy"})
    request = factory.delete(f"{PO_BASE}{order.id}/")
    force_authenticate(request, user=manager)
    response = view(request, pk=order.id)
    response.render()
    assert response.status_code == 400, response.data
    assert PurchaseOrder.objects.get(pk=order.pk).status == PurchaseOrder.Status.RECEIVED


def test_modifier_un_bon_se_limite_au_brouillon_et_a_la_commande(manager, company, branch, variant):
    order = make_order(company, branch, make_supplier(company), variant)
    view = PurchaseOrderViewSet.as_view({"patch": "partial_update"})
    request = factory.patch(f"{PO_BASE}{order.id}/", {"notes": "Livraison avant 12h"}, format="json")
    force_authenticate(request, user=manager)
    response = view(request, pk=order.id)
    response.render()
    assert response.status_code == 200, response.data
    assert PurchaseOrder.objects.get(pk=order.pk).notes == "Livraison avant 12h"

    services.receive_purchase_order(order, manager)
    request = factory.patch(f"{PO_BASE}{order.id}/", {"notes": "Trop tard"}, format="json")
    force_authenticate(request, user=manager)
    denied = view(request, pk=order.id)
    denied.render()
    assert denied.status_code == 400, denied.data


def test_la_ligne_de_bon_expose_la_vignette_produit(manager, company, branch, variant):
    """L'écran Achats doit pouvoir montrer la photo de l'article, variante d'abord puis produit."""
    variant.image_urls = ["/media/products/tshirt-coton.jpg"]
    variant.save(update_fields=["image_urls"])
    response = call(
        PurchaseOrderViewSet, "create", PO_BASE, manager,
        {"branch": branch.id, "supplier": make_supplier(company).id,
         "lines": [{"variant": variant.id, "quantity": "2", "unit_cost": "500.00"}]},
    )
    assert response.status_code == 201, response.data
    assert response.data["lines"][0]["image_url"] == "/media/products/tshirt-coton.jpg"


def test_la_vignette_de_ligne_replie_sur_l_image_du_produit(manager, company, branch, variant):
    product = variant.product
    product.image_urls = ["/media/products/eau-minerale-1-5l.jpg"]
    product.save(update_fields=["image_urls"])
    response = call(
        PurchaseOrderViewSet, "create", PO_BASE, manager,
        {"branch": branch.id, "supplier": make_supplier(company).id,
         "lines": [{"variant": variant.id, "quantity": "1", "unit_cost": "500.00"}]},
    )
    assert response.status_code == 201, response.data
    assert response.data["lines"][0]["image_url"] == "/media/products/eau-minerale-1-5l.jpg"


def test_une_ligne_sans_visuel_renvoie_une_vignette_vide(manager, company, branch, variant):
    response = call(
        PurchaseOrderViewSet, "create", PO_BASE, manager,
        {"branch": branch.id, "supplier": make_supplier(company).id,
         "lines": [{"variant": variant.id, "quantity": "1", "unit_cost": "500.00"}]},
    )
    assert response.status_code == 201, response.data
    assert response.data["lines"][0]["image_url"] == ""


def test_la_reception_est_reservee_a_l_admin(login, manager, super_admin, company, branch, variant):
    """Règle client : la réception écrit dans le stock, donc admin uniquement (comme les ajustements)."""
    order = make_order(company, branch, make_supplier(company), variant)

    refused = login(manager, branch).post(f"/api/v1/purchase-orders/{order.id}/receive/", {}, format="json")
    assert refused.status_code == 403, refused.data
    order.refresh_from_db()
    assert order.status == PurchaseOrder.Status.DRAFT

    accepted = login(super_admin, branch).post(f"/api/v1/purchase-orders/{order.id}/receive/", {}, format="json")
    assert accepted.status_code == 200, accepted.data
    order.refresh_from_db()
    assert order.status == PurchaseOrder.Status.RECEIVED


# --- Écran « Nouvelle entrée » : marge, remise, lot, numéro d'entrée -------------------------


def entry_payload(branch, supplier, variant, **line):
    """Le corps que l'écran d'entrée envoie : une ligne d'achat avec sa marge."""
    return {
        "branch": branch.id,
        "supplier": supplier.id,
        "lines": [{"variant": variant.id, "quantity": "16", "unit_cost": "740.00", **line}],
    }


def test_la_marge_en_pourcent_donne_le_prix_de_vente_a_afficher(manager, company, branch, variant):
    """740 FC + 35 % : le gérant doit voir le prix de vente et le gain avant d'enregistrer."""
    response = call(
        PurchaseOrderViewSet, "create", PO_BASE, manager,
        entry_payload(branch, make_supplier(company), variant,
                      margin_type="percent", margin_value="35"),
    )
    assert response.status_code == 201, response.data
    line = response.data["lines"][0]
    assert line["unit_landed_cost"] == "740.00"
    assert line["suggested_sale_price"] == "999.00"
    assert line["expected_benefit"] == "4144.00"
    assert response.data["cost_total"] == "11840.00"
    assert response.data["benefit_total"] == "4144.00"


def test_la_marge_en_montant_ajoute_le_gain_choisi(manager, company, branch, variant):
    """« On ajoute 260 FC » doit donner exactement 1 000 FC, pas un pourcentage approximatif."""
    response = call(
        PurchaseOrderViewSet, "create", PO_BASE, manager,
        entry_payload(branch, make_supplier(company), variant,
                      margin_type="amount", margin_value="260.00"),
    )
    assert response.status_code == 201, response.data
    line = response.data["lines"][0]
    assert line["suggested_sale_price"] == "1000.00"
    assert line["expected_benefit"] == "4160.00"


def test_le_prix_de_vente_saisi_passe_devant_la_marge(manager, company, branch, variant):
    """Le gérant qui arrondit lui-même à 1 000 FC n'est pas contrarié par le calcul de marge."""
    response = call(
        PurchaseOrderViewSet, "create", PO_BASE, manager,
        entry_payload(branch, make_supplier(company), variant,
                      margin_type="percent", margin_value="35", sale_price="1000.00"),
    )
    assert response.status_code == 201, response.data
    assert response.data["lines"][0]["suggested_sale_price"] == "1000.00"


def test_la_remise_du_fournisseur_baisse_le_cout_reel(manager, company, branch, variant):
    """Le stock doit entrer à ce qui a vraiment été payé, pas au prix affiché sur la facture."""
    response = call(
        PurchaseOrderViewSet, "create", PO_BASE, manager,
        entry_payload(branch, make_supplier(company), variant, quantity="5",
                      unit_cost="1000.00", discount_percent="10"),
    )
    assert response.status_code == 201, response.data
    line = response.data["lines"][0]
    assert line["unit_landed_cost"] == "900.00"
    assert line["line_total"] == "4500.00"
    assert response.data["subtotal"] == "4500.00"


def test_l_enregistrer_en_un_appel_fait_entrer_le_stock_et_les_prix(login, super_admin, company, branch, variant):
    """Valider l'écran d'entrée : stock, coût et prix de vente de la fiche sont écrits d'un coup."""
    client = login(super_admin, branch)
    response = client.post(
        PO_BASE,
        {**entry_payload(branch, make_supplier(company), variant,
                         margin_type="percent", margin_value="35"),
         "receive": "true",
         "supplier_invoice_number": "fac-2026-118",
         "invoice_date": "2026-10-20"},
        format="json",
    )
    assert response.status_code == 201, response.data
    assert response.data["status"] == PurchaseOrder.Status.RECEIVED
    assert response.data["supplier_invoice_number"] == "FAC-2026-118"
    assert response.data["receipts"][0]["received_by"] == "Awa Traoré"
    variant.refresh_from_db()
    assert variant.cost == Decimal("740.00")
    assert variant.price == Decimal("999.00")
    assert available_quantity(branch, variant) == Decimal("16.000")


def test_l_entree_refusee_sans_permission_de_stock_ne_cre_rien(login, manager, company, branch, variant):
    """Le gérant peut dresser un bon ; il ne peut pas, par le même geste, gonfler le stock."""
    response = login(manager, branch).post(
        PO_BASE, {**entry_payload(branch, make_supplier(company), variant), "receive": "true"}, format="json"
    )
    assert response.status_code == 400, response.data
    assert "stock" in response.data["error"]["message"].lower()
    assert PurchaseOrder.objects.count() == 0
    assert available_quantity(branch, variant) == Decimal("0.000")


def test_l_entree_cree_le_lot_avec_sa_date_de_peremption(login, super_admin, company, branch, variant):
    """Péremption et numéro de lot optionnels : absents, aucun lot vide n'encombre les alertes."""
    from datetime import date

    from inventory.models import Lot

    client = login(super_admin, branch)
    response = client.post(
        PO_BASE,
        {**entry_payload(branch, make_supplier(company), variant, quantity="12",
                         unit_cost="740.00", expiry_date="2027-03-31", lot_code="LOT-2027-03"),
         "receive": "true",
         "supplier_invoice_number": "FAC-118"},
        format="json",
    )
    assert response.status_code == 201, response.data
    lot = Lot.objects.get(branch=branch, variant=variant, code="LOT-2027-03")
    assert lot.expiry_date == date(2027, 3, 31)
    assert lot.quantity == Decimal("12.000")
    assert lot.unit_cost == Decimal("740.00")
    assert lot.supplier_reference == "FAC-118"

    plain = client.post(
        PO_BASE,
        {**entry_payload(branch, Supplier.objects.create(company=company, code="FRS-02", name="Autre"),
                         variant=variant, quantity="1", unit_cost="740.00"),
         "receive": "true"},
        format="json",
    )
    assert plain.status_code == 201, plain.data
    assert Lot.objects.filter(branch=branch, variant=variant).count() == 1


def test_le_numero_d_entree_est_sequentiel_et_unique(login, super_admin, company, branch, variant):
    """Chaque entrée validée porte son numéro, et deux entrées ne peuvent pas le partager."""
    from purchases.models import GoodsReceipt

    client = login(super_admin, branch)
    for code in ("FRS-01", "FRS-02"):
        supplier, _ = Supplier.objects.get_or_create(
            company=company, code=code, defaults={"name": f"Grossiste {code}"}
        )
        response = client.post(
            PO_BASE,
            {**entry_payload(branch, supplier, variant, quantity="1", unit_cost="500.00"), "receive": "true"},
            format="json",
        )
        assert response.status_code == 201, response.data
        assert response.data["receipts"][0]["reference"]

    assert GoodsReceipt.objects.count() == 2
    assert sorted(r.reference for r in GoodsReceipt.objects.all()) == [
        f"ENT-{company.id:05d}-000001",
        f"ENT-{company.id:05d}-000002",
    ]


def test_une_entree_validee_ne_se_remodifie_plus(login, super_admin, company, branch, variant):
    """Une entrée comptabilisée est une pièce : on la corrige par une nouvelle entrée, pas en place."""
    client = login(super_admin, branch)
    created = client.post(
        PO_BASE,
        {**entry_payload(branch, make_supplier(company), variant, quantity="1", unit_cost="500.00"),
         "receive": "true"},
        format="json",
    )
    assert created.status_code == 201, created.data
    order_id = created.data["id"]
    patched = client.patch(f"{PO_BASE}{order_id}/", {"notes": "On retire une caisse"}, format="json")
    assert patched.status_code == 400, patched.data
    deleted = client.delete(f"{PO_BASE}{order_id}/")
    assert deleted.status_code == 400, deleted.data
    assert PurchaseOrder.objects.get(pk=order_id).status == PurchaseOrder.Status.RECEIVED


def test_l_entree_laisse_l_historique_de_l_operateur(
    login, super_admin, company, branch, variant, django_capture_on_commit_callbacks
):
    """Traçabilité demandée : qui a enregistré l'entrée, à quelle heure, avec quelle facture."""
    from audit.models import AuditLog

    client = login(super_admin, branch)
    with django_capture_on_commit_callbacks(execute=True):
        response = client.post(
            PO_BASE,
            {**entry_payload(branch, make_supplier(company), variant, quantity="1", unit_cost="500.00"),
             "receive": "true",
             "supplier_invoice_number": "FAC-2026-118",
             "entry_note": "Livraison reçue abîmée : 1 carton refusé"},
            format="json",
        )
    assert response.status_code == 201, response.data
    entry = AuditLog.objects.get(action="purchase_receive")
    assert entry.user == super_admin
    assert entry.branch == branch
    assert entry.created_at is not None
    assert entry.changes["reference"] == f"ENT-{company.id:05d}-000001"
    assert entry.changes["supplier_invoice_number"] == "FAC-2026-118"
    from purchases.models import GoodsReceipt

    assert GoodsReceipt.objects.get().note.startswith("Livraison reçue abîmée")


def test_le_bon_porte_le_nom_de_qui_l_a_saisi(login, manager, company, branch, variant):
    """La pièce doit dire d'où elle vient, même quand le journal d'audit reste fermé aux gérants."""
    client = login(manager, branch)
    response = client.post(
        PO_BASE,
        {**entry_payload(branch, make_supplier(company), variant, quantity="2", unit_cost="500.00"),
         "supplier_invoice_number": "fac-2026-118",
         "invoice_date": "2026-10-20"},
        format="json",
    )
    assert response.status_code == 201, response.data
    assert response.data["created_by"] == manager.id
    assert response.data["created_by_name"] == "Marc Kouassi"
    assert response.data["created_by_role_slugs"] == ["manager"]
    assert response.data["invoice_date"] == "2026-10-20"
    assert PurchaseOrder.objects.get(pk=response.data["id"]).created_by == manager


def test_l_entree_dit_qui_a_recu_et_a_quelle_heure(
    login, super_admin, company, branch, variant, django_capture_on_commit_callbacks
):
    """« 20/10/2026 14:32 · Awa (super admin) » : l'heure complète et le rôle sortent du serveur."""
    client = login(super_admin, branch)
    with django_capture_on_commit_callbacks(execute=True):
        response = client.post(
            PO_BASE,
            {**entry_payload(branch, make_supplier(company), variant, quantity="1", unit_cost="500.00"),
             "receive": "true"},
            format="json",
        )
    assert response.status_code == 201, response.data
    receipt = response.data["receipts"][0]
    assert receipt["received_by_id"] == super_admin.id
    assert receipt["received_by_role_slugs"] == ["super_admin"]
    # Un horodatage complet, pas une date sèche : l'heure de la réception est la preuve cherchée.
    assert "T" in receipt["received_at"] and receipt["received_at"].endswith("+00:00")


def test_la_facture_d_un_bon_reste_lisible_apres_depart_du_compte(
    login, manager, super_admin, company, branch, variant
):
    """SET_NULL : le compte part, la facture et l'heure de l'entrée restent sur la pièce."""
    created = login(manager, branch).post(
        PO_BASE,
        {**entry_payload(branch, make_supplier(company), variant, quantity="1", unit_cost="500.00"),
         "supplier_invoice_number": "FAC-2026-118"},
        format="json",
    )
    assert created.status_code == 201, created.data
    order_id = created.data["id"]
    manager.delete()

    read = login(super_admin, branch).get(f"{PO_BASE}{order_id}/")
    assert read.status_code == 200, read.data
    assert read.data["created_by"] is None
    assert read.data["created_by_name"] == ""
    assert read.data["supplier_invoice_number"] == "FAC-2026-118"


def test_import_csv_fournisseurs_genere_le_code_et_relance_sans_doublon(company):
    from purchases.csv_import import import_suppliers

    texte = (
        "name;contact;phone;email;payment_terms\n"
        "Grossiste Nord;Mme Diallo;0700112233;nord@example.com;30 jours\n"
        "Laboratoire Central;M. Koffi;;labo@example.com;\n"
    )
    premier = import_suppliers(file_stream=io.StringIO(texte), company=company)
    assert premier["summary"] == {"created": 2, "updated": 0, "skipped": 0, "errors": 0, "categories": 0}
    nord = Supplier.objects.get(name="Grossiste Nord")
    assert nord.code == "GROSSISTE-NORD"
    assert nord.payment_terms == "30 jours"

    second = import_suppliers(file_stream=io.StringIO(texte.replace("Mme Diallo", "M. Diallo")), company=company)
    assert second["summary"]["created"] == 0
    assert second["summary"]["updated"] == 2
    assert Supplier.objects.filter(name="Grossiste Nord").count() == 1
    assert Supplier.objects.get(name="Grossiste Nord").contact == "M. Diallo"


def test_import_csv_fournisseurs_ignore_le_doublon_de_code_dans_le_fichier(company):
    from purchases.csv_import import import_suppliers

    texte = "name,code\nGrossiste Nord,FRS-01\nGrossiste Nord bis,FRS-01\n"
    report = import_suppliers(file_stream=io.StringIO(texte), company=company)
    assert report["summary"]["created"] == 1
    assert report["summary"]["skipped"] == 1
    assert report["skipped"][0]["reason"] == "Doublon dans le fichier."
    assert Supplier.objects.get(code="FRS-01").name == "Grossiste Nord"


def test_import_csv_fournisseurs_par_l_api(login, manager, branch, company):
    fichier = SimpleUploadedFile(
        "fournisseurs.csv",
        "name,contact\nSahel Distribution,Awa\n".encode("utf-8"),
        content_type="text/csv",
    )
    response = login(manager, branch).post(
        "/api/v1/suppliers/import-csv/", {"file": fichier, "dry_run": "false"}, format="multipart"
    )
    assert response.status_code == status.HTTP_200_OK, response.data
    assert response.data["summary"]["created"] == 1
    assert Supplier.objects.filter(name="Sahel Distribution", company=company).exists()


def test_la_requisition_suggere_d_apres_les_ventes_et_le_stock(login, manager, branch, variant):
    from cash import services as cash_services
    from cash.models import CashRegister
    from inventory.services import initial_stock

    initial_stock(branch, variant, Decimal("5"), created_by=manager)
    register = CashRegister.objects.create(company=branch.company, branch=branch, name="Caisse 1", code="C1")
    cash_services.open_session(register, manager, Decimal("50000"))
    client = login(manager, branch)
    sale = client.post(
        "/api/v1/sales/",
        {
            "lines": [{"variant": variant.id, "quantity": "2"}],
            "payments": [{"method": "cash", "amount": "1200.00", "tendered": "1200.00"}],
        },
        format="json",
    )
    assert sale.status_code == 201, sale.data

    response = client.get("/api/v1/requisitions/suggestions/?period=day&horizon=14")
    assert response.status_code == 200, response.data
    body = response.data
    assert body["period"] == "day"
    assert body["days"] == 1
    assert body["horizon_days"] == 14
    assert len(body["items"]) == 1
    item = body["items"][0]
    assert item["variant"] == variant.id
    assert item["sold"] == "2.000"
    assert item["avg_per_day"] == "2.000"
    assert item["stock"] == "3.000"
    assert item["coverage_days"] == 1.5
    assert item["suggested"] == 25
    assert body["totals"]["to_order"] == 1
    assert body["totals"]["suggested_units"] == "25.000"


def test_la_requisition_refuse_une_periode_invalide_et_le_caissier(login, manager, cashier, branch, variant):
    client = login(manager, branch)
    bad = client.get("/api/v1/requisitions/suggestions/?period=custom&date_from=2026-12-10")
    assert bad.status_code in (400, 422), bad.data
    inverted = client.get(
        "/api/v1/requisitions/suggestions/?period=custom&date_from=2026-12-10&date_to=2026-12-01"
    )
    assert inverted.status_code in (400, 422), inverted.data
    teller = login(cashier, branch)
    forbidden = teller.get("/api/v1/requisitions/suggestions/?period=week")
    assert forbidden.status_code == 403, forbidden.data


def test_un_bon_se_commande_s_imprime_et_ne_se_commande_qu_une_fois(login, manager, company, branch, variant):
    supplier = make_supplier(company)
    order = make_order(company, branch, supplier, variant, quantity="4", unit_cost="500.00")
    client = login(manager, branch)
    doc = client.get(f"{PO_BASE}{order.id}/document/")
    assert doc.status_code == 200, doc.data
    assert doc.data["kind"] == "purchase_order"
    assert doc.data["reference"] == order.reference
    assert doc.data["supplier"] == supplier.name
    assert doc.data["company"] == company.name
    assert len(doc.data["lines"]) == 1
    assert doc.data["lines"][0]["line_total"] == "2000.00"
    assert doc.data["subtotal"] == "2000.00"
    assert Decimal(doc.data["total"]) == Decimal("2000.00") + Decimal(doc.data["tax_total"])
    ordered = client.post(f"{PO_BASE}{order.id}/order/")
    assert ordered.status_code == 200, ordered.data
    assert ordered.data["status"] == "ordered"
    again = client.post(f"{PO_BASE}{order.id}/order/")
    assert again.status_code == 200
    order.save()
    order.status = PurchaseOrder.Status.RECEIVED
    order.save(update_fields=["status"])
    refused = client.post(f"{PO_BASE}{order.id}/order/")
    assert refused.status_code == 400


def test_une_rupture_signalee_au_comptoir_remonte_dans_la_requisition(login, manager, cashier, branch, variant):
    from purchases.models import StockRequest

    teller = login(cashier, branch)
    first = teller.post(
        "/api/v1/requisitions/requests/",
        {"variant": variant.id, "quantity": "3", "note": "Demandé pour un enfant"},
        format="json",
    )
    assert first.status_code == 201, first.data
    assert first.data["status"] == "open"
    assert first.data["quantity"] == "3.000"
    assert first.data["requested_by_name"]
    again = teller.post(
        "/api/v1/requisitions/requests/",
        {"variant": variant.id, "quantity": "2.5", "note": "Revenir demain"},
        format="json",
    )
    assert again.status_code == 200, again.data
    assert again.data["id"] == first.data["id"]
    assert again.data["quantity"] == "5.500"
    assert StockRequest.objects.filter(variant=variant, status="open").count() == 1

    # Le caissier signale mais ne lit pas la liste ; le gérant, lui, la voit.
    assert teller.get("/api/v1/requisitions/requests/").status_code == 403
    boss = login(manager, branch)
    listing = boss.get("/api/v1/requisitions/requests/")
    assert listing.status_code == 200, listing.data
    assert listing.data["count"] == 1
    assert listing.data["results"][0]["note"] == "Demandé pour un enfant · Revenir demain"

    # Sans aucune vente sur la période, le produit demandé figure quand même dans la réquisition.
    suggestion = boss.get("/api/v1/requisitions/suggestions/?period=day&horizon=14")
    assert suggestion.status_code == 200, suggestion.data
    assert len(suggestion.data["items"]) == 1
    item = suggestion.data["items"][0]
    assert item["variant"] == variant.id
    assert item["sold"] == "0.000"
    assert item["requested"] == "5.500"
    assert item["request_note"] == "Demandé pour un enfant · Revenir demain"
    assert item["suggested"] == 6


def test_un_bon_de_commande_solde_les_ruptures_signalees(login, manager, cashier, company, branch, variant):
    teller = login(cashier, branch)
    created = teller.post(
        "/api/v1/requisitions/requests/", {"variant": variant.id, "quantity": "4"}, format="json"
    )
    assert created.status_code == 201, created.data
    boss = login(manager, branch)
    order = boss.post(PO_BASE, entry_payload(branch, make_supplier(company), variant), format="json")
    assert order.status_code == 201, order.data
    assert boss.get("/api/v1/requisitions/requests/").data["count"] == 0
    suggestion = boss.get("/api/v1/requisitions/suggestions/?period=day&horizon=14")
    assert suggestion.data["items"] == []


def test_une_rupture_invalide_est_refusee(login, manager, branch, variant):
    boss = login(manager, branch)
    negative = boss.post("/api/v1/requisitions/requests/", {"variant": variant.id, "quantity": "-2"}, format="json")
    assert negative.status_code in (400, 422), negative.data
    unknown = boss.post("/api/v1/requisitions/requests/", {"variant": 999999, "quantity": "1"}, format="json")
    assert unknown.status_code in (400, 422), unknown.data


def test_la_requisition_masque_couts_et_quantites_sans_les_permissions(login, manager, company, branch, variant):
    from accounts.models import Role, User, UserRole
    from core import permission_codes as pc
    from conftest import PASSWORD
    from purchases.models import StockRequest

    StockRequest.objects.create(
        company=company, branch=branch, variant=variant, quantity=Decimal("4"), note="Rupture"
    )
    role = Role.objects.create(
        company=company, name="Lecteur rapports", slug="lecteur-rapports", permissions=[pc.REPORT_VIEW]
    )
    reader = User.objects.create_user("rapport@soleil.ci", PASSWORD, full_name="Lecteur", default_branch=branch)
    reader.branches.set([branch])
    UserRole.objects.create(user=reader, role=role)

    boss = login(manager, branch)
    full = boss.get("/api/v1/requisitions/suggestions/?period=day&horizon=14").data["items"][0]
    assert full["stock"] == "0.000"
    assert full["unit_cost"] not in (None, "")
    assert full["estimated_cost"] not in (None, "")

    client = login(reader, branch)
    response = client.get("/api/v1/requisitions/suggestions/?period=day&horizon=14")
    assert response.status_code == 200, response.data
    item = response.data["items"][0]
    assert item["variant"] == variant.id
    assert item["suggested"] == 4
    assert item["stock"] is None
    assert item["sold"] is None
    assert item["unit_cost"] is None
    assert item["estimated_cost"] is None
    assert response.data["totals"]["estimated_cost"] is None
    assert response.data["totals"]["suggested_units"] is None
