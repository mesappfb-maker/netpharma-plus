"""Licences signées Ed25519 (1.1.4) : code machine, signature, setup sans auto-licence."""

from datetime import datetime, timedelta, timezone

import pytest
from django.core import signing
from django.utils import timezone as dj_timezone

from licensing import machine
from licensing.models import Activation, License
from licensing.signing import (
    build_license_payload,
    generate_keypair,
    license_expires_at,
    parse_license_key,
    private_key_from_pem,
    sign_license,
)
from licensing.services import TOKEN_SALT

pytestmark = pytest.mark.django_db

PRIVATE_PEM, TEST_PUBLIC_B64 = generate_keypair()
PRIVATE_KEY = private_key_from_pem(PRIVATE_PEM)
RAW_MACHINE = "machine-de-test-0001"
MACHINE_CODE = machine.machine_code_from_raw(RAW_MACHINE)
OTHER_MACHINE = machine.machine_code_from_raw("autre-machine-0002")


@pytest.fixture(autouse=True)
def signed_mode(settings, monkeypatch):
    settings.LICENSE_SIGNED_ONLY = True
    settings.LICENSE_PUBLIC_KEY = TEST_PUBLIC_B64
    monkeypatch.setattr(machine, "raw_machine_id", lambda: RAW_MACHINE)


@pytest.fixture
def license_obj(company):
    return License.objects.create(
        company=company,
        label="Standard annuelle",
        max_devices=2,
        expires_at=dj_timezone.now() + timedelta(days=365),
    )


def make_key(
    *,
    client="Groupe Soleil Commerce",
    license_type="lifetime",
    license_id="LIC-TEST-0001",
    seats=2,
    machine_code=MACHINE_CODE,
    issued_at=None,
    expires_at=None,
):
    issued = issued_at or datetime.now(timezone.utc).replace(microsecond=0)
    payload = build_license_payload(
        license_id=license_id,
        client=client,
        machine=machine_code,
        license_type=license_type,
        seats=seats,
        issued_at=issued,
        expires_at=expires_at,
    )
    return sign_license(payload, PRIVATE_KEY), payload


def activate(api, key, fingerprint="POSTE-CAISSE-0001", device_name="Caisse 1"):
    return api.post(
        "/api/v1/licensing/activate/",
        {"key": key, "fingerprint": fingerprint, "device_name": device_name},
        format="json",
    )


def heartbeat(api, token):
    return api.post("/api/v1/licensing/heartbeat/", {"token": token}, format="json")


def test_activation_cle_signee_cree_la_licence_et_le_poste(api, company):
    key, payload = make_key(license_id="LIC-LIFETIME-0001", client="Groupe Soleil Commerce")
    response = activate(api, key)

    assert response.status_code == 200, response.data
    assert response.data["license"]["key"] == key
    assert response.data["license"]["plan_type"] == "lifetime"
    assert response.data["license"]["company"] == company.name
    assert response.data["license"]["max_devices"] == 2
    assert response.data["token"]
    saved = License.objects.get(license_uid="LIC-LIFETIME-0001")
    assert saved.signed_key == key
    assert saved.plan_type == "lifetime"
    assert saved.machine_code == MACHINE_CODE
    assert saved.expires_at.year == 9999
    assert Activation.objects.filter(license=saved, fingerprint="POSTE-CAISSE-0001").exists()

    renewed = heartbeat(api, response.data["token"])
    assert renewed.status_code == 200, renewed.data
    assert renewed.data["license"]["key"] != key
    assert renewed.data["license"]["key"].endswith(key[-4:])
    assert renewed.data["token"]


def test_activation_refuse_une_cle_liee_a_une_autre_machine(api, company):
    key, _payload = make_key(machine_code=OTHER_MACHINE)
    response = activate(api, key)

    assert response.status_code == 403, response.data
    assert "autre machine" in response.data["error"]["message"]
    assert License.objects.count() == 0
    assert Activation.objects.count() == 0


def test_activation_refuse_une_signature_falsifiee(api, company):
    key, _payload = make_key()
    tampered = key[:-1] + ("A" if key[-1] != "A" else "B")
    response = activate(api, tampered)
    assert response.status_code == 403, response.data
    assert License.objects.count() == 0

    # Modifier le payload sans resigner est aussi refusé.
    head, body, sig = key.split(".")
    altered = f"{head}.{body[:-2]}AA.{sig}"
    assert activate(api, altered).status_code == 403


def test_activation_refuse_une_cle_historique_en_mode_signe(api, company, license_obj):
    response = activate(api, license_obj.key)
    assert response.status_code == 403, response.data
    saved = License.objects.get(pk=license_obj.pk)
    assert not saved.signed_key
    assert Activation.objects.count() == 0


