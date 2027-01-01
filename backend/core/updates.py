"""Mise à jour silencieuse de NetPharma+ depuis l'application elle-même.

Le gérant n'a plus à recevoir ni à installer un fichier .exe à chaque version :

1. il règle une fois l'adresse du **manifeste** de mise à jour (Paramètres → Réseau &
   sauvegardes, ou variable d'environnement ``NETPHARMA_UPDATE_MANIFEST_URL``) ;
2. sur son téléphone ou sur la caisse, le bouton **MAJ** de Pilotage interroge ce manifeste,
   télécharge en silence l'installeur de la version suivante dans le dossier de données et
   vérifie son empreinte SHA-256 ;
3. à 100 %, l'application demande de redémarrer : un petit script Windows attend la fermeture
   de la caisse et du serveur, installe la nouvelle version en mode silencieux (NSIS ``/S``)
   puis rouvre l'application. Les données de ``C:\\ProgramData\\NetPharmaPlus`` ne sont jamais
   touchées.

Le manifeste attendu est un JSON ::

    {
      "version": "1.1.3",
      "installer_url": "https://exemple.tld/NetPharmaPlus-Setup-1.1.3.exe",
      "sha256": "…64 caractères hexadécimaux…",
      "size": 261332512,
      "notes": "Ce qui change dans cette version.",
      "signature": "…signature RSA PKCS#1 v1.5 / SHA-256 en base64…"
    }

La signature est vérifiée avec la clé publique embarquée (``core.update_signing``) sur la
version, l'empreinte SHA-256 et la taille. Un manifeste non signé ou altéré est refusé avant
tout téléchargement. ``installer_url`` peut être relatif au manifeste. Aucun port n'est ouvert
sur le poste : tout passe par des requêtes sortantes HTTPS.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import subprocess
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone as dt_timezone
from pathlib import Path

from core import local_paths, product, update_signing
from core.net_guard import UnsafeUrl, open_outbound, validate_outbound_url

UPDATE_DIR_NAME = "updates"
STATE_FILE = "state.json"
CONFIG_FILE = "config.json"
RESTART_FLAG = "restart.flag"
HELPER_FILE = "appliquer-mise-a-jour.cmd"
MAX_INSTALLER_BYTES = 1024 ** 3  # 1 Gio : un installeur plus gros est forcément suspect.
MAX_MANIFEST_BYTES = 128 * 1024
CHUNK = 1024 * 1024
USER_AGENT = f"NetPharmaPlus/{product.VERSION} (mise-a-jour)"
ENV_SOURCE = "NETPHARMA_UPDATE_MANIFEST_URL"
DEFAULT_SOURCE = "https://github.com/mesappfb-maker/netpharma-plus/releases/latest/download/manifest.json"

# Quatre segments acceptés pour les versions intermédiaires (1.1.3.0) : le 4e vaut 0 s'il est
# absent, pour que la comparaison avec un manifeste en 1.2.3 reste naturelle.
_VERSION_RE = re.compile(r"^v?(\d+)\.(\d+)\.(\d+)(?:\.(\d+))?(?:[-+][0-9A-Za-z.-]+)?$")
_SHA_RE = re.compile(r"^[0-9a-fA-F]{64}$")

LOCK = threading.RLock()
_download_thread: threading.Thread | None = None


class UpdateError(Exception):
    """Erreur lisible par le gérant (message français, pas de trace technique)."""


def updates_dir() -> Path:
    return local_paths.data_root() / UPDATE_DIR_NAME


def _ensure_dir() -> Path:
    folder = updates_dir()
    folder.mkdir(parents=True, exist_ok=True)
    return folder


def _now() -> str:
    return datetime.now(dt_timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def current_version() -> str:
    return product.VERSION


def version_tuple(value: str) -> tuple[int, int, int, int] | None:
    match = _VERSION_RE.match(str(value or "").strip())
    if not match:
        return None
    return int(match.group(1)), int(match.group(2)), int(match.group(3)), int(match.group(4) or 0)


def _atomic_write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".tmp")
    temporary.write_text(text, encoding="utf-8")
    os.replace(temporary, path)


def _default_state() -> dict:
    return {
        "status": "idle",
        "available": None,
        "progress": {"received": 0, "total": 0, "percent": 0},
        "error": None,
        "checked_at": None,
        "updated_at": None,
        "installer": None,
    }


def _read_state() -> dict:
    try:
        raw = json.loads((updates_dir() / STATE_FILE).read_text(encoding="utf-8"))
    except (OSError, ValueError, TypeError):
        return _default_state()
    if not isinstance(raw, dict):
        return _default_state()
    state = _default_state()
    state.update(raw)
    if not isinstance(state.get("progress"), dict):
        state["progress"] = {"received": 0, "total": 0, "percent": 0}
    return state


def _write_state(state: dict) -> None:
    state["updated_at"] = _now()
    _ensure_dir()
    _atomic_write(updates_dir() / STATE_FILE, json.dumps(state, ensure_ascii=False, indent=2))


def _reconcile_applied(state: dict) -> bool:
    """La version proposée est celle qui tourne déjà (mise à jour appliquée) : on repart à zéro.

    Sans cette remise à zéro, l'application rouverte après une mise à jour verrait encore
    l'installeur « prêt » et redemanderait un redémarrage en boucle.
    """
    available = state.get("available")
    if not isinstance(available, dict):
        return False
    remote = version_tuple(str(available.get("version") or ""))
    current = version_tuple(current_version()) or (0, 0, 0)
    if remote is not None and remote > current:
        return False
    installer = state.get("installer")
    if installer:
        try:
            path = Path(str(installer))
            downloads = (updates_dir() / "telechargements").resolve()
            if path.resolve().parent == downloads and path.is_file():
                path.unlink(missing_ok=True)
        except OSError:
            pass
    try:
        restart_flag_path().unlink(missing_ok=True)
    except OSError:
        pass
    fresh = _default_state()
    fresh["checked_at"] = state.get("checked_at")
    state.clear()
    state.update(fresh)
    return True


# -- source du manifeste -------------------------------------------------------------------------


def source() -> str:
    """Adresse du manifeste : variable d'environnement prioritaire, sinon réglage enregistré.

    Sans réglage enregistré (installation neuve), la caisse lit le manifeste publié par
    l'éditeur sur GitHub. Un réglage enregistré avec une adresse vide (« Retirer ») désactive
    volontairement la mise à jour.
    """
    forced = (os.environ.get(ENV_SOURCE) or "").strip()
    if forced:
        return forced
    try:
        config = json.loads((updates_dir() / CONFIG_FILE).read_text(encoding="utf-8"))
    except (OSError, ValueError, TypeError):
        return DEFAULT_SOURCE
    if not isinstance(config, dict):
        return DEFAULT_SOURCE
    value = config.get("source")
    return value.strip() if isinstance(value, str) else DEFAULT_SOURCE


def _validate_source(value: str) -> str:
    clean = (value or "").strip()
    if not clean:
        return ""
    try:
        return validate_outbound_url(clean, label="L'adresse de mise à jour")
    except UnsafeUrl as exc:
        raise UpdateError(str(exc)) from exc


def configure_source(value: str) -> dict:
    """Enregistre l'adresse du manifeste (vide = effacer). Réinitialise l'état de mise à jour."""
    clean = _validate_source(value)
    with LOCK:
        _ensure_dir()
        _atomic_write(updates_dir() / CONFIG_FILE, json.dumps({"source": clean}, indent=2))
        state = _default_state()
        if clean:
            state["error"] = None
        _write_state(state)
    return status()


# -- lecture du manifeste ------------------------------------------------------------------------


def _fetch_manifest(url: str) -> dict:
    try:
        safe_url = validate_outbound_url(url, label="L'adresse de mise à jour")
    except UnsafeUrl as exc:
        raise UpdateError(str(exc)) from exc
    request = urllib.request.Request(
        safe_url,
        headers={"User-Agent": USER_AGENT, "Accept": "application/json", "Cache-Control": "no-cache"},
    )
    try:
        with open_outbound(request, timeout=20, label="L'adresse de mise à jour") as response:
            code = getattr(response, "status", 200)
            if code != 200:
                raise UpdateError(f"Le service de mise à jour a répondu {code}.")
            raw = response.read(MAX_MANIFEST_BYTES + 1)
    except UpdateError:
        raise
    except UnsafeUrl as exc:
        raise UpdateError(str(exc)) from exc
    except (urllib.error.URLError, TimeoutError, OSError, ValueError):
        raise UpdateError(
            "Impossible de joindre le service de mise à jour. Vérifiez la connexion Internet puis réessayez."
        )
    if len(raw) > MAX_MANIFEST_BYTES:
        raise UpdateError("Les informations de mise à jour sont anormalement volumineuses.")
    try:
        payload = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        raise UpdateError("Les informations de mise à jour sont illisibles (JSON attendu).")
    if not isinstance(payload, dict):
        raise UpdateError("Les informations de mise à jour sont illisibles.")
    version = str(payload.get("version") or "").strip()
    if version_tuple(version) is None:
        raise UpdateError("Les informations de mise à jour ne portent pas de numéro de version valide.")
    installer_url = urllib.parse.urljoin(url, str(payload.get("installer_url") or "").strip())
    try:
        installer_url = validate_outbound_url(installer_url, label="L'adresse de l'installeur")
    except UnsafeUrl as exc:
        raise UpdateError(str(exc)) from exc
    sha256 = str(payload.get("sha256") or "").strip().lower()
    if not _SHA_RE.match(sha256):
        raise UpdateError("L'empreinte de sécurité du fichier de mise à jour est absente ou invalide.")
    raw_size = payload.get("size")
    if raw_size is None:
        raise UpdateError("Les informations de mise à jour ne précisent pas la taille de l'installeur.")
    try:
        size = int(raw_size)
    except (TypeError, ValueError):
        raise UpdateError("La taille annoncée pour l'installeur est invalide.")
    if size <= 0 or size > MAX_INSTALLER_BYTES:
        raise UpdateError("La taille annoncée pour l'installeur est invalide.")
    signature = payload.get("signature")
    if not isinstance(signature, str) or not signature.strip():
        raise UpdateError("Le fichier de mise à jour n'est pas signé par l'éditeur : mise à jour refusée.")
    signature = signature.strip()
    if not update_signing.verify_signature(version, sha256, size, signature):
        raise UpdateError("La signature de sécurité de la mise à jour est invalide : mise à jour refusée.")
    notes = payload.get("notes") or ""
    if not isinstance(notes, str):
        notes = ""
    return {
        "version": version.lstrip("v"),
        "installer_url": installer_url,
        "sha256": sha256,
        "size": size,
        "signature": signature,
        "notes": notes.strip()[:4000],
    }


def check_for_update() -> dict:
    """Interroge le manifeste et indique si une version plus récente est disponible."""
    url = source()
    if not url:
        raise UpdateError(
            "Aucune source de mise à jour n'est configurée. Renseignez l'adresse de mise à jour dans "
            "Paramètres → Réseau & sauvegardes."
        )
    try:
        manifest = _fetch_manifest(url)
    except UpdateError as exc:
        with LOCK:
            state = _read_state()
            state["error"] = str(exc)
            _write_state(state)
        raise
    remote = version_tuple(manifest["version"])
    current = version_tuple(current_version()) or (0, 0, 0)
    with LOCK:
        state = _read_state()
        state["checked_at"] = _now()
        state["error"] = None
        if remote is not None and remote > current:
            previous = state.get("available") or {}
            still_ready = (
                state.get("status") == "ready"
                and previous.get("version") == manifest["version"]
                and bool(state.get("installer"))
                and Path(str(state.get("installer"))).is_file()
            )
            state["available"] = manifest
            if not still_ready:
                state["status"] = "available"
                state["installer"] = None
                state["progress"] = {"received": 0, "total": manifest.get("size") or 0, "percent": 0}
        else:
            state["available"] = None
            state["installer"] = None
            state["progress"] = {"received": 0, "total": 0, "percent": 0}
            state["status"] = "uptodate"
        _write_state(state)
    return status()


def status() -> dict:
    with LOCK:
        state = _read_state()
        if _reconcile_applied(state):
            _write_state(state)
        if state.get("status") == "ready":
            installer = Path(str(state.get("installer") or ""))
            if not installer.is_file():
                state["status"] = "available" if state.get("available") else "idle"
                state["installer"] = None
                state["progress"] = {"received": 0, "total": 0, "percent": 0}
                _write_state(state)
        elif state.get("status") == "downloading":
            thread = _download_thread
            if thread is None or not thread.is_alive():
                # Processus redémarré en plein téléchargement : on repart proprement.
                state["status"] = "available" if state.get("available") else "idle"
                state["error"] = state.get("error") or "Téléchargement interrompu. Relancez la mise à jour."
                state["progress"] = {"received": 0, "total": 0, "percent": 0}
                _write_state(state)
        clean = {
            "status": state["status"],
            "available": state.get("available"),
            "progress": state.get("progress") or {"received": 0, "total": 0, "percent": 0},
            "error": state.get("error"),
            "checked_at": state.get("checked_at"),
            "installer": state.get("installer"),
        }
    source_url = source()
    return {
        "current_version": current_version(),
        "source": source_url,
        "default_source": DEFAULT_SOURCE,
        "source_configured": bool(source_url),
        "status": clean["status"],
        "available": clean["available"],
        "progress": clean["progress"],
        "error": clean["error"],
        "checked_at": clean["checked_at"],
        "ready_to_restart": clean["status"] == "ready",
        "installer": clean["installer"],
    }


# -- téléchargement silencieux -------------------------------------------------------------------


def _update_progress(received: int, total: int) -> None:
    percent = int(received * 100 / total) if total else 0
    if total and received < total:
        percent = min(percent, 99)
    elif total and received >= total:
        percent = 100
    with LOCK:
        state = _read_state()
        if state.get("status") != "downloading":
            return
        state["progress"] = {"received": received, "total": total, "percent": percent}
        _write_state(state)


def _download_worker(available: dict) -> None:
    version = available["version"]
    expected_sha = available["sha256"].lower()
    expected_size = int(available.get("size") or 0)
    folder = _ensure_dir() / "telechargements"
    folder.mkdir(parents=True, exist_ok=True)
    final = folder / f"NetPharmaPlus-Setup-{version}.exe"
    partial = final.with_name(final.name + ".part")
    # Nettoyage : les anciens installeurs téléchargés (jusqu'à ~254 Mo chacun) n'ont plus
    # d'utilité dès qu'une nouvelle mise à jour est lancée.
    try:
        for old in folder.glob("NetPharmaPlus-Setup-*"):
            if old.name not in (final.name, partial.name) and old.is_file():
                try:
                    old.unlink()
                except OSError:
                    pass
    except OSError:
        pass
    received = 0
    hasher = hashlib.sha256()
    last_report = 0.0
    try:
        # L'état disque peut avoir été modifié depuis la vérification : on revalide la signature.
        if not update_signing.verify_signature(
            str(available.get("version") or ""),
            str(available.get("sha256") or ""),
            expected_size,
            str(available.get("signature") or ""),
        ):
            raise UpdateError("La signature de sécurité de la mise à jour est invalide : mise à jour refusée.")

        # Reprendre un téléchargement interrompu (réseau instable / gros fichier de ~254 Mo) :
        # on relit la partie déjà reçue dans le hash, puis on demande la suite avec Range.
        if partial.is_file():
            try:
                existing_size = partial.stat().st_size
                if expected_size and 0 < existing_size < expected_size:
                    with open(partial, "rb") as existing:
                        while True:
                            block = existing.read(CHUNK)
                            if not block:
                                break
                            hasher.update(block)
                    received = existing_size
                else:
                    partial.unlink(missing_ok=True)
            except OSError:
                try:
                    partial.unlink(missing_ok=True)
                except OSError:
                    pass
                received = 0
                hasher = hashlib.sha256()

        max_attempts = 8
        attempt = 0
        while True:
            if expected_size and received >= expected_size:
                break
            attempt += 1
            headers = {"User-Agent": USER_AGENT, "Accept": "application/octet-stream"}
            if received > 0:
                headers["Range"] = f"bytes={received}-"
            request = urllib.request.Request(available["installer_url"], headers=headers)
            try:
                with open_outbound(
                    request, timeout=60, label="L'adresse de l'installeur"
                ) as response:
                    status_code = getattr(response, "status", 200)
                    if received > 0 and status_code == 200:
                        # Serveur sans support Range : on repart proprement de zéro.
                        received = 0
                        hasher = hashlib.sha256()
                        mode = "wb"
                    elif received > 0 and status_code == 206:
                        content_range = str(response.headers.get("Content-Range") or "")
                        if content_range and not content_range.startswith(f"bytes {received}-"):
                            raise UpdateError("Réponse partielle inattendue du service de mise à jour.")
                        mode = "ab"
                    elif received == 0 and status_code in (200, 206):
                        mode = "wb"
                    else:
                        raise UpdateError(f"Le service de mise à jour a répondu {status_code}.")
                    header_size = int(response.headers.get("Content-Length") or 0)
                    if expected_size:
                        total = expected_size
                        if status_code == 200 and header_size and header_size != expected_size:
                            raise UpdateError("La taille annoncée ne correspond pas au fichier de mise à jour attendu.")
                    else:
                        total = header_size + received if status_code == 206 else header_size
                    if total > MAX_INSTALLER_BYTES:
                        raise UpdateError("Le fichier de mise à jour est anormalement volumineux.")
                    segment = 0
                    with open(partial, mode) as out:
                        while True:
                            chunk = response.read(CHUNK)
                            if not chunk:
                                break
                            segment += len(chunk)
                            received += len(chunk)
                            if received > MAX_INSTALLER_BYTES:
                                raise UpdateError("Le fichier de mise à jour est anormalement volumineux.")
                            out.write(chunk)
                            hasher.update(chunk)
                            now = time.monotonic()
                            if now - last_report >= 0.15:
                                last_report = now
                                _update_progress(received, total or received)
                    if expected_size:
                        if received >= expected_size:
                            break
                        raise OSError("Téléchargement interrompu avant la fin du fichier.")
                    if header_size and segment >= header_size:
                        break
                    if not header_size and segment > 0:
                        break
                    raise OSError("Flux de téléchargement vide.")
            except (UpdateError, UnsafeUrl):
                raise
            except urllib.error.HTTPError as exc:
                if exc.code == 416 and received > 0:
                    # Partielle incohérente : on repart d'un fichier vide.
                    try:
                        partial.unlink(missing_ok=True)
                    except OSError:
                        pass
                    received = 0
                    hasher = hashlib.sha256()
                    continue
                if attempt >= max_attempts:
                    raise
                time.sleep(min(2 * attempt, 8))
            except Exception:
                if attempt >= max_attempts:
                    raise
                time.sleep(min(2 * attempt, 8))

        if expected_size and received != expected_size:
            raise UpdateError("Téléchargement incomplet : la taille du fichier ne correspond pas à celle annoncée.")
        if hasher.hexdigest().lower() != expected_sha:
            raise UpdateError(
                "Le fichier téléchargé est altéré ou incomplet (empreinte de sécurité différente). "
                "La mise à jour est abandonnée."
            )
        os.replace(partial, final)
        with LOCK:
            state = _read_state()
            state["status"] = "ready"
            state["installer"] = str(final)
            state["error"] = None
            state["progress"] = {"received": received, "total": received, "percent": 100}
            _write_state(state)
    except Exception as exc:  # noqa: BLE001 — le thread doit toujours publier son échec
        if isinstance(exc, (UpdateError, UnsafeUrl)):
            try:
                partial.unlink(missing_ok=True)
            except OSError:
                pass
        message = (
            str(exc)
            if isinstance(exc, (UpdateError, UnsafeUrl))
            else "Téléchargement interrompu. Vérifiez la connexion Internet puis réessayez."
        )
        with LOCK:
            state = _read_state()
            state["status"] = "error"
            state["error"] = message
            _write_state(state)

def download_update() -> dict:
    """Démarre le téléchargement en arrière-plan (ou renvoie l'état s'il est déjà en cours/prêt)."""
    global _download_thread
    with LOCK:
        state = _read_state()
        if state.get("status") == "ready":
            return status()
        if state.get("status") == "downloading" and _download_thread is not None and _download_thread.is_alive():
            return status()
        available = state.get("available")
        if not available:
            raise UpdateError("Aucune mise à jour disponible : lancez d'abord une vérification.")
        state["status"] = "downloading"
        state["error"] = None
        state["progress"] = {"received": 0, "total": int(available.get("size") or 0), "percent": 0}
        _write_state(state)
        thread = threading.Thread(
            target=_download_worker, args=(available,), name="netpharma-update-download", daemon=True
        )
        _download_thread = thread
        thread.start()
    return status()


def wait_for_download(timeout: float = 30.0) -> dict:
    """Attend la fin d'un téléchargement en cours (utile aux tests et aux scripts d'exploitation)."""
    thread = _download_thread
    if thread is not None:
        thread.join(timeout)
    return status()


# -- redémarrage et installation -----------------------------------------------------------------


def _sha256_file(path: Path) -> str:
    hasher = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(CHUNK), b""):
            hasher.update(chunk)
    return hasher.hexdigest().lower()


def _batch_literal(value: str) -> str:
    if any(ch in value for ch in ('"', "\r", "\n", "\x00")):
        raise UpdateError("Le chemin de l'installeur contient un caractère interdit.")
    return value.replace("%", "%%")


def _helper_script(installer: Path, version: str) -> str:
    installer_ref = _batch_literal(str(installer))
    version_ref = _batch_literal(version)
    lines = [
        "@echo off",
        "setlocal",
        'set "LOG=%~dp0apply.log"',
        f'echo [%DATE% %TIME%] Mise a jour NetPharma+ {version_ref} : attente de la fermeture>>"%LOG%"',
        f'if not exist "{installer_ref}" goto :missing',
        "set /a COUNT=0",
        ":wait",
        'tasklist /FI "IMAGENAME eq NetPharmaPlus.exe" /NH 2>nul | find /I "NetPharmaPlus.exe" >nul',
        "if not errorlevel 1 goto :still",
        'tasklist /FI "IMAGENAME eq netpharma-serveur.exe" /NH 2>nul | find /I "netpharma-serveur.exe" >nul',
        "if not errorlevel 1 goto :still",
        "goto :install",
        ":still",
        "set /a COUNT+=1",
        "rem Caisse deja fermee mais serveur local encore vivant : apres 30 s on le libere.",
        "if %COUNT% LSS 15 goto :attente_suite",
        'tasklist /FI "IMAGENAME eq NetPharmaPlus.exe" /NH 2>nul | find /I "NetPharmaPlus.exe" >nul',
        "if errorlevel 1 taskkill /F /IM netpharma-serveur.exe >nul 2>nul",
        ":attente_suite",
        "rem 900 x 2 s = 30 minutes : le temps de fermer la caisse depuis le telephone.",
        "if %COUNT% GEQ 900 goto :timeout",
        "ping -n 2 127.0.0.1 >nul",
        "goto :wait",
        ":install",
        'echo [%DATE% %TIME%] Installation silencieuse>>"%LOG%"',
        f'start "" /wait "{installer_ref}" /S',
        'echo [%DATE% %TIME%] Installation terminee (code %ERRORLEVEL%)>>"%LOG%"',
        'set "APPEXE=%LOCALAPPDATA%\\Programs\\NetPharmaPlus\\NetPharmaPlus.exe"',
        'for /f "tokens=2,*" %%A in (\'reg query "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\NetPharmaPlus" /v InstallLocation 2^>nul ^| find /I "InstallLocation"\') do if exist "%%B\\NetPharmaPlus.exe" set "APPEXE=%%B\\NetPharmaPlus.exe"',
        'if exist "%APPEXE%" start "" "%APPEXE%"',
        "exit /b 0",
        ":timeout",
        'echo [%DATE% %TIME%] Fermeture trop longue : mise a jour abandonnee>>"%LOG%"',
        'del /q "%~dp0restart.flag" 2>nul',
        "exit /b 2",
        ":missing",
        'echo [%DATE% %TIME%] Installeur introuvable, mise a jour abandonnee>>"%LOG%"',
        'del /q "%~dp0restart.flag" 2>nul',
        "exit /b 1",
    ]
    return "\r\n".join(lines) + "\r\n"


def _launch_helper(script: Path) -> None:
    if os.name != "nt":
        raise UpdateError("Le redémarrage automatique est réservé à l'application Windows.")
    flags = (
        getattr(subprocess, "CREATE_NO_WINDOW", 0)
        | getattr(subprocess, "DETACHED_PROCESS", 0)
        | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
    )
    log_path = updates_dir() / "helper.log"
    with open(log_path, "ab") as log:
        subprocess.Popen(  # noqa: S603 — commande fixe, script généré par nos soins
            ["cmd.exe", "/c", script.name],
            stdin=subprocess.DEVNULL,
            stdout=log,
            stderr=subprocess.STDOUT,
            creationflags=flags,
            close_fds=True,
            cwd=str(updates_dir()),
        )


def prepare_restart() -> dict:
    """Écrit le drapeau de redémarrage et lance le script d'installation silencieuse."""
    with LOCK:
        state = _read_state()
        if state.get("status") != "ready" or not state.get("installer"):
            raise UpdateError("Aucune mise à jour prête à installer. Téléchargez-la d'abord.")
        installer = Path(str(state["installer"]))
        available = state.get("available") or {}
    if not update_signing.verify_signature(
        str(available.get("version") or ""),
        str(available.get("sha256") or ""),
        int(available.get("size") or 0),
        str(available.get("signature") or ""),
    ):
        raise UpdateError("La signature de la mise à jour est invalide. Relancez la mise à jour.")
    if not installer.is_file():
        raise UpdateError("Le fichier d'installation a disparu. Relancez la mise à jour.")
    downloads = (updates_dir() / "telechargements").resolve()
    try:
        resolved = installer.resolve()
    except OSError as exc:
        raise UpdateError("Le fichier d'installation est introuvable. Relancez la mise à jour.") from exc
    if resolved.parent != downloads or not resolved.name.startswith("NetPharmaPlus-Setup-"):
        raise UpdateError("Le fichier d'installation n'est pas dans le dossier prévu. Relancez la mise à jour.")
    installer = resolved
    expected = str(available.get("sha256") or "").lower()
    if not expected or _sha256_file(resolved) != expected:
        raise UpdateError("Le fichier d'installation n'est plus conforme. Relancez la mise à jour.")
    version = str(available.get("version") or "")
    folder = _ensure_dir()
    script = folder / HELPER_FILE
    _atomic_write(script, _helper_script(installer, version))
    _launch_helper(script)
    # Le drapeau est posé APRÈS le lancement du script : la caisse peut se fermer dès qu'elle le voit.
    flag = folder / RESTART_FLAG
    _atomic_write(
        flag, json.dumps({"version": version, "installer": str(installer), "at": _now()}, ensure_ascii=False, indent=2)
    )
    return {"restarting": True, "version": version, "installer": str(installer)}


def restart_flag_path() -> Path:
    return updates_dir() / RESTART_FLAG


def clear_restart_flag() -> None:
    try:
        restart_flag_path().unlink(missing_ok=True)
    except OSError:
        pass
