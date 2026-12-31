"""Activation et heartbeat : les règles d'abonnement sont vérifiées côté serveur."""

from datetime import timedelta

import pytest
from django.core import signing
from django.utils import timezone

from audit.models import AuditLog
from licensing.models import Activation, License
from licensing.services import LEGACY_TOKEN_SALTS, OFFLINE_GRACE_DAYS, TOKEN_SALT

pytestmark = pytest.mark.django_db


@pytest.fixture
def license_obj(company):
    return License.objects.create(
        company=company,
        label="Standard annuelle",
        max_devices=2,
        expires_at=timezone.now() + timedelta(days=365),
    )


def activate(api, key, fingerprint="POSTE-CAISSE-0001", device_name="Caisse 1"):
    return api.post(
        "/api/v1/licensing/activate/",
        {"key": key, "fingerprint": fingerprint, "device_name": device_name},
        format="json",
    )


def heartbeat(api, token):
    return api.post("/api/v1/licensing/heartbeat/", {"token": token}, format="json")


def test_activer_un_poste_lie_la_cle_et_renvoie_un_jeton(api, license_obj):
    response = activate(api, license_obj.key)
    assert response.status_code == 200, response.data
    assert response.data["license"]["company"] == "Groupe Soleil Commerce"
    assert response.data["license"]["seats_used"] == 1
    assert response.data["device"]["fingerprint"] == "POSTE-CAISSE-0001"
    assert response.data["token"]
    assert Activation.objects.filter(license=license_obj, fingerprint="POSTE-CAISSE-0001").exists()


def test_la_cle_est_normalisee_avant_recherche(api, license_obj):
    response = activate(api, f"  {license_obj.key.lower()}  ")
    assert response.status_code == 200, response.data


def test_reactiver_le_meme_poste_ne_consomme_pas_de_siege(api, license_obj):
    first = activate(api, license_obj.key)
    second = activate(api, license_obj.key)
    assert (first.status_code, second.status_code) == (200, 200)
    assert Activation.objects.filter(license=license_obj).count() == 1


def test_une_cle_inconnue_est_refusee(api):
    response = activate(api, "NPHA-FAUX-FAUX-FAUX")
    assert response.status_code == 403
    assert response.data["error"]["code"] == "license_refused"
    assert "inconnue" in response.data["error"]["message"]


def test_une_licence_expiree_est_refusee(api, license_obj):
    license_obj.expires_at = timezone.now() - timedelta(days=1)
    license_obj.save(update_fields=["expires_at", "updated_at"])
    response = activate(api, license_obj.key)
    assert response.status_code == 403
    assert "expiré" in response.data["error"]["message"]


def test_une_licence_revoquee_est_refusee(api, license_obj):
    license_obj.archive()
    response = activate(api, license_obj.key)
    assert response.status_code == 403
    assert "révoquée" in response.data["error"]["message"]


def test_une_licence_suspendue_est_refusee(api, license_obj):
    license_obj.status = License.Status.INACTIVE
    license_obj.save(update_fields=["status", "updated_at"])
    response = activate(api, license_obj.key)
    assert response.status_code == 403
    assert "suspendue" in response.data["error"]["message"]


def test_les_sieges_sont_limites_par_la_licence(api, license_obj):
    license_obj.max_devices = 1
    license_obj.save(update_fields=["max_devices", "updated_at"])
    assert activate(api, license_obj.key, fingerprint="POSTE-CAISSE-0001").status_code == 200
    response = activate(api, license_obj.key, fingerprint="POSTE-CAISSE-0002", device_name="Caisse 2")
    assert response.status_code == 403
    assert "postes" in response.data["error"]["message"]
    assert Activation.objects.count() == 1


def test_les_navigateurs_ont_un_plafond_par_licence(api, license_obj):
    license_obj.max_devices = 1
    license_obj.save(update_fields=["max_devices", "updated_at"])
    for index in range(3):
        response = activate(api, license_obj.key, fingerprint=f"web:navigateur-{index}", device_name=f"Navigateur {index}")
        assert response.status_code == 200, response.data
    refused = activate(api, license_obj.key, fingerprint="web:navigateur-3", device_name="Navigateur 3")
    assert refused.status_code == 403
    assert "navigateurs" in refused.data["error"]["message"].lower()
    assert Activation.objects.filter(fingerprint__startswith="web:").count() == 3


