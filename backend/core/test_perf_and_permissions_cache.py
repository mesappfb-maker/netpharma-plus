"""Non-régression : cache des droits toujours invalide après un changement et listes sans N+1."""

from datetime import timedelta
from decimal import Decimal

import pytest
from django.db import connection
from django.test.utils import CaptureQueriesContext
from django.utils import timezone

from accounts.models import Role, UserRole
from core import permission_codes as pc
from customers.models import Customer
from inventory.models import Stock
from products.models import Product, ProductAttribute, ProductAttributeLink, ProductVariant
from products.services import ensure_default_variant
from sales.models import DiscountApproval, Payment, PaymentMethod, Promotion, Sale, SaleLine


def _queries_count(callable_):
    with CaptureQueriesContext(connection) as captured:
        result = callable_()
        assert result.status_code == 200, getattr(result, "data", result)
    return len(captured), result


@pytest.mark.django_db
class TestPermissionCacheInvalidation:
    def test_repeat_reads_use_cache_and_return_a_copy(self, cashier, django_assert_num_queries):
        codes = cashier.permission_codes()
        assert pc.SALE_CREATE in codes
        codes.add("fake.permission")
        assert "fake.permission" not in cashier.permission_codes()
        with django_assert_num_queries(0):
            cashier.permission_codes()
            cashier.permission_codes()

    def test_role_permissions_save_invalidates_all_instances_of_same_user(self, company, branch, cashier):
        from accounts.models import User

        twin = User.objects.get(pk=cashier.pk)
        custom = Role.objects.create(
            company=company,
            slug="custom-sale",
            name="Vente personnalisée",
            permissions=[pc.SALE_CREATE],
            is_system=False,
        )
        cashier.role_assignments.exclude(role=custom).delete()
        UserRole.objects.create(user=cashier, role=custom)
        assert pc.SALE_CREATE in cashier.permission_codes()
        assert pc.SALE_CREATE in twin.permission_codes()
        assert "_permission_codes_cache" in cashier.__dict__
        assert "_permission_codes_cache" in twin.__dict__

        custom.permissions = []
        custom.save(update_fields=["permissions"])
        assert pc.SALE_CREATE not in cashier.permission_codes()
        assert pc.SALE_CREATE not in twin.permission_codes()

    def test_role_queryset_update_and_delete_invalidate(self, company, cashier):
        role = cashier.role_assignments.get().role
        assert cashier.permission_codes()
        Role.objects.filter(pk=role.pk).update(is_active=False)
        assert pc.SALE_CREATE not in cashier.permission_codes()

        extra = Role.objects.create(
            company=company, slug="temp-role", name="Temp", permissions=[pc.CREDIT_MANAGE], is_system=False
        )
        UserRole.objects.create(user=cashier, role=extra)
        assert pc.CREDIT_MANAGE in cashier.permission_codes()
        Role.objects.filter(pk=extra.pk).delete()
        assert pc.CREDIT_MANAGE not in cashier.permission_codes()

    def test_userrole_create_bulk_delete_and_update_invalidate(self, company, cashier):
        from accounts.models import User

        credit_role = Role.objects.create(
            company=company, slug="credit-only", name="Crédit", permissions=[pc.CREDIT_MANAGE]
        )
        assignment = UserRole.objects.create(user=cashier, role=credit_role)
        assert pc.CREDIT_MANAGE in cashier.permission_codes()

        UserRole.objects.filter(pk=assignment.pk).delete()
        assert pc.CREDIT_MANAGE not in cashier.permission_codes()

        UserRole.objects.create(user=cashier, role=credit_role)
        assert pc.CREDIT_MANAGE in cashier.permission_codes()

        target = User.objects.create_user(email="cible-cache@example.test", password="Pass#2026-test")
        base_role = Role.objects.create(
            company=company, slug="base-view", name="Lecture", permissions=[pc.PRODUCT_VIEW]
        )
        UserRole.objects.create(user=target, role=base_role)
        assert target.permission_codes() == {pc.PRODUCT_VIEW}
        UserRole.objects.filter(user=target, role=base_role).update(role=credit_role)
        assert target.permission_codes() == {pc.CREDIT_MANAGE}

        UserRole.objects.filter(user=target, role=credit_role).delete()
        assert target.permission_codes() == set()

    def test_user_save_and_refresh_invalidate_super_admin_flip(self, cashier):
        from accounts.models import User

        assert set(pc.ALL_PERMISSIONS) - cashier.permission_codes()
        cashier.is_super_admin = True
        cashier.save(update_fields=["is_super_admin"])
        assert set(pc.ALL_PERMISSIONS).issubset(cashier.permission_codes())

        User.objects.filter(pk=cashier.pk).update(is_super_admin=False)
        assert cashier.is_super_admin is True
        cashier.refresh_from_db()
        assert cashier.is_super_admin is False
        assert not set(pc.ALL_PERMISSIONS).issubset(cashier.permission_codes())

    def test_api_role_reassignment_takes_effect_immediately(self, login, super_admin, cashier, company, branch):
        admin_client = login(super_admin, branch)
        assert pc.SALE_CREATE in cashier.permission_codes()

        other_role = Role.objects.create(
            company=company, slug="no-sale-role", name="Sans vente", permissions=[pc.PRODUCT_VIEW]
        )
        patched = admin_client.patch(
            f"/api/v1/users/{cashier.id}/",
            {"roles": [other_role.id]},
            format="json",
        )
        assert patched.status_code == 200, patched.data
        assert pc.SALE_CREATE not in cashier.permission_codes()
        assert cashier.permission_codes() == {pc.PRODUCT_VIEW}

        me = admin_client.get(f"/api/v1/users/{cashier.id}/")
        assert me.status_code == 200
        assert me.data["permissions"] == [pc.PRODUCT_VIEW]


