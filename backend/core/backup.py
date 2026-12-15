"""Sauvegardes de l'installation locale : une archive, pas un simple copier-coller du fichier.

Un commerce qui perd sa base perd ses ventes. L'archive contient le fichier SQLite et le dossier
media (logo, photos produits) : les deux seuls éléments que le client ne peut pas reconstituer.
Le serveur en déclenche une au démarrage si aucune n'a été faite dans la journée, et le gérant
peut en forcer une — ou en restaurer une — depuis Paramètres.
"""

from __future__ import annotations

import json
import re
import shutil
import sqlite3
import stat
import zipfile
from datetime import datetime
from pathlib import Path, PurePosixPath

from django.db import connection

from core import local_paths

PREFIX = "sauvegarde-"
KEEP = 30
SQLITE_HEADER = b"SQLite format 3\x00"
# Une archive restaurée vient d'une clé USB ou d'un dossier partagé : une bombe ZIP ne doit pas
# remplir le disque du poste avant qu'on ait pu refuser l'opération.
MAX_RESTORE_BYTES = 8 * 1024**3
NAME_RE = re.compile(
    r"^sauvegarde-[0-9]{4}-[0-9]{2}-[0-9]{2}-[0-9]{2}h[0-9]{2}(-[0-9]{2}s)?(-[a-z-]+)?\.zip$"
)


def backups_dir() -> Path:
    return local_paths.ensure_dirs()["backups"]


def archive_path(name: str) -> Path:
    """Nom fourni par l'appelant → chemin du dossier sauvegardes, sans évasion possible."""
    if not NAME_RE.match(name or ""):
        raise ValueError("Nom de sauvegarde inconnu.")
    path = backups_dir() / name
    if not path.is_file():
        raise ValueError("Nom de sauvegarde inconnu.")
    return path


def describe(path: Path) -> dict:
    return {
        "name": path.name,
        "size_kb": max(1, round(path.stat().st_size / 1024)),
        # L'horloge de la machine : c'est elle que l'installeur note dans le nom de l'archive.
        "created_at": datetime.fromtimestamp(path.stat().st_mtime).isoformat(timespec="seconds"),
    }


def create(kind: str = "auto") -> dict:
    db = local_paths.db_path()
    if not db.is_file():
        raise FileNotFoundError("Aucune base à sauvegarder sur ce poste.")
    # `datetime.now()` et non l'heure UTC du serveur : le gérant choisit une archive d'après son
    # propre horloge, et le nom doit correspondre à la date affichée sous ses yeux dans Paramètres.
    stamp = datetime.now().strftime("%Y-%m-%d-%Hh%M")
    suffix = "" if kind == "auto" else f"-{re.sub(r'[^a-z-]', '-', kind.lower())}"
    target = backups_dir() / f"{PREFIX}{stamp}{suffix}.zip"
    if target.exists():
        # Deux sauvegardes dans la même minute — le gérant qui se trompe d'archive puis corrige :
        # l'archive de sécurité ne doit pas effacer la précédente.
        target = backups_dir() / f"{PREFIX}{stamp}-{datetime.now().second:02d}s{suffix}.zip"
    media = local_paths.ensure_dirs()["media"]
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as archive:
        # `backup()` fige la base pendant que le serveur sert encore des requêtes ; copier le
        # fichier SQLite en cours d'écriture produirait une archive inutilisable.
        source = sqlite3.connect(str(db))
        staging = target.with_suffix(".staging.db")
        destination = sqlite3.connect(str(staging))
        with destination:
            source.backup(destination)
        destination.close()
        source.close()
        archive.write(staging, db.name)
        staging.unlink()
        if media.is_dir():
            for file in sorted(media.rglob("*")):
                if file.is_file():
                    archive.write(file, f"media/{file.relative_to(media).as_posix()}")
        archive.writestr(
            "manifest.json",
            json.dumps(
                {
                    "created_at": datetime.now().astimezone().isoformat(timespec="seconds"),
                    "kind": kind,
                    "product": "netpharma",
                },
                ensure_ascii=False,
            ),
        )
    prune()
    return describe(target)


def listing() -> list[dict]:
    return [describe(p) for p in sorted(backups_dir().glob(f"{PREFIX}*.zip"), reverse=True)]


def prune(keep: int = KEEP) -> None:
    for path in sorted(backups_dir().glob(f"{PREFIX}*.zip"), reverse=True)[keep:]:
        path.unlink(missing_ok=True)