def test_desactiver_un_navigateur_libere_un_siege(api, license_obj):
    license_obj.max_devices = 1
    license_obj.save(update_fields=["max_devices", "updated_at"])
    for index in range(3):
        assert activate(api, license_obj.key, fingerprint=f"web:navigateur-{index}").status_code == 200
    Activation.objects.filter(fingerprint="web:navigateur-0").update(deactivated_at=timezone.now())
    again = activate(api, license_obj.key, fingerprint="web:navigateur-3", device_name="Navigateur 3")
    assert again.status_code == 200, again.data


def test_le_heartbeat_renouvelle_le_jeton(api, license_obj):
    activated = activate(api, license_obj.key)
    assert activated.data["license"]["key"] == license_obj.key
    token_payload = signing.loads(activated.data["token"], salt=TOKEN_SALT)
    assert set(token_payload) == {"activation", "offline_until"}
    assert license_obj.key not in activated.data["token"]
    assert "POSTE-CAISSE-0001" not in activated.data["token"]

    activation = Activation.objects.get()
    response = heartbeat(api, activated.data["token"])
    assert response.status_code == 200, response.data
    assert response.data["token"]
    assert response.data["offline_until"]
    # Le heartbeat renouvelle le jeton sans réexposer la clé complète ni l'empreinte dans le jeton.
    assert response.data["license"]["key"] != license_obj.key
    assert response.data["license"]["key"].endswith(license_obj.key[-4:])
    assert license_obj.key not in str(response.data)
    assert set(signing.loads(response.data["token"], salt=TOKEN_SALT)) == {"activation", "offline_until"}
    activation.refresh_from_db()
    assert activation.last_seen_at is not None


def test_un_jeton_historique_reste_accepte(api, license_obj):
    activation = Activation.objects.create(license=license_obj, fingerprint="POSTE-CAISSE-0001")
    token = signing.dumps(
        {
            "activation": activation.pk,
            "license": license_obj.key,
            "fingerprint": activation.fingerprint,
            "offline_until": (timezone.now() + timedelta(days=1)).isoformat(),
        },
        salt=LEGACY_TOKEN_SALTS[0],
        compress=True,
    )
    response = heartbeat(api, token)
    assert response.status_code == 200, response.data


def test_un_jeton_falsifie_est_refuse(api):
    response = heartbeat(api, "pas-un-jeton-signé")
    assert response.status_code == 403
    assert "invalide" in response.data["error"]["message"]


def test_un_jeton_trop_vieux_est_refuse(api, license_obj, monkeypatch):
    import django.core.signing as dj_signing

    real_time = dj_signing.time.time

    class _VieuxTemps:
        @staticmethod
        def time():
            return real_time() - (OFFLINE_GRACE_DAYS + 1) * 86400

    monkeypatch.setattr(dj_signing, "time", _VieuxTemps)
    token = signing.dumps(
        {"activation": 1, "license": license_obj.key, "fingerprint": "X", "offline_until": "hier"},
        salt=TOKEN_SALT,
        compress=True,
    )
    monkeypatch.undo()
    response = heartbeat(api, token)
    assert response.status_code == 403
    assert "expiré" in response.data["error"]["message"]


def test_la_revocation_cote_serveur_bloque_le_heartbeat(api, license_obj):
    token = activate(api, license_obj.key).data["token"]
    license_obj.archive()
    response = heartbeat(api, token)
    assert response.status_code == 403
    assert "révoquée" in response.data["error"]["message"]


def test_un_poste_desactive_peut_etre_reactive_sans_nouveau_siege(api, license_obj):
    token = activate(api, license_obj.key).data["token"]
    Activation.objects.update(deactivated_at=timezone.now())
    refused = heartbeat(api, token)
    assert refused.status_code == 403
    assert "désactivé" in refused.data["error"]["message"]

    again = activate(api, license_obj.key)
    assert again.status_code == 200
    assert Activation.objects.count() == 1
    assert Activation.objects.get().deactivated_at is None


def test_les_mouvements_de_licence_sont_journalises(api, license_obj, django_capture_on_commit_callbacks):
    with django_capture_on_commit_callbacks(execute=True):
        activate(api, license_obj.key)
        activate(api, "NPHA-FAUX-FAUX-FAUX", fingerprint="POSTE-CAISSE-0009")

    entry = AuditLog.objects.filter(action="license").first()
    assert entry is not None
    assert entry.company_id == license_obj.company_id
    refused = AuditLog.objects.filter(action="license_refused").first()
    assert refused is not None
    assert "inconnue" in refused.reason