def test_activation_refuse_un_abonnement_expire_mais_accepte_le_a_vie(api, company):
    now = datetime.now(timezone.utc).replace(microsecond=0)
    expired, _ = make_key(
        license_id="LIC-EXPIRED",
        license_type="subscription",
        issued_at=now - timedelta(days=40),
        expires_at=now - timedelta(days=1),
    )
    refused = activate(api, expired)
    assert refused.status_code == 403, refused.data
    assert "expiré" in refused.data["error"]["message"]
    assert License.objects.count() == 0

    valid, _ = make_key(license_id="LIC-VALID", license_type="subscription", expires_at=now + timedelta(days=30))
    accepted = activate(api, valid)
    assert accepted.status_code == 200, accepted.data
    assert License.objects.get(license_uid="LIC-VALID").plan_type == "subscription"


def test_jeton_historique_refuse_quand_la_licence_est_historique(api, company, license_obj):
    activation = Activation.objects.create(license=license_obj, fingerprint="POSTE-CAISSE-0001")
    token = signing.dumps(
        {"activation": activation.pk, "offline_until": (dj_timezone.now() + timedelta(days=1)).isoformat()},
        salt=TOKEN_SALT,
        compress=True,
    )
    response = heartbeat(api, token)
    assert response.status_code == 403, response.data
    assert "historique" in response.data["error"]["message"]


def test_une_cle_ne_peut_pas_etre_lue_avec_une_autre_cle_publique():
    key, _payload = make_key()
    _other_private, other_public = generate_keypair()
    assert parse_license_key(key, public_key_b64=TEST_PUBLIC_B64)["machine"] == MACHINE_CODE
    with pytest.raises(ValueError):
        parse_license_key(key, public_key_b64=other_public)


def test_emission_puis_lecture_d_une_cle_a_vie():
    key, payload = make_key(license_id="LIC-ROUNDTRIP", seats=3)
    parsed = parse_license_key(key, public_key_b64=TEST_PUBLIC_B64)
    assert parsed == payload
    assert parsed["type"] == "lifetime"
    assert license_expires_at(parsed) is None
    assert parsed["seats"] == 3


def test_setup_avec_cle_signee_cree_une_licence_a_vie_sans_perte(api, settings):
    settings.EDITION = "local"
    key, _payload = make_key(client="Pharmacie Signée", license_id="LIC-SETUP-0001", seats=3)
    response = api.post(
        "/api/v1/setup/",
        {
            "company": "Pharmacie Signée",
            "business_type": "pharmacy",
            "email": "gerant@signee.test",
            "password": "Pass#2026-test",
            "pin": "432198",
            "license_key": key,
        },
        format="json",
    )
    assert response.status_code == 201, response.content
    assert response.data["license_type"] == "lifetime"
    assert response.data["license_expires_at"] == ""
    assert response.data["machine_code"] == MACHINE_CODE
    assert response.data["devices"] == 3

    from companies.models import Company

    company = Company.objects.get(name="Pharmacie Signée")
    license_obj = License.objects.get(company=company)
    assert license_obj.signed_key == key
    assert license_obj.license_uid == "LIC-SETUP-0001"
    assert license_obj.plan_type == "lifetime"
    assert license_obj.max_devices == 3
    assert license_obj.expires_at.year == 9999


def test_setup_refuse_sans_cle_ou_avec_une_cle_d_une_autre_machine(api, settings):
    settings.EDITION = "local"
    from accounts.models import User
    from companies.models import Company

    payload = {
        "company": "Pharmacie Pirate",
        "business_type": "pharmacy",
        "email": "pirate@pharmacie.test",
        "password": "Pass#2026-test",
        "pin": "432198",
    }
    missing = api.post("/api/v1/setup/", payload, format="json")
    assert missing.status_code == 400, missing.data
    assert "license_key" in missing.data

    other_key, _ = make_key(machine_code=OTHER_MACHINE)
    wrong = api.post("/api/v1/setup/", {**payload, "license_key": other_key}, format="json")
    assert wrong.status_code == 400, wrong.data
    assert "autre machine" in str(wrong.data["license_key"])

    expired_now = datetime.now(timezone.utc).replace(microsecond=0)
    expired_key, _ = make_key(
        license_id="LIC-OLD",
        license_type="trial",
        issued_at=expired_now - timedelta(days=20),
        expires_at=expired_now - timedelta(days=1),
    )
    expired = api.post("/api/v1/setup/", {**payload, "license_key": expired_key}, format="json")
    assert expired.status_code == 400, expired.data
    assert "expiré" in str(expired.data["license_key"])

    assert not User.objects.filter(email="pirate@pharmacie.test").exists()
    assert not Company.objects.filter(name="Pharmacie Pirate").exists()


def test_l_admin_local_ne_peut_plus_emettre_de_licence_en_mode_signe(login, super_admin, company):
    client = login(super_admin)
    response = client.post(
        "/api/v1/licensing/admin/licenses/",
        {"company": company.id, "months": 12, "max_devices": 3},
        format="json",
    )
    assert response.status_code == 403, response.data
    assert response.data["error"]["code"] == "license_issuer_only"
    assert License.objects.count() == 0
