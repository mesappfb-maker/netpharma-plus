"""Accès à distance du serveur local, sans ouvrir de port sur Internet.

Deux chemins sont proposés au gérant :

* le **réseau de la boutique** (Wi-Fi), déjà couvert par `netshare` : le serveur écoute sur
  `0.0.0.0` et les téléphones du même réseau ouvrent l'adresse IP du poste ;
* **Tailscale Serve**, qui publie le serveur sur le réseau privé Tailscale en HTTPS. Le serveur
  continue d'écouter uniquement la boucle locale : Tailscale termine le TLS et relaie vers
  `http://127.0.0.1:<port>`. Aucun port n'est exposé sur la box, aucun domaine n'est acheté.

Toutes les commandes Tailscale sont lancées sous forme de liste d'arguments, sans `shell=True`,
avec un délai borné et sans fenêtre console sur Windows. Le module ne lève jamais vers l'appelant :
un poste sans Tailscale doit simplement afficher « non installé ».
"""

from __future__ import annotations

import base64
import io
import json
import os
import re
import shutil
import socket
import subprocess
import time
from typing import Any

from core import netshare

# Le port HTTPS de Tailscale Serve. Le serveur local reste sur son port HTTP interne : il n'est
# jamais publié tel quel. `tailscale serve --https=443` fabrique le certificat TLS du nom MagicDNS.
SERVE_PORT = 443
SERVE_COMMAND = f"tailscale serve --bg --https={SERVE_PORT}"
SERVE_DISABLE_COMMAND = f"tailscale serve --https={SERVE_PORT} off"

_STATUS_MAX_AGE = 5.0
_STATUS_CACHE: dict[str, Any] = {"at": 0.0, "value": None}

_WINDOWS_CANDIDATES = (
    r"C:\Program Files\Tailscale\tailscale.exe",
    r"C:\Program Files (x86)\Tailscale\tailscale.exe",
)

_HOST_RE = re.compile(r"^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$")


def _creation_flags() -> int:
    return getattr(subprocess, "CREATE_NO_WINDOW", 0)


def tailscale_exe() -> str | None:
    """Chemin de l'exécutable Tailscale, ou None s'il n'est pas installé sur ce poste."""
    for candidate in (shutil.which("tailscale"), shutil.which("tailscale.exe"), *_WINDOWS_CANDIDATES):
        if candidate and os.path.isfile(candidate):
            return candidate
    return None


def _run(args: list[str], timeout: float = 8.0) -> subprocess.CompletedProcess | None:
    exe = tailscale_exe()
    if not exe:
        return None
    try:
        return subprocess.run(
            [exe, *args],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
            check=False,
            creationflags=_creation_flags(),
        )
    except (OSError, subprocess.SubprocessError):
        return None


def _clean_message(result: subprocess.CompletedProcess | None) -> str:
    if result is None:
        return ""
    raw = (result.stderr or "").strip() or (result.stdout or "").strip()
    return re.sub(r"\s+", " ", raw)[:600]


def _clean_host(value: str | None) -> str | None:
    """Un nom MagicDNS utilisable dans ALLOWED_HOSTS : ni schéma, ni port, ni joker."""
    if not value:
        return None
    host = value.strip().rstrip(".").lower()
    if not host or "/" in host or ":" in host or "*" in host:
        return None
    # Un nom de machine sans point ne suffit pas à distinguer le domaine Tailscale : on exige un
    # nom qualifié, et on refuse les adresses IP (déjà couvertes par core.network).
    if "." not in host or re.fullmatch(r"[0-9.]+", host):
        return None
    if not _HOST_RE.fullmatch(host):
        return None
    return host


def _json_from(result: subprocess.CompletedProcess | None) -> dict[str, Any] | None:
    if result is None or result.returncode != 0:
        return None
    try:
        payload = json.loads(result.stdout or "")
    except (ValueError, TypeError):
        return None
    return payload if isinstance(payload, dict) else None