# --- Reprise d'un poste déjà activé (mise à jour, cache vidé) ---------------------------------


def resume(api, fingerprint="POSTE-CAISSE-0001"):
    return api.post("/api/v1/licensing/resume/", {"fingerprint": fingerprint}, format="json")


def test_la_reprise_rend_un_jeton_sans_redemander_la_cle(api, license_obj):
    activate(api, license_obj.key)
    response = resume(api)
    assert response.status_code == 200, response.data
    # L'empreinte seule ne doit pas rendre la clé complète, réutilisable sur un autre poste.
    assert response.data["license"]["key"] != license_obj.key
    assert response.data["license"]["key"].endswith(license_obj.key[-4:])
    assert license_obj.key not in str(response.data)
    assert response.data["device"]["fingerprint"] == "POSTE-CAISSE-0001"
    assert response.data["token"]
    assert heartbeat(api, response.data["token"]).status_code == 200


def test_la_reprise_refuse_un_poste_jamais_active(api, license_obj):
    response = resume(api, fingerprint="POSTE-INCONNU-0002")
    assert response.status_code == 403
    assert "Aucune activation" in response.data["error"]["message"]


def test_la_reprise_refuse_une_licence_revoquee(api, license_obj):
    activate(api, license_obj.key)
    license_obj.archive()
    response = resume(api)
    assert response.status_code == 403
    assert "révoquée" in response.data["error"]["message"]


def test_la_reprise_refuse_un_poste_desactive(api, license_obj):
    activate(api, license_obj.key)
    Activation.objects.update(deactivated_at=timezone.now())
    response = resume(api)
    assert response.status_code == 403
    assert "Aucune activation" in response.data["error"]["message"]


def test_la_reprise_est_refusee_depuis_un_autre_appareil_du_reseau(api, license_obj, django_capture_on_commit_callbacks):
    activate(api, license_obj.key)
    with django_capture_on_commit_callbacks(execute=True):
        response = api.post(
            "/api/v1/licensing/resume/",
            {"fingerprint": "POSTE-CAISSE-0001"},
            format="json",
            REMOTE_ADDR="192.168.42.50",
        )
    assert response.status_code == 403
    assert "poste lui-même" in response.data["error"]["message"]
    assert AuditLog.objects.filter(action="license_refused", reason__contains="hors poste local").exists()


# --- Console super-admin / générateur de clés -----------------------------------------------


def test_admin_cree_une_licence_et_recoit_la_cle(login, super_admin, company):
    client = login(super_admin)
    response = client.post(
        "/api/v1/licensing/admin/licenses/",
        {"company": company.id, "months": 12, "max_devices": 3, "label": "Standard annuelle"},
        format="json",
    )
    assert response.status_code == 201, response.data
    assert response.data["key"].startswith("NPHA-")
    assert response.data["company_name"] == company.name
    assert response.data["max_devices"] == 3
    assert response.data["seats_used"] == 0
    assert License.objects.filter(key=response.data["key"], company=company).exists()


def test_admin_liste_les_licences(login, super_admin, license_obj):
    client = login(super_admin)
    response = client.get("/api/v1/licensing/admin/licenses/")
    assert response.status_code == 200
    keys = [item["key"] for item in response.data["results"]]
    assert license_obj.key in keys


def test_admin_liste_les_societes_pour_rattachement(login, super_admin, company):
    client = login(super_admin)
    response = client.get("/api/v1/licensing/admin/companies/")
    assert response.status_code == 200
    names = [item["name"] for item in response.data["results"]]
    assert company.name in names


def test_manager_ne_peut_pas_creer_de_licence(login, manager, company):
    client = login(manager)
    response = client.post(
        "/api/v1/licensing/admin/licenses/",
        {"company": company.id, "months": 12, "max_devices": 1},
        format="json",
    )
    assert response.status_code == 403


def test_caisssier_ne_peut_pas_lire_les_licences(login, cashier):
    client = login(cashier)
    response = client.get("/api/v1/licensing/admin/licenses/")
    assert response.status_code == 403


def test_admin_recoit_404_si_societe_inconnue(login, super_admin):
    client = login(super_admin)
    response = client.post(
        "/api/v1/licensing/admin/licenses/",
        {"company": 9999, "months": 12, "max_devices": 1},
        format="json",
    )
    assert response.status_code == 404


def test_sans_jeton_la_console_est_refusee(api):
    response = api.get("/api/v1/licensing/admin/licenses/")
    assert response.status_code == 401
