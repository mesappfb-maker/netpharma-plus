"""Mise à jour silencieuse depuis le Pilotage : manifeste, téléchargement vérifié, redémarrage."""

import base64
import hashlib
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

from audit.models import AuditLog
from conftest import PASSWORD
from core import update_signing, updates

pytestmark = pytest.mark.django_db

# Paire de clés de TEST uniquement (jamais la clé de production de l'éditeur).
_TEST_PRIVATE_KEY_PEM = """-----BEGIN RSA PRIVATE KEY-----
MIIEowIBAAKCAQEAtvF7Ts3w6+77EE7UgjF0xWOq/OYOzLSQ5c6dVOmTBloO8J9+
dnh8ooCL/2tpTglcvfnNIaMwzupbrerSx6u7Mz8R32RCovXCpi3PyJBMBWWx7wP8
J1i6hv3hC4ZV1tQsiPgzxWyBNP5pH0mpPMkDsBdmVszqSt+AJ+yUXO74uef5P69x
4vA/LMUBKO5zaN8rLVhfG1SbY+ECMbqCZaYyFdotGb2Z83UjVAY3pgymhYlRWDZf
pKwFcrxuIzLaILNJuF0xDdd/hCDG+FzMx1HXGy0RvRYR8TnBlgCAkJl3tpreCWfo
SLkCs2yS1CW/Zx34EUgLemIp+FpTAyEClIYRyQIDAQABAoIBABYyO1tG2l3N25FR
dzAqrvfKDXNsuEv29oOja2xjgI6rO5fPSik2miyfOx0s25R3x1RXbB+SLLhWL/Rs
gtFuESL5GoKHqBwchFbkRQsZEtguzAVrbtsZRVxejkD3NhAAIz0lHCbucMjMu1Vr
+wggfX2OgUCz0RNvhZ2SczfJWM05Vvx2S143IXOQqFUrVQFSGFfB8miXivUsqMQ+
jP3Wg/E2IWYd18FflRMdRNsoiSxjU2jtw11FwriewcabJD5yLqLfM/Mw8yYWL34J
/2tKvSFj3jvNuiuLeapwA2uByF4NiGR7MWc75VKcZzlZc4ldD88OzAzPjbgDQfbL
Go0X2P8CgYEA2tquQs7qk6N6zlLjHWT2Dk1/+nRn0i4uMk5TPz11tpT++JAJ1UCQ
M5HB05Qrh627UcTjtSTeYaSoeRGK+ZPySCJiEbzsSQAyQ8bOtEv7fGUqtM8SOdUv
xzXTttXJgYNatcAz/rhGAUpZfou6tfvwJIc7b3E6pu1ianKq7qH0x8MCgYEA1f50
NOe82vQYBpLEY2dPXAOOd7n4T2yrAbKFV1Sy8cPaI6TBJkqiqhkmoJ1/TQNpv8Gl
bi4vOUJFZXd95kL7JeZ5XYlkcvXsj+dH9bOgIdFkKwFuErItMVoNVoClLalk4LMS
6oARgCWFkhPSVrWL9aFOjtDwLvqlbNYpYL4oM4MCgYEAw1uzdFWKFdI3fFeG/qUx
82CA3gvs5TRt7l/2dZwiKKJl23GQJXklf7Mbpwc7uDh/3qT3cqp/i//Ul4XuXY0Q
GA4BJr5S2XNAaznbKBwvWEJiVdYF+fPwW04UN8AsyNx9K4Jvp2/Mpbg9nPWT7IEB
Q0on5vnXFk0OreC/7pZJj8sCgYA/R8OtcWnThaMlLnmMu5woJZUXqpLXSdc35Uax
EIbqH3R+XdYQMLnxewaFMI3YhE3dOrJk5ptoX0SOQMumL+B80K7LDjn6FOcjls0c
x0VvOrBYV0/pj271zR9smRY/bnw6Rjotxjlmn7HkBKCKq5z7wfutF/QusEgC60HJ
LfJNaQKBgEp2HjMbcS+JGH1GmlRq+JvYf49zRrksZ7VTHPjBUrHOfTTypyNIbITq
mfvwe/zXJb8GtJen4zzRBLcx7ZN30KI23CaumSDrO/T/ObeYfllwGMqAGVEE38fd
d6PMpptFGT3WESpky2v8t5Fd4Th+VT9VT3rNRPyunM+yFO1W9WVg
-----END RSA PRIVATE KEY-----"""
_TEST_PUBLIC_KEY_PEM = """-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAtvF7Ts3w6+77EE7UgjF0
xWOq/OYOzLSQ5c6dVOmTBloO8J9+dnh8ooCL/2tpTglcvfnNIaMwzupbrerSx6u7
Mz8R32RCovXCpi3PyJBMBWWx7wP8J1i6hv3hC4ZV1tQsiPgzxWyBNP5pH0mpPMkD
sBdmVszqSt+AJ+yUXO74uef5P69x4vA/LMUBKO5zaN8rLVhfG1SbY+ECMbqCZaYy
FdotGb2Z83UjVAY3pgymhYlRWDZfpKwFcrxuIzLaILNJuF0xDdd/hCDG+FzMx1HX
Gy0RvRYR8TnBlgCAkJl3tpreCWfoSLkCs2yS1CW/Zx34EUgLemIp+FpTAyEClIYR
yQIDAQAB
-----END PUBLIC KEY-----"""