def _status_uncached() -> dict[str, Any]:
    if not tailscale_exe():
        return {
            "installed": False,
            "running": False,
            "needs_login": False,
            "backend_state": "Absent",
            "dns_name": None,
            "ipv4": None,
            "tailnet": None,
            "version": None,
            "error": None,
        }
    result = _run(["status", "--json"], timeout=4.0)
    payload = _json_from(result)
    if payload is None:
        return {
            "installed": True,
            "running": False,
            "needs_login": False,
            "backend_state": "Injoignable",
            "dns_name": None,
            "ipv4": None,
            "tailnet": None,
            "version": None,
            "error": _clean_message(result) or "Tailscale ne répond pas sur ce poste.",
        }

    backend = str(payload.get("BackendState") or "Inconnu")
    self_info = payload.get("Self") if isinstance(payload.get("Self"), dict) else {}
    tailnet_info = payload.get("CurrentTailnet") if isinstance(payload.get("CurrentTailnet"), dict) else {}
    ips = self_info.get("TailscaleIPs") if isinstance(self_info.get("TailscaleIPs"), list) else []
    ipv4 = next((str(ip) for ip in ips if re.fullmatch(r"\d+\.\d+\.\d+\.\d+", str(ip))), None)
    return {
        "installed": True,
        "running": backend == "Running",
        "needs_login": backend in {"NeedsLogin", "NeedsMachineAuth"},
        "backend_state": backend,
        "dns_name": _clean_host(str(self_info.get("DNSName") or "")),
        "ipv4": ipv4,
        "tailnet": tailnet_info.get("Name") or tailnet_info.get("MagicDNSSuffix") or None,
        "version": payload.get("Version"),
        "error": None,
    }


def status(force: bool = False) -> dict[str, Any]:
    """État Tailscale du poste. Le résultat est gardé quelques secondes pour les écrans qui
    demandent l'état et la configuration de Serve dans la même ouverture."""
    now = time.monotonic()
    cached = _STATUS_CACHE.get("value")
    if not force and cached is not None and now - float(_STATUS_CACHE.get("at") or 0) < _STATUS_MAX_AGE:
        return dict(cached)
    value = _status_uncached()
    _STATUS_CACHE["at"] = now
    _STATUS_CACHE["value"] = value
    return dict(value)


def reset_cache() -> None:
    _STATUS_CACHE["at"] = 0.0
    _STATUS_CACHE["value"] = None


def dns_name() -> str | None:
    """Nom MagicDNS à ajouter à ALLOWED_HOSTS : Tailscale Serve conserve l'en-tête Host du client."""
    try:
        return status().get("dns_name")
    except Exception:
        return None


def _port_from_target(target: str) -> int | None:
    match = re.search(r"(?:127\.0\.0\.1|localhost|\[::1\]):(\d{1,5})", target or "")
    if not match:
        return None
    try:
        port = int(match.group(1))
    except ValueError:
        return None
    return port if 0 < port < 65536 else None


def _empty_serve(error: str | None = None) -> dict[str, Any]:
    return {"available": False, "enabled": False, "url": None, "target": None, "port": None, "error": error}


def _serve_from_json(payload: dict[str, Any], port: int | None) -> dict[str, Any]:
    entries: list[dict[str, Any]] = []
    web = payload.get("Web")
    if isinstance(web, dict):
        for host, config in web.items():
            if not isinstance(config, dict):
                continue
            handlers = config.get("Handlers")
            if not isinstance(handlers, dict):
                continue
            root = handlers.get("/") or handlers.get("")
            if not isinstance(root, dict):
                continue
            target = str(root.get("Proxy") or "")
            if not target:
                continue
            host_text = str(host).strip()
            url_host = host_text.rsplit(":", 1)[0] if re.search(r":\d+$", host_text) else host_text
            entries.append(
                {
                    "host": host_text,
                    "url": f"https://{url_host}" if url_host else None,
                    "target": target,
                    "port": _port_from_target(target),
                }
            )

    matching = next((entry for entry in entries if port is not None and entry["port"] == port), None)
    chosen = matching or (entries[0] if entries else None)
    return {
        "available": True,
        "enabled": bool(matching),
        "url": (matching or chosen or {}).get("url"),
        "target": (matching or chosen or {}).get("target"),
        "port": (matching or chosen or {}).get("port"),
        "error": None,
    }


