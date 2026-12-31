"""Branches : unicité des codes, branche principale et héritage du type d'activité."""

import pytest
from django.db import IntegrityError, transaction

from branches.models import Branch

pytestmark = pytest.mark.django_db


def test_deux_succursales_ne_peuvent_pas_partager_un_code(company, branch, currency):
    with pytest.raises(IntegrityError), transaction.atomic():
        Branch.objects.create(company=company, name="Seconde", code=branch.code.lower(), currency=currency)


def test_une_seule_branche_principale_par_entreprise(company, branch, currency):
    with pytest.raises(IntegrityError), transaction.atomic():
        Branch.objects.create(company=company, name="Autre principale", code="PRN02", currency=currency, is_main=True)


def test_le_type_d_activite_herite_de_l_entreprise(branch, branch2):
    assert branch.effective_business_type == "supermarket"
    branch2.business_type = ""
    assert branch2.effective_business_type == "supermarket"
    branch2.business_type = "pharmacy"
    assert branch2.effective_business_type == "pharmacy"


def test_l_heritage_de_devise(branch, company):
    branch.currency = None
    assert branch.effective_currency.id == company.base_currency_id


def test_modules_effectifs_reviennent_a_l_entreprise_si_la_branche_n_en_a_pas(company, branch, currency):
    empty = Branch.objects.create(company=company, name="Sans module", code="SMD01", currency=currency)
    assert empty.effective_modules() == company.enabled_modules


def test_l_arc_de_branche_desactive_sans_suppression(branch):
    branch.archive()
    branch.refresh_from_db()
    assert branch.is_active is False
    assert Branch.objects.filter(pk=branch.pk).exists()