def maintain() -> dict | None:
    """Au moins une sauvegarde par jour : appelée par le lanceur à chaque démarrage."""
    today = datetime.now().strftime("%Y-%m-%d")
    if any(p.name.startswith(f"{PREFIX}{today}") for p in backups_dir().glob(f"{PREFIX}*.zip")):
        return None
    return create("auto")


def _db_member(archive: zipfile.ZipFile) -> str:
    """Nom du fichier SQLite dans l'archive — les sauvegardes d'avant le rebranding restent lisibles."""
    names = set(archive.namelist())
    for candidate in (local_paths.db_path().name, "netpharma.db", "multicommerce.db"):
        if candidate in names:
            return candidate
    raise FileNotFoundError("L'archive ne contient pas de base de données.")


def _media_target(media: Path, member: str) -> Path:
    """Chemin media sûr : ni `..`, ni chemin absolu, ni lettre de lecteur Windows."""
    relative = member[len("media/") :].replace("\\", "/")
    parts = PurePosixPath(relative).parts
    if not parts or any(part in {"", ".", ".."} or ":" in part or "\x00" in part for part in parts):
        raise ValueError("L'archive contient un chemin de média invalide.")
    root = media.resolve()
    target = (root / Path(*parts)).resolve()
    if target != root and root not in target.parents:
        raise ValueError("L'archive contient un chemin de média hors du dossier prévu.")
    return target


def _validate_archive(archive: zipfile.ZipFile) -> None:
    total = 0
    for info in archive.infolist():
        total += max(0, info.file_size)
        if total > MAX_RESTORE_BYTES:
            raise ValueError("Archive trop volumineuse pour être restaurée sur ce poste.")
        if member_is_symlink(info):
            raise ValueError("L'archive contient un lien symbolique : restauration refusée.")


def member_is_symlink(info: zipfile.ZipInfo) -> bool:
    """Zip stocke le mode Unix dans les 16 bits hauts : un lien ne doit jamais être écrit."""
    return stat.S_ISLNK((info.external_attr >> 16) & 0xFFFF)


def restore(name: str) -> dict:
    """Écrase la base du poste par l'archive choisie, après en avoir gardé un témoin."""
    path = archive_path(name)
    before = create("avant-restauration")
    db = local_paths.db_path()
    media = local_paths.ensure_dirs()["media"]
    staging = db.with_suffix(".restore.db")
    try:
        with zipfile.ZipFile(path) as archive:
            _validate_archive(archive)
            # Tous les chemins sont vérifiés avant de toucher à la base : une archive piégée ne
            # doit pas laisser le poste à moitié restauré.
            media_members = [
                (info, _media_target(media, info.filename))
                for info in archive.infolist()
                if info.filename.startswith("media/") and not info.is_dir()
            ]
            with archive.open(_db_member(archive)) as source, open(staging, "wb") as sink:
                shutil.copyfileobj(source, sink)
            _verify_sqlite(staging)
            replace_base(staging, db)
            for info, target in media_members:
                target.parent.mkdir(parents=True, exist_ok=True)
                with archive.open(info) as source, open(target, "wb") as sink:
                    shutil.copyfileobj(source, sink)
    finally:
        staging.unlink(missing_ok=True)
    return {"restored": describe(path), "previous": before}


def _verify_sqlite(path: Path) -> None:
    """Refuse un fichier qui n'est pas une base SQLite saine : l'archive ne doit pas être un prétexte."""
    with open(path, "rb") as stream:
        if stream.read(16) != SQLITE_HEADER:
            raise ValueError("Le fichier de base contenu dans l'archive n'est pas une base SQLite.")
    check = sqlite3.connect(str(path))
    try:
        result = check.execute("PRAGMA quick_check").fetchone()
    finally:
        check.close()
    if not result or result[0] != "ok":
        raise ValueError("La base contenue dans l'archive est corrompue : restauration refusée.")


def replace_base(staging: Path, db: Path) -> None:
    """La base en place est remplacée table par table par celle de l'archive, serveur debout.

    Écraser le fichier posé sur disque ne marche pas sur Windows : le serveur tient ses annexes
    `-wal` et `-shm` ouvertes et refuse qu'on les supprime. Le passage par `backup()` laisse SQLite
    faire lui-même la bascule, verrouillage compris, sans jamais déplacer un fichier en cours d'usage.
    """
    connection.close()
    incoming = sqlite3.connect(str(staging))
    live = sqlite3.connect(str(db), timeout=30)
    try:
        with live:
            incoming.backup(live)
    finally:
        live.close()
        incoming.close()
