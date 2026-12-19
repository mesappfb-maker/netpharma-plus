"""Mise à jour silencieuse depuis le Pilotage : manifeste, téléchargement vérifié, redémarrage."""

import hashlib
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

from audit.models import AuditLog
from core import updates

pytestmark = pytest.mark.django_db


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
    yield tmp_path


def test_maj_verifie_telecharge_en_silence_puis_propose_le_redemarrage(
    update_env, django_capture_on_commit_callbacks, login, super_admin, branch, monkeypatch
):
    payload = b"MZ" + b"installeur factice NetPharma+" * 400
    manifest = {
        "version": "1.1.0",
        "installer_url": "/installer.exe",
        "sha256": hashlib.sha256(payload).hexdigest(),
        "size": len(payload),
        "notes": "Nouvelle version de démonstration.",
    }
    server, base = _serve(manifest, payload)
    launched: list[Path] = []
    monkeypatch.setattr(updates, "_launch_helper", lambda script: launched.append(script))
    try:
        client = login(super_admin, branch)
        with django_capture_on_commit_callbacks(execute=True):
            configured = client.post(
                "/api/v1/updates/", {"action": "source", "source": f"{base}/manifest.json"}, format="json"
            )
        assert configured.status_code == 200, configured.data
        assert configured.data["source"] == f"{base}/manifest.json"
        assert configured.data["current_version"] == "1.0.7"

        with django_capture_on_commit_callbacks(execute=True):
            checked = client.post("/api/v1/updates/", {"action": "check"}, format="json")
        assert checked.status_code == 200, checked.data
        assert checked.data["status"] == "available"
        assert checked.data["available"]["version"] == "1.1.0"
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
        assert restarted.data["version"] == "1.1.0"
        assert launched and launched[0].name == "appliquer-mise-a-jour.cmd"
        script = launched[0].read_text(encoding="utf-8")
        assert "/S" in script
        assert "900" in script
        assert "NetPharmaPlus.exe" in script
        assert (updates.updates_dir() / "restart.flag").is_file()

        actions = set(AuditLog.objects.filter(action="app_update").values_list("object_id", flat=True))
        assert {"source", "check", "download", "restart"} <= actions
        restart_log = AuditLog.objects.filter(action="app_update", object_id="restart").get()
        assert restart_log.changes == {"version": "1.1.0"}
    finally:
        server.shutdown()
        server.server_close()


def test_un_installeur_avec_mauvaise_empreinte_est_refuse(
    update_env, django_capture_on_commit_callbacks, login, super_admin, branch
):
    payload = b"MZ installeur"
    manifest = {
        "version": "1.1.0",
        "installer_url": "/installer.exe",
        "sha256": "0" * 64,
        "size": len(payload),
    }
    server, base = _serve(manifest, payload)
    try:
        client = login(super_admin, branch)
        with django_capture_on_commit_callbacks(execute=True):
            client.post("/api/v1/updates/", {"action": "source", "source": f"{base}/manifest.json"}, format="json")
        with django_capture_on_commit_callbacks(execute=True):
            client.post("/api/v1/updates/", {"action": "check"}, format="json")
        with django_capture_on_commit_callbacks(execute=True):
            started = client.post("/api/v1/updates/", {"action": "download"}, format="json")
        assert started.status_code == 200
        result = updates.wait_for_download(15)
        assert result["status"] == "error"
        assert "SHA-256" in result["error"]
        assert result["ready_to_restart"] is False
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
    client = login(manager, branch)
    response = client.post("/api/v1/updates/", {"action": "check"}, format="json")
    assert response.status_code == 400
    assert "manifeste" in response.data["detail"].lower()

    admin = login(super_admin, branch)
    bad = admin.post("/api/v1/updates/", {"action": "source", "source": "pas-une-adresse"}, format="json")
    assert bad.status_code == 400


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
        response = admin.post("/api/v1/updates/", {"action": "source", "source": url}, format="json")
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