def _test_rsa():
    body = _TEST_PRIVATE_KEY_PEM.split("-----BEGIN RSA PRIVATE KEY-----", 1)[1].split("-----END RSA PRIVATE KEY-----", 1)[0]
    der = base64.b64decode("".join(line.strip() for line in body.splitlines() if line.strip()))
    tag, rsa, _ = update_signing._read_tlv(der, 0)
    assert tag == 0x30
    _tag, _version, offset = update_signing._read_tlv(rsa, 0)
    _tag, raw_n, offset = update_signing._read_tlv(rsa, offset)
    _tag, raw_e, offset = update_signing._read_tlv(rsa, offset)
    _tag, raw_d, _ = update_signing._read_tlv(rsa, offset)
    return int.from_bytes(raw_n, "big"), int.from_bytes(raw_e, "big"), int.from_bytes(raw_d, "big")


def _sign(version: str, sha256: str, size: int) -> str:
    n, _e, d = _test_rsa()
    key_length = (n.bit_length() + 7) // 8
    payload = update_signing._encoded_digest(
        hashlib.sha256(update_signing.canonical_payload(version, sha256, size)).digest(), key_length
    )
    signature = pow(int.from_bytes(payload, "big"), d, n).to_bytes(key_length, "big")
    return base64.b64encode(signature).decode("ascii")


def _signed_manifest(version: str, payload: bytes, **overrides) -> dict:
    sha256 = overrides.pop("sha256", hashlib.sha256(payload).hexdigest())
    size = overrides.pop("size", len(payload))
    manifest = {
        "version": version,
        "installer_url": "/installer.exe",
        "sha256": sha256,
        "size": size,
        "notes": "Nouvelle version de démonstration.",
        "signature": _sign(version, sha256, size),
    }
    manifest.update(overrides)
    return manifest


def _serve(manifest: dict, installer: bytes):
    routes = {
        "/manifest.json": (json.dumps(manifest).encode("utf-8"), "application/json"),
        "/installer.exe": (installer, "application/octet-stream"),
    }

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):  # noqa: N802 — contrat de http.server
            body, kind = routes.get(self.path, (None, None))
            if body is None:
                self.send_response(404)
                self.end_headers()
                return
            self.send_response(200)
            self.send_header("Content-Type", kind)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args):  # noqa: D401 — silence les logs de test
            return

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, f"http://127.0.0.1:{server.server_address[1]}"


