"""Emplacements de données du serveur local (installation client sans terminal).

Un installateur client écrit tout dans un seul dossier — base, médias, sauvegardes,
journaux — pour que la désinstallation et la sauvegarde manuelle restent compréhensibles
par le gérant, et pour que le gel PyInstaller n'aille jamais écrire dans le bundle.
"""

from __future__ import annotations

import getpass
import logging
import os
import shutil
import subprocess
import sys
from pathlib import Path

APP_FOLDER = "NetPharmaPlus"
SERVER_FILE = "server.json"
# Dossiers de l'ancienne marque : une mise à jour ne doit pas donner au client l'impression
# d'avoir perdu sa base, ses photos ou sa clé secrète.
LEGACY_FOLDERS = ("MultiCommercePOS", "MultiCommerce")
LEGACY_DATABASE = "multicommerce.db"


def _base_dir() -> Path:
    if os.name == "nt":
        return Path(os.environ.get("ProgramData") or r"C:\ProgramData")
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Application Support"
    return Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local" / "share")


def data_root() -> Path:
    override = os.environ.get("NETPHARMA_DATA_DIR")
    if override:
        return Path(override)
    return _base_dir() / APP_FOLDER


def legacy_data_root() -> Path | None:
    """Ancien dossier de données MultiCommerce POS, s'il porte encore une base."""
    if os.environ.get("NETPHARMA_DATA_DIR"):
        # Un dossier imposé en ligne de commande est un choix explicite : on n'y mélange rien.
        return None
    for folder in LEGACY_FOLDERS:
        candidate = _base_dir() / folder
        if (candidate / LEGACY_DATABASE).is_file():
            return candidate
    return None


def migrate_legacy_data() -> Path | None:
    """Reprendre une installation de l'ancienne marque au premier démarrage de NetPharma+.

    La copie laisse l'ancien dossier intact — le gérant peut toujours y revenir — et évite
    d'écraser quoi que ce soit si le nouveau dossier contient déjà une base.
    """
    root = data_root()
    if (root / "netpharma.db").exists():
        return None
    legacy = legacy_data_root()
    if legacy is None:
        return None
    if legacy.resolve() == root.resolve():
        return None

    root.mkdir(parents=True, exist_ok=True)
    for entry in legacy.iterdir():
        target = root / entry.name
        if entry.name == SERVER_FILE:
            # Le nouveau serveur publie son propre port et son propre pid : recopier l'ancien
            # fichier ferait croire à la caisse qu'un moteur tourne déjà.
            continue
        if entry.name == LEGACY_DATABASE:
            shutil.copy2(entry, root / "netpharma.db")
        elif entry.name in {f"{LEGACY_DATABASE}-wal", f"{LEGACY_DATABASE}-shm"}:
            suffix = entry.name[len(LEGACY_DATABASE):]
            shutil.copy2(entry, root / f"netpharma.db{suffix}")
        elif entry.is_dir():
            if entry.name == "static":
                # Les fichiers statiques (admin Django) sont regénérés par le nouveau serveur ;
                # recopier l'ancien manifeste laisserait des feuilles de style périmées.
                continue
            if not target.exists():
                shutil.copytree(entry, target)
        elif not target.exists():
            shutil.copy2(entry, target)
    return root


def _ensure(path: Path) -> Path:
    path.mkdir(parents=True, exist_ok=True)
    return path


def ensure_dirs() -> dict[str, Path]:
    locations = {
        "root": data_root(),
        "media": data_root() / "media",
        "logs": data_root() / "logs",
        "backups": data_root() / "backups",
        "outbox": data_root() / "outbox",
    }
    for path in locations.values():
        _ensure(path)
    return locations


def db_path() -> Path:
    return data_root() / "netpharma.db"


def secret_file() -> Path:
    return data_root() / "secret.key"


def server_file() -> Path:
    return data_root() / SERVER_FILE


def web_dir() -> Path:
    """Interface web du gérant, embarquée à côté du serveur congelé.

    Le build `dist-web` est produit séparément du shell desktop : il appelle l'API en relatif
    (`/api/v1`), donc un téléphone ou un ordinateur du réseau joint la pharmacie qui le sert,
    jamais son propre port 8000. En développement, le dossier reste celui de Vite.
    """
    if getattr(sys, "frozen", False):
        return Path(sys.executable).resolve().parent / "web"
    return Path(__file__).resolve().parents[2] / "frontend" / "dist-web"


def outbox_dir() -> Path:
    """Journal sur disque des écritures que la caisse n'a pas encore pu transmettre."""
    return _ensure(data_root() / "outbox")


_ACL_HARDENED = False


def _current_windows_user() -> str:
    domain = os.environ.get("USERDOMAIN", "").strip()
    user = os.environ.get("USERNAME", "").strip() or getpass.getuser()
    return f"{domain}\\{user}" if domain and "\\" not in user else user


def _apply_acl(path: Path, *, directory: bool) -> None:
    """Retire l'héritage et ne laisse que SYSTEM, Administrateurs et l'utilisateur du poste.

    ProgramData est lisible par « Users » par défaut. La clé secrète y serait alors lisible par
    n'importe quel compte Windows, qui pourrait forger des jetons d'administration.
    """
    inheritance = "(OI)(CI)F" if directory else "F"
    arguments = [
        "icacls",
        str(path),
        "/inheritance:r",
        "/grant:r",
        "*S-1-5-18:" + inheritance,  # SYSTEM
        "*S-1-5-32-544:" + inheritance,  # Administrateurs
        _current_windows_user() + ":" + inheritance,
    ]
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    outcome = subprocess.run(arguments, capture_output=True, text=True, creationflags=flags, check=False)
    if outcome.returncode != 0:
        logging.getLogger(__name__).warning(
            "ACL non appliquée à %s : %s", path, (outcome.stderr or outcome.stdout).strip()[:300]
        )


def harden_permissions() -> None:
    """Protège le dossier de données du serveur local, une seule fois par processus."""
    global _ACL_HARDENED
    if _ACL_HARDENED or os.name != "nt" or os.environ.get("NETPHARMA_SKIP_ACL"):
        return
    _ACL_HARDENED = True
    root = data_root()
    if not root.is_dir():
        return
    try:
        _apply_acl(root, directory=True)
        # Les fichiers déjà présents (mise à jour d'une version antérieure) ne bénéficient pas
        # forcément de la nouvelle ACL du dossier : la base et la clé sont protégées une à une.
        for candidate in (
            secret_file(),
            db_path(),
            db_path().with_name(db_path().name + "-wal"),
            db_path().with_name(db_path().name + "-shm"),
        ):
            if candidate.is_file():
                _apply_acl(candidate, directory=False)
    except OSError as failure:
        logging.getLogger(__name__).warning("Protection ACL du dossier de données impossible : %s", failure)

