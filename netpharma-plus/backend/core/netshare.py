"""Partage du serveur local avec les autres caisses du réseau.

Par défaut le serveur n'écoute que sur la boucle locale : un poste de caisse mono-magasin n'a
aucune raison d'exposer sa base au réseau, et un bind sur 0.0.0.0 déclenche une fenêtre du
Pare-feu Windows au premier lancement — terrifiante pour un gérant qui installe seul.
Le multi-postes reste possible : le gérant active le partage depuis Paramètres, le lanceur lit
ce réglage au démarrage suivant et écoute alors sur toutes les interfaces.
"""

from __future__ import annotations

import json
import socket
from pathlib import Path

from core import local_paths

FILE = "partage-reseau.json"


def path() -> Path:
    return local_paths.data_root() / FILE


def is_enabled() -> bool:
    try:
        return bool(json.loads(path().read_text(encoding="utf-8")).get("lan"))
    except (OSError, ValueError, TypeError):
        return False


def set_enabled(value: bool) -> dict:
    local_paths.ensure_dirs()
    path().write_text(json.dumps({"lan": bool(value)}, indent=2), encoding="utf-8")
    return {"lan": bool(value)}


def bind_host() -> str:
    return "0.0.0.0" if is_enabled() else "127.0.0.1"


def published() -> dict:
    """Ce que le serveur en cours d'exécution a publié dans server.json (vide s'il ne tourne pas)."""
    try:
        payload = json.loads(Path(local_paths.server_file()).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return payload if isinstance(payload, dict) else {}


def lan_address(port: int) -> str | None:
    """IP locale du poste, obtenue sans envoyer de paquet : celle que les autres caisses taperont."""
    probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        probe.connect(("10.255.255.255", 1))
        return f"http://{probe.getsockname()[0]}:{port}"
    except OSError:
        return None
    finally:
        probe.close()