def _serve_from_text(output: str, port: int | None) -> dict[str, Any]:
    url_match = re.search(r"https://([^\s)]+)", output or "")
    target_match = re.search(r"(?:proxy\s+)?(http://(?:127\.0\.0\.1|localhost|\[::1\]):(\d{1,5}))", output or "")
    if not url_match:
        return _empty_serve()
    target = target_match.group(1) if target_match else None
    target_port = int(target_match.group(2)) if target_match else None
    return {
        "available": True,
        "enabled": port is not None and target_port == port,
        "url": f"https://{url_match.group(1).rstrip('/')}",
        "target": target,
        "port": target_port,
        "error": None,
    }


def serve_status(port: int | None = None) -> dict[str, Any]:
    """Configuration Serve actuelle. `enabled` ne vaut vrai que si elle pointe vers notre port."""
    if not tailscale_exe():
        return _empty_serve()
    result = _run(["serve", "status", "--json"], timeout=6.0)
    payload = _json_from(result)
    if payload is not None:
        return _serve_from_json(payload, port)
    if result is not None and result.returncode == 0 and (result.stdout or "").strip():
        return _serve_from_text(result.stdout, port)
    error = _clean_message(result)
    empty = _empty_serve(error or None)
    empty["available"] = result is not None
    return empty


def _needs_admin(message: str) -> bool:
    lowered = (message or "").lower()
    return any(word in lowered for word in ("access is denied", "administrator", "administrateur", "permission denied", "accès refusé"))


def enable(port: int) -> dict[str, Any]:
    """Active Serve vers `http://127.0.0.1:<port>`. Idempotent : relancer ne casse rien."""
    if not (0 < int(port) < 65536):
        return {"ok": False, "message": "Adresse réseau de l'application invalide."}
    if not tailscale_exe():
        return {"ok": False, "message": "Tailscale n'est pas installé sur ce poste."}
    current = status(force=True)
    if not current.get("running"):
        return {"ok": False, "message": "Tailscale n'est pas connecté : ouvrez Tailscale et connectez-vous, puis réessayez."}
    if not current.get("dns_name"):
        return {"ok": False, "message": "Tailscale n'a pas encore publié de nom MagicDNS pour ce poste."}

    result = _run(
        ["serve", "--bg", f"--https={SERVE_PORT}", f"http://127.0.0.1:{int(port)}"],
        timeout=25.0,
    )
    reset_cache()
    if result is None:
        return {"ok": False, "message": "La commande Tailscale n'a pas pu être lancée."}
    if result.returncode != 0:
        detail = _clean_message(result) or "Tailscale a refusé la commande."
        return {
            "ok": False,
            "needs_admin": _needs_admin(detail),
            "message": detail,
            "command": f"{SERVE_COMMAND} http://127.0.0.1:{int(port)}",
        }
    return {"ok": True, "message": "Accès distant activé.", "serve": serve_status(int(port))}


def disable() -> dict[str, Any]:
    """Retire uniquement la publication HTTPS 443, sans toucher aux autres configurations Serve."""
    if not tailscale_exe():
        return {"ok": False, "message": "Tailscale n'est pas installé sur ce poste."}
    result = _run(["serve", f"--https={SERVE_PORT}", "off"], timeout=15.0)
    reset_cache()
    if result is None:
        return {"ok": False, "message": "La commande Tailscale n'a pas pu être lancée."}
    if result.returncode != 0:
        detail = _clean_message(result)
        # « no serve config » signifie que l'accès était déjà coupé : ce n'est pas une erreur.
        if "no serve config" in detail.lower() or "not configured" in detail.lower():
            return {"ok": True, "message": "L'accès distant était déjà désactivé."}
        return {"ok": False, "message": detail or "Tailscale a refusé la commande."}
    return {"ok": True, "message": "Accès distant désactivé."}


