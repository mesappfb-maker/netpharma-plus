"""Verrou serveur : sans jeton de licence valide, l'API ne sert aucune donnée."""

from datetime import timedelta

import pytest
from django.utils import timezone
from rest_framework.test import APIClient

from conftest import PASSWORD
from licensing import services
from licensing.models import Activation, License
from licensing.services import LicenseRefused

pytestmark = pytest.mark.django_db


@pytest.fixture(autouse=True)
def _verrou(settings):
    settings.LICENSE_GATE_ENABLED = True


@pytest.fixture
def license_obj(company):
    return License.objects.create(
        company=company,
        label="Standard annuelle",
        max_devices=1,
        expires_at=timezone.now() + timedelta(days=365),
    )


@pytest.fixture
def activation(license_obj):
    return services.activate(key=license_obj.key, fingerprint="POSTE-CAISSE-0001", device_name="Caisse 1")


@pytest.fixture
def token(activation):
    return services.activation_payload(activation)["token"]


def _refusal(response):
    assert response.status_code == 403
    body = response.json()["error"]
    assert body["code"] == "license_required"
    return body["message"]


def _open_session(user, token):
    """Client authentifié par JWT comme le poste : le login lui-même passe par le verrou."""
    client = APIClient()
    client.credentials(HTTP_X_LICENSE_TOKEN=token)
    response = client.post(
        "/api/v1/auth/login/", {"identifier": user.login_identifier, "password": PASSWORD}, format="json"
    )
    assert response.status_code == 200, response.content
    client.credentials(HTTP_AUTHORIZATION=f"Bearer {response.data['access']}", HTTP_X_LICENSE_TOKEN=token)
    return client


def test_sans_jeton_l_api_refuse_toute_donnee(api):
    message = _refusal(api.get("/api/v1/products/"))
    assert message == "Cette installation n'est pas activée : saisissez la clé de licence."


def test_un_jeton_invalide_est_refuse(api):
    api.credentials(HTTP_X_LICENSE_TOKEN="faux-jeton")
    assert "invalide" in _refusal(api.get("/api/v1/products/"))


def test_avec_un_jeton_valide_le_poste_travaille_normalement(manager, token):
    client = _open_session(manager, token)
    assert client.get("/api/v1/products/").status_code == 200


def test_la_revocation_coupe_l_acces_sans_attendre_l_expiration(manager, license_obj, token):
    client = _open_session(manager, token)
    license_obj.archive()
    assert "révoquée" in _refusal(client.get("/api/v1/products/"))


def test_la_suspension_et_l_expiration_coupent_l_acces(manager, license_obj, token):
    client = _open_session(manager, token)
    license_obj.status = license_obj.Status.INACTIVE
    license_obj.save(update_fields=["status", "updated_at"])
    assert "suspendue" in _refusal(client.get("/api/v1/products/"))
    license_obj.status = license_obj.Status.ACTIVE
    license_obj.expires_at = timezone.now() - timedelta(days=1)
    license_obj.save(update_fields=["status", "expires_at", "updated_at"])
    assert "expiré" in _refusal(client.get("/api/v1/products/"))


def test_un_poste_desactive_perd_l_acces(manager, activation, token):
    client = _open_session(manager, token)
    Activation.objects.filter(pk=activation.pk).update(deactivated_at=timezone.now())
    assert "désactivé" in _refusal(client.get("/api/v1/products/"))


def test_le_heartbeat_renouvelle_toujours_le_jeton(api, token):
    response = api.post("/api/v1/licensing/heartbeat/", {"token": token}, format="json")
    assert response.status_code == 200, response.data
    assert response.data["token"]


def test_la_sante_et_l_activation_restent_joignables_sans_jeton(api):
    assert api.get("/api/v1/health/").status_code == 200
    refused = api.post(
        "/api/v1/licensing/activate/",
        {"key": "NPHA-AAAA-BBBB-CCCC", "fingerprint": "POSTE-CAISSE-0002"},
        format="json",
    )
    assert refused.status_code == 403
    assert refused.json()["error"]["code"] == "license_refused"


def test_le_preflight_cors_accepte_l_en_tete_de_licence(api):
    response = api.options(
        "/api/v1/products/",
        HTTP_ORIGIN="http://tauri.localhost",
        HTTP_ACCESS_CONTROL_REQUEST_METHOD="GET",
        HTTP_ACCESS_CONTROL_REQUEST_HEADERS="x-license-token",
    )
    assert response.status_code == 200
    assert "x-license-token" in response["Access-Control-Allow-Headers"].lower()


def test_la_verification_publique_d_un_ticket_reste_joignable_sans_jeton(api):
    """Le téléphone qui scanne le QR n'a pas la licence du poste : la page doit répondre."""
    response = api.get("/api/v1/sales/verify/00000000000000000000000000000000/")
    assert response.status_code == 404


def test_le_verrou_se_desactive_par_reglage(settings, login, manager):
    settings.LICENSE_GATE_ENABLED = False
    client = login(manager)
    assert client.get("/api/v1/products/").status_code == 200


def test_un_navigateur_s_active_sans_consommer_de_siege(license_obj):
    services.activate(key=license_obj.key, fingerprint="POSTE-CAISSE-0001")
    web = services.activate(
        key=license_obj.key, fingerprint="web:11111111-2222-3333-4444-555555555555", device_name="Navigateur"
    )
    assert web.license_id == license_obj.pk
    license_obj.refresh_from_db()
    assert license_obj.seats_used == 1
    with pytest.raises(LicenseRefused):
        services.activate(key=license_obj.key, fingerprint="POSTE-CAISSE-0002")


def test_la_reprise_ne_vaut_pas_pour_un_navigateur(license_obj):
    services.activate(key=license_obj.key, fingerprint="web:11111111-2222-3333-4444-555555555555")
    with pytest.raises(LicenseRefused):
        services.resume(fingerprint="web:11111111-2222-3333-4444-555555555555")


def test_les_medias_exigent_le_jeton_de_licence(api, token, settings):
    """Une image n'étant pas appelée par fetch, elle ne porte pas d'en-tête : jeton en `?t=`."""
    # La route /media/ est liée à settings.MEDIA_ROOT au chargement des URLs : on écrit dans le
    # dossier de test configuré par le profil (déjà isolé du dossier media de production).
    from pathlib import Path

    media_root = Path(settings.MEDIA_ROOT)
    logo = media_root / "logo-test-licence.png"
    logo.write_bytes(b"\x89PNG\r\n\x1a\nimage-test")
    try:
        assert api.get("/media/logo-test-licence.png").status_code == 403
        assert api.get("/media/logo-test-licence.png?t=jeton-invalide").status_code == 403
        assert api.get("/media/logo-test-licence.png?t=").status_code == 403

        ok = api.get(f"/media/logo-test-licence.png?t={token}")
        assert ok.status_code == 200, ok.content
        payload = b"".join(ok.streaming_content) if getattr(ok, "streaming", False) else ok.content
        assert payload.endswith(b"image-test")

        # Le même jeton reste refusé sur l'API s'il n'est pas dans l'en-tête prévu.
        assert api.get(f"/api/v1/products/?t={token}").status_code == 403
        # Une licence révoquée coupe aussi les médias.
        from licensing.models import Activation

        Activation.objects.update(deactivated_at=timezone.now())
        assert api.get(f"/media/logo-test-licence.png?t={token}").status_code == 403
    finally:
        logo.unlink(missing_ok=True)