@pytest.fixture
def update_env(monkeypatch, tmp_path):
    monkeypatch.setenv("NETPHARMA_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.delenv("NETPHARMA_UPDATE_MANIFEST_URL", raising=False)
    monkeypatch.setattr(updates, "_download_thread", None)
    monkeypatch.setattr(update_signing, "UPDATE_PUBLIC_KEY_PEM", _TEST_PUBLIC_KEY_PEM)
    yield tmp_path


def test_la_cle_publique_de_production_est_une_cle_rsa_valide():
    n, e = update_signing.parse_public_key(update_signing.UPDATE_PUBLIC_KEY_PEM)
    assert n.bit_length() >= 2048
    assert e == 65537
    assert update_signing.verify_signature("1.2.0", "a" * 64, 10, "pas-une-signature") is False


def test_maj_verifie_telecharge_en_silence_puis_propose_le_redemarrage(
    update_env, django_capture_on_commit_callbacks, login, super_admin, branch, monkeypatch
):
    payload = b"MZ" + b"installeur factice NetPharma+" * 400
    manifest = _signed_manifest("1.2.0", payload)
    server, base = _serve(manifest, payload)
    launched: list[Path] = []
    monkeypatch.setattr(updates, "_launch_helper", lambda script: launched.append(script))
    try:
        client = login(super_admin, branch)
        with django_capture_on_commit_callbacks(execute=True):
            configured = client.post(
                "/api/v1/updates/", {"action": "source", "source": f"{base}/manifest.json", "password": PASSWORD}, format="json"
            )
        assert configured.status_code == 200, configured.data
        assert configured.data["source"] == f"{base}/manifest.json"
        assert configured.data["current_version"] == "1.1.3.1"

        with django_capture_on_commit_callbacks(execute=True):
            checked = client.post("/api/v1/updates/", {"action": "check"}, format="json")
        assert checked.status_code == 200, checked.data
        assert checked.data["status"] == "available"
        assert checked.data["available"]["version"] == "1.2.0"
        assert checked.data["ready_to_restart"] is False

        with django_capture_on_commit_callbacks(execute=True):
            started = client.post("/api/v1/updates/", {"action": "download"}, format="json")
        assert started.status_code == 200, started.data
        done = updates.wait_for_download(15)
        assert done["status"] == "ready", done
        assert done["progress"]["percent"] == 100
        assert done["ready_to_restart"] is True
        assert Path(done["installer"]).read_bytes() == payload

        status_response = client.get("/api/v1/updates/")
        assert status_response.status_code == 200
        assert status_response.data["status"] == "ready"

        with django_capture_on_commit_callbacks(execute=True):
            restarted = client.post("/api/v1/updates/", {"action": "restart"}, format="json")
        assert restarted.status_code == 200, restarted.data
        assert restarted.data["restarting"] is True
        assert restarted.data["version"] == "1.2.0"
        assert launched and launched[0].name == "appliquer-mise-a-jour.cmd"
        script = launched[0].read_text(encoding="utf-8")
        assert "/S" in script
        assert "900" in script
        assert "NetPharmaPlus.exe" in script
        assert (updates.updates_dir() / "restart.flag").is_file()

        actions = set(AuditLog.objects.filter(action="app_update").values_list("object_id", flat=True))
        assert {"source", "check", "download", "restart"} <= actions
        restart_log = AuditLog.objects.filter(action="app_update", object_id="restart").get()
        assert restart_log.changes == {"version": "1.2.0"}
    finally:
        server.shutdown()
        server.server_close()


def test_un_installeur_avec_mauvaise_empreinte_est_refuse(
    update_env, django_capture_on_commit_callbacks, login, super_admin, branch
):
    payload = b"MZ installeur"
    manifest = _signed_manifest("1.2.0", payload, sha256="0" * 64)
    server, base = _serve(manifest, payload)
    try:
        client = login(super_admin, branch)
        with django_capture_on_commit_callbacks(execute=True):
            client.post("/api/v1/updates/", {"action": "source", "source": f"{base}/manifest.json", "password": PASSWORD}, format="json")
        with django_capture_on_commit_callbacks(execute=True):
            client.post("/api/v1/updates/", {"action": "check"}, format="json")
        with django_capture_on_commit_callbacks(execute=True):
            started = client.post("/api/v1/updates/", {"action": "download"}, format="json")
        assert started.status_code == 200
        result = updates.wait_for_download(15)
        assert result["status"] == "error"
        assert "empreinte de sécurité" in result["error"]
        assert result["ready_to_restart"] is False
        downloads = updates.updates_dir() / "telechargements"
        assert not list(downloads.glob("*.exe"))
    finally:
        server.shutdown()
        server.server_close()


def test_un_manifeste_non_signe_est_refuse(
    update_env, django_capture_on_commit_callbacks, login, super_admin, branch
):
    payload = b"MZ installeur"
    manifest = _signed_manifest("1.2.0", payload)
    manifest.pop("signature")
    server, base = _serve(manifest, payload)
    try:
        client = login(super_admin, branch)
        with django_capture_on_commit_callbacks(execute=True):
            client.post("/api/v1/updates/", {"action": "source", "source": f"{base}/manifest.json", "password": PASSWORD}, format="json")
        with django_capture_on_commit_callbacks(execute=True):
            checked = client.post("/api/v1/updates/", {"action": "check"}, format="json")
        assert checked.status_code == 400
        assert "signé" in checked.data["detail"]
        assert updates.status()["available"] is None
        assert updates.status()["status"] != "available"
    finally:
        server.shutdown()
        server.server_close()


def test_un_manifeste_avec_une_signature_invalide_est_refuse(
    update_env, django_capture_on_commit_callbacks, login, super_admin, branch
):
    payload = b"MZ installeur"
    manifest = _signed_manifest("1.2.0", payload)
    manifest["signature"] = _sign("1.2.0", "f" * 64, len(payload))
    server, base = _serve(manifest, payload)
    try:
        client = login(super_admin, branch)
        with django_capture_on_commit_callbacks(execute=True):
            client.post("/api/v1/updates/", {"action": "source", "source": f"{base}/manifest.json", "password": PASSWORD}, format="json")
        with django_capture_on_commit_callbacks(execute=True):
            checked = client.post("/api/v1/updates/", {"action": "check"}, format="json")
        assert checked.status_code == 400
        assert "signature" in checked.data["detail"].lower()
        assert updates.status()["available"] is None
    finally:
        server.shutdown()
        server.server_close()


def test_un_manifeste_modifie_apres_verification_est_refuse(update_env):
    payload = b"MZ installeur"
    manifest = _signed_manifest("1.2.0", payload)
    server, base = _serve(manifest, payload)
    try:
        updates.configure_source(f"{base}/manifest.json")
        state = updates.check_for_update()
        assert state["status"] == "available"
        # L'état disque est altéré après la vérification : la signature ne couvre plus le manifeste.
        state_file = updates.updates_dir() / "state.json"
        raw = json.loads(state_file.read_text(encoding="utf-8"))
        raw["available"]["sha256"] = "f" * 64
        state_file.write_text(json.dumps(raw), encoding="utf-8")
        updates.download_update()
        done = updates.wait_for_download(15)
        assert done["status"] == "error"
        assert "signature" in done["error"].lower()
        downloads = updates.updates_dir() / "telechargements"
        assert not list(downloads.glob("*.exe"))
    finally:
        server.shutdown()
        server.server_close()


def test_un_caissier_ne_peut_ni_voir_ni_lancer_une_mise_a_jour(update_env, login, cashier, branch):
    client = login(cashier, branch)
    assert client.get("/api/v1/updates/").status_code == 403
    assert client.post("/api/v1/updates/", {"action": "check"}, format="json").status_code == 403
    assert client.post("/api/v1/updates/", {"action": "restart"}, format="json").status_code == 403


def test_la_maj_sans_source_configuree_explique_ou_la_regler(update_env, login, manager, super_admin, branch):
    # Installation neuve : l'adresse GitHub de l'éditeur est déjà préréglée.
    assert updates.source() == updates.DEFAULT_SOURCE
    assert updates.status()["source_configured"] is True

    # Source retirée volontairement : la vérification explique où la régler.
    updates.configure_source("")
    client = login(manager, branch)
    response = client.post("/api/v1/updates/", {"action": "check"}, format="json")
    assert response.status_code == 400
    assert "adresse de mise à jour" in response.data["detail"].lower()

    admin = login(super_admin, branch)
    bad = admin.post(
        "/api/v1/updates/", {"action": "source", "source": "pas-une-adresse", "password": PASSWORD}, format="json"
    )
    assert bad.status_code == 400


def test_modifier_la_source_exige_le_mot_de_passe_du_compte(update_env, login, super_admin, branch):
    admin = login(super_admin, branch)
    initial = updates.source()

    without = admin.post(
        "/api/v1/updates/", {"action": "source", "source": "https://exemple.tld/manifest.json"}, format="json"
    )
    assert without.status_code == 403
    assert "mot de passe" in without.data["detail"].lower()
    wrong = admin.post(
        "/api/v1/updates/",
        {"action": "source", "source": "https://exemple.tld/manifest.json", "password": "mauvais"},
        format="json",
    )
    assert wrong.status_code == 403
    assert updates.source() == initial
    assert not (updates.updates_dir() / "config.json").exists()

    confirmed = admin.post("/api/v1/auth/confirm-password/", {"password": PASSWORD}, format="json")
    assert confirmed.status_code == 200
    assert confirmed.data == {"ok": True}
    refused = admin.post("/api/v1/auth/confirm-password/", {"password": "mauvais"}, format="json")
    assert refused.status_code == 400
    assert "mot de passe" in refused.data["detail"].lower()


def test_une_mise_a_jour_appliquee_ne_redemande_pas_de_redemarrer(update_env, monkeypatch):
    monkeypatch.setattr(updates, "current_version", lambda: "1.1.0")
    folder = updates.updates_dir() / "telechargements"
    folder.mkdir(parents=True, exist_ok=True)
    installer = folder / "NetPharmaPlus-Setup-1.1.0.exe"
    installer.write_bytes(b"exe")
    state = {
        "status": "ready",
        "available": {"version": "1.1.0"},
        "installer": str(installer),
        "progress": {"received": 3, "total": 3, "percent": 100},
        "error": None,
        "checked_at": "2026-01-01T00:00:00Z",
    }
    (updates.updates_dir() / "state.json").write_text(json.dumps(state), encoding="utf-8")

    current = updates.status()
    assert current["status"] == "idle"
    assert current["available"] is None
    assert current["ready_to_restart"] is False
    assert not installer.exists()


def test_les_adresses_sortantes_dangereuses_sont_refusees(update_env, login, super_admin, branch):
    from core import net_guard

    admin = login(super_admin, branch)
    for url in (
        "http://exemple.com/manifest.json",  # HTTP hors boucle locale
        "file:///C:/Windows/win.ini",
        "https://user:motdepasse@exemple.com/manifest.json",
        "https://exemple.com/manifest.json\nX-Inject: 1",
    ):
        response = admin.post("/api/v1/updates/", {"action": "source", "source": url, "password": PASSWORD}, format="json")
        assert response.status_code == 400, url

    # Une adresse interne (métadonnées cloud, réseau privé) est refusée à la résolution.
    for cible in ("https://10.0.0.1/hook", "https://169.254.169.254/latest/meta-data", "https://192.168.1.10/x"):
        with pytest.raises(net_guard.UnsafeUrl):
            net_guard.ensure_safe_destination(cible, label="L'adresse de test")

    # La boucle locale reste autorisée (tests et service local).
    assert (
        net_guard.ensure_safe_destination("http://127.0.0.1:8000/manifest.json")
        == "http://127.0.0.1:8000/manifest.json"
    )
    assert net_guard.validate_outbound_url("http://localhost:9000/x") == "http://localhost:9000/x"

    # GitHub Releases redirige vers une URL signée longue (~900 caractères) : elle doit être acceptée.
    longue = (
        "https://release-assets.githubusercontent.com/github-production-release-asset/1/2"
        "?response-content-disposition=attachment&x=" + "a" * 850
    )
    assert len(longue) > 900
    assert net_guard.validate_outbound_url(longue, label="redirection") == longue
    with pytest.raises(net_guard.UnsafeUrl):
        net_guard.validate_outbound_url("https://exemple.com/" + "a" * 5000, label="redirection")


def test_le_script_d_installation_abandonne_si_l_application_ne_se_ferme_pas(update_env):
    installer = updates.updates_dir() / "telechargements" / "NetPharmaPlus-Setup-1.1.0.exe"
    installer.parent.mkdir(parents=True, exist_ok=True)
    installer.write_bytes(b"MZ")
    script = updates._helper_script(installer, "1.1.0")
    assert "if %COUNT% GEQ 900 goto :timeout" in script
    assert ":timeout" in script
    assert "mise a jour abandonnee" in script
    assert "goto :install" in script
    # Un chemin contenant un pour cent est echappe pour le batch.
    escaped = updates._helper_script(Path("C:/Program Files/100%/setup.exe"), "1.1.0")
    assert "100%%" in escaped
    with pytest.raises(updates.UpdateError):
        updates._batch_literal('C:\\a"b')


def test_le_script_d_installation_libere_un_serveur_local_reste_apres_fermeture(update_env):
    installer = updates.updates_dir() / "telechargements" / "NetPharmaPlus-Setup-1.1.2.exe"
    installer.parent.mkdir(parents=True, exist_ok=True)
    installer.write_bytes(b"MZ")
    script = updates._helper_script(installer, "1.1.2")
    assert "taskkill /F /IM netpharma-serveur.exe" in script
    assert "if %COUNT% LSS 15 goto :attente_suite" in script
    assert ":attente_suite" in script