def qr_data_uri(text: str | None) -> str | None:
    """QR de l'adresse, en SVG encodé : jamais de HTML injecté dans la page."""
    if not text:
        return None
    try:
        import segno
    except ImportError:
        return None
    try:
        buffer = io.BytesIO()
        segno.make(text, error="m").save(
            buffer,
            kind="svg",
            scale=5,
            border=2,
            dark="#062e2a",
            light="#ffffff",
        )
        return "data:image/svg+xml;base64," + base64.b64encode(buffer.getvalue()).decode("ascii")
    except Exception:
        return None


def _lan_url(port: int | None, published: dict[str, Any]) -> str | None:
    if not netshare.is_enabled():
        return None
    published_url = published.get("lan_url")
    if published_url:
        return str(published_url)
    return netshare.lan_address(port) if port else None


def state() -> dict[str, Any]:
    """Photographie complète pour l'écran Paramètres → Réseau & sauvegardes."""
    published = netshare.published()
    try:
        port = int(published.get("port") or 0) or None
    except (TypeError, ValueError):
        port = None
    web_ready = bool(published.get("web_available"))

    tailscale = status()
    serve = (
        serve_status(port)
        if tailscale.get("installed") and tailscale.get("running")
        else _empty_serve(tailscale.get("error"))
    )
    remote_url = f"https://{tailscale['dns_name']}" if tailscale.get("dns_name") else None
    lan_url = _lan_url(port, published)
    local_url = f"http://127.0.0.1:{port}" if port and web_ready else None
    remote_ready = bool(remote_url and serve.get("enabled"))

    return {
        "lan": netshare.is_enabled(),
        "listening": published.get("host"),
        "port": port,
        "local_url": local_url,
        "lan_url": lan_url,
        "web_url": published.get("web_url"),
        "web_available": web_ready,
        "restart_required": bool(port) and published.get("host") != netshare.bind_host(),
        "remote_url": remote_url,
        "remote_ready": remote_ready,
        "tailscale": tailscale,
        "serve": serve,
        "qr": {
            "lan": qr_data_uri(lan_url) if lan_url else None,
            "remote": qr_data_uri(remote_url) if remote_url else None,
        },
        "commands": {
            "serve": f"{SERVE_COMMAND} http://127.0.0.1:{port}" if port else SERVE_COMMAND,
            "disable": SERVE_DISABLE_COMMAND,
            "login": "tailscale up",
            "install": "winget install --id Tailscale.Tailscale -e",
        },
    }


def allow_hostname(host: str | None) -> bool:
    """Autorise le nom MagicDNS dans Django après activation, sans redémarrer le moteur.

    Tailscale Serve conserve l'en-tête Host du téléphone : sans cette entrée, Django répondrait
    400 « DisallowedHost » alors que le tunnel fonctionne. L'ajout reste limité à un nom qualifié
    détecté par le CLI Tailscale, jamais à une valeur saisie par le client.
    """
    clean = _clean_host(host)
    if not clean:
        return False
    try:
        from django.conf import settings

        hosts = list(getattr(settings, "ALLOWED_HOSTS", []) or [])
        if clean not in hosts:
            hosts.append(clean)
            settings.ALLOWED_HOSTS = hosts
        origins = list(getattr(settings, "CSRF_TRUSTED_ORIGINS", []) or [])
        origin = f"https://{clean}"
        if origin not in origins:
            origins.append(origin)
            settings.CSRF_TRUSTED_ORIGINS = origins
        return True
    except Exception:
        return False


def allow_current_hostname() -> str | None:
    """Au démarrage, ajoute le nom Tailscale courant s'il existe. Silencieux si absent."""
    name = dns_name()
    if name:
        allow_hostname(name)
    return name


def probe(port: int) -> bool:
    """Le serveur local répond-il réellement sur la boucle locale ? Utilisé par les diagnostics."""
    try:
        with socket.create_connection(("127.0.0.1", int(port)), timeout=1.0):
            return True
    except OSError:
        return False
