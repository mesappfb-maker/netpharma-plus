"""Partage des fixtures de test : entreprise, branches, rôles, utilisateurs et client API."""

import pytest
from decimal import Decimal

from rest_framework.test import APIClient

from accounts.models import DEFAULT_ROLE_PERMISSIONS, Role, User, UserRole
from branches.models import Branch
from companies.models import Company
from core.models import Currency, TaxTemplate
from inventory.models import Stock
from products.models import Category, Product
from products.services import ensure_default_variant

PASSWORD = "Pass#2026-test"


@pytest.fixture
def currency(db):
    return Currency.objects.create(code="XOF", name="Franc CFA", symbol="FCFA", decimal_places=0)


@pytest.fixture
def company(db, currency):
    return Company.objects.create(
        name="Groupe Soleil Commerce",
        email="contact@soleil.ci",
        base_currency=currency,
        business_type="supermarket",
        timezone="Africa/Abidjan",
        enabled_modules=["catalogue", "stock", "pos"],
    )


@pytest.fixture
def other_company(db, currency):
    return Company.objects.create(
        name="Boutique Lagune",
        email="contact@lagune.ci",
        base_currency=currency,
        business_type="fashion",
        enabled_modules=["catalogue", "pos"],
    )


@pytest.fixture
def vat(db, company):
    return TaxTemplate.objects.create(
        company=company, name="TVA standard", code="TVA18", kind="standard", rate=Decimal(18), is_default=True
    )


@pytest.fixture
def branch(db, company, currency):
    return Branch.objects.create(
        company=company,
        name="Marché Central",
        code="BLV01",
        city="Abidjan",
        is_main=True,
        timezone="Africa/Abidjan",
        currency=currency,
        business_type="supermarket",
        enabled_modules=["catalogue", "stock", "pos"],
    )


@pytest.fixture
def branch2(db, company, currency):
    return Branch.objects.create(
        company=company, name="Cocody Mode", code="COC02", city="Abidjan", currency=currency, business_type="fashion"
    )


@pytest.fixture
def other_branch(db, other_company, currency):
    return Branch.objects.create(
        company=other_company, name="Lagune Tabou", code="LAG01", city="Tabou", currency=currency
    )


def _role(company, slug):
    role, _ = Role.objects.get_or_create(
        company=None if slug == "super_admin" else company,
        slug=slug,
        defaults={"name": slug.replace("_", " ").title(), "permissions": sorted(DEFAULT_ROLE_PERMISSIONS[slug]), "is_system": True},
    )
    return role


def _make_user(email, company, branches, slug, **extra):
    user = User.objects.create_user(
        email=email,
        password=PASSWORD,
        full_name=extra.pop("full_name", email.split("@")[0].title()),
        is_super_admin=(slug == "super_admin"),
        is_staff=(slug == "super_admin"),
        is_superuser=(slug == "super_admin"),
        default_branch=branches[0],
        **extra,
    )
    user.branches.set(branches)
    UserRole.objects.create(user=user, role=_role(company, slug))
    user.refresh_from_db()
    return user


@pytest.fixture
def super_admin(company, branch, branch2):
    return _make_user("awa@soleil.ci", company, [branch, branch2], "super_admin", full_name="Awa Traoré")


@pytest.fixture
def manager(company, branch, branch2):
    return _make_user("marc@soleil.ci", company, [branch, branch2], "manager", full_name="Marc Kouassi")


@pytest.fixture
def cashier(company, branch):
    user = _make_user("koffi@soleil.ci", company, [branch], "cashier", full_name="Koffi N’Guessan")
    user.set_pin("135724")
    user.save()
    return user


@pytest.fixture
def outsider(other_company, other_branch):
    return _make_user("digane@lagune.ci", other_company, [other_branch], "manager")


@pytest.fixture
def category(db, company):
    return Category.objects.create(company=company, name="Boissons", code="BOI")


@pytest.fixture
def product(db, company, category, vat, currency):
    item = Product.objects.create(
        company=company,
        category=category,
        name="Eau minérale 1,5 L",
        type="simple",
        base_unit="unit",
        tax=vat,
        sale_price=Decimal(600),
        cost_price=Decimal(420),
        min_stock=Decimal(40),
        currency=currency,
    )
    ensure_default_variant(item)
    item.refresh_from_db()
    return item


@pytest.fixture
def variant(product):
    return product.variants.first()


@pytest.fixture
def stocked(branch, variant, manager):
    from inventory.services import initial_stock

    initial_stock(branch, variant, Decimal(100), created_by=manager)
    return Stock.objects.get(branch=branch, variant=variant)


@pytest.fixture
def api():
    return APIClient()


@pytest.fixture
def login(db):
    """Authentification réelle par JWT : le client est limité au périmètre de l'utilisateur."""

    def _login(user, target_branch=None, **extra_headers):
        client = APIClient()
        response = client.post(
            "/api/v1/auth/login/", {"identifier": user.login_identifier, "password": PASSWORD}, format="json"
        )
        assert response.status_code == 200, response.content
        # credentials() remplace l'ensemble des en-tetes : tout doit etre pose en une seule fois.
        credentials = {"HTTP_AUTHORIZATION": f"Bearer {response.data['access']}", **extra_headers}
        if target_branch is not None:
            credentials["HTTP_X_BRANCH_ID"] = str(target_branch.id)
        client.credentials(**credentials)
        return client

    return _login