@pytest.mark.django_db
class TestQueryBudgetNoNPlusOne:
    def _make_sale(self, idx, company, branch, customer, cashier, currency, promotion, variant):
        sale = Sale.objects.create(
            company=company,
            branch=branch,
            number=f"V-{idx:05d}",
            customer=customer,
            cashier=cashier,
            currency=currency,
            subtotal=Decimal("1000"),
            grand_total=Decimal("1000"),
            paid_total=Decimal("1000"),
        )
        for line_idx in range(3):
            SaleLine.objects.create(
                sale=sale,
                variant=variant,
                product_name=f"Produit {line_idx}",
                sku=f"SKU-{idx}-{line_idx}",
                quantity=Decimal("1"),
                unit_price=Decimal("333.33"),
                unit_cost=Decimal("200"),
                line_total=Decimal("333.33"),
                net_amount=Decimal("333.33"),
                promotion=promotion,
                position=line_idx,
            )
        for pay_idx in range(2):
            Payment.objects.create(
                company=company,
                branch=branch,
                sale=sale,
                method=PaymentMethod.CASH,
                amount=Decimal("500"),
                tendered=Decimal("500"),
                currency=currency,
                change_currency=currency,
            )
        DiscountApproval.objects.create(
            company=company,
            branch=branch,
            cashier=cashier,
            approver=cashier,
            percent=Decimal("5"),
            amount=Decimal("50"),
            sale=sale,
            expires_at=timezone.now() + timedelta(hours=1),
            used_at=timezone.now(),
        )
        return sale

    def test_sales_list_query_count_constant_with_relations(
        self, login, manager, branch, company
    ):
        from customers.models import Customer as CustomerModel

        currency = branch.currency or company.base_currency
        customer = CustomerModel.objects.create(
            company=company, name="Client N+1", code="CLI-N1", currency=currency
        )
        promotion = Promotion.objects.create(
            company=company, name="Promo N+1", value=Decimal("5")
        )
        product = Product.objects.create(
            company=company, name="Produit N+1", sale_price=Decimal("333.33"), cost_price=Decimal("200"), currency=currency
        )
        variant = ensure_default_variant(product)
        client = login(manager, branch)

        self._make_sale(1, company, branch, customer, manager, currency, promotion, variant)
        count_one, _ = _queries_count(lambda: client.get("/api/v1/sales/"))

        for idx in range(2, 16):
            self._make_sale(idx, company, branch, customer, manager, currency, promotion, variant)
        count_fifteen, response = _queries_count(lambda: client.get("/api/v1/sales/"))
        rows = response.data.get("results", response.data)
        assert len(rows) == 15
        assert all(row["discount_approval"] is not None for row in rows)
        assert count_fifteen == count_one, f"N+1 détecté sur /sales/ : 1 vente={count_one} requêtes, 15 ventes={count_fifteen}"

    def test_products_list_query_count_constant_with_variants_links_and_stocks(
        self, login, manager, branch, company, category, currency
    ):
        attribute = ProductAttribute.objects.create(
            company=company, name="Format N+1", code="format-n1", values=["A", "B"]
        )

        def make_product(idx):
            item = Product.objects.create(
                company=company,
                category=category,
                name=f"Produit budget {idx:03d}",
                sale_price=Decimal("600"),
                cost_price=Decimal("420"),
                currency=currency,
            )
            default = ensure_default_variant(item)
            ProductVariant.objects.create(
                product=item,
                company=company,
                name="Grand",
                sku=f"NB-{idx:04d}-G",
                price=Decimal("900"),
                cost=Decimal("600"),
                currency=currency,
            )
            ProductAttributeLink.objects.create(
                product=item, attribute=attribute, values=["A", "B"], generate_variants=False
            )
            for var in (default, item.variants.filter(sku__endswith="-G").first()):
                Stock.objects.create(company=company, branch=branch, variant=var, quantity=Decimal("12"))
            return item

        client = login(manager, branch)
        make_product(1)
        count_one, _ = _queries_count(lambda: client.get("/api/v1/products/"))

        for idx in range(2, 13):
            make_product(idx)
        count_twelve, response = _queries_count(lambda: client.get("/api/v1/products/"))
        rows = response.data.get("results", response.data)
        assert len(rows) >= 12
        assert count_twelve == count_one, (
            f"N+1 détecté sur /products/ : 1 produit={count_one} requêtes, 12 produits={count_twelve}"
        )
