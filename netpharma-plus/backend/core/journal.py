"""Journal sur disque de la file hors-ligne : l'IndexedDB du navigateur reste un tampon.

Une vente en file n'existe que dans le stockage du navigateur, et ce stockage peut être vidé par
un outil de nettoyage, un changement de poste ou une réinstallation du client. Le serveur local
garde donc une copie de chaque écriture en attente dans ``<données>/outbox/`` et la supprime quand
le poste confirme qu'elle a été appliquée. La file n'est plus l'archive : l'archive, c'est la base.
"""

from __future__ import annotations

import json
import os
import re
import tempfile
from pathlib import Path

from django.utils import timezone

from core import local_paths

KEY_RE = re.compile(r"^[A-Za-z0-9_-]{8,64}$")
MAX_BYTES = 200_000
# Le journal est sur le disque du serveur : sans plafond global, un poste compromis ou une file
# qui ne se vide jamais remplirait le disque de la pharmacie. Au-delà, on refuse les nouvelles
# écritures tant que le gérant n'a pas fait valider ou purger la file.
MAX_ENTRIES = 2000
MAX_TOTAL_BYTES = 100 * 1024 * 1024


def _file(key: str) -> Path:
    if not KEY_RE.match(key or ""):
        raise ValueError("Clé d’idempotence invalide.")
    return local_paths.outbox_dir() / f"{key}.json"


def write(entry: dict) -> dict:
    key = str(entry.get("dedupe_key", ""))
    path = _file(key)
    record = {
        "dedupe_key": key,
        "method": str(entry.get("method", "POST"))[:8],
        "path": str(entry.get("path", ""))[:200],
        "label": str(entry.get("label", ""))[:120],
        "branch_id": entry.get("branch_id"),
        "queued_at": entry.get("queued_at") or timezone.localtime().isoformat(),
        "body": entry.get("body"),
        "written_at": timezone.localtime().isoformat(),
    }
    payload = json.dumps(record, ensure_ascii=False)
    raw = payload.encode()
    if len(raw) > MAX_BYTES:
        raise ValueError("Écriture trop volumineuse pour le journal.")
    # Écriture atomique : un arrêt brutal ne doit jamais laisser un JSON tronqué qui
    # ferait passer la vente hors-ligne pour corrompue au redémarrage.
    # Un même identifiant de clé ne doit jamais écraser l'écriture en attente d'une autre
    # branche : la file est un secours après nettoyage du navigateur, la perdre serait une
    # perte de vente hors-ligne.
    existing = read(key)
    if existing is not None and existing.get("branch_id") != record["branch_id"]:
        raise ValueError("Cette clé d'écriture est déjà utilisée par une autre branche.")
    if existing is None and (
        pending_count() >= MAX_ENTRIES or used_bytes() + len(raw) > MAX_TOTAL_BYTES
    ):
        raise ValueError(
            "Journal hors-ligne plein : faites valider les écritures en attente avant de continuer."
        )
    target_dir = path.parent
    fd, tmp_name = tempfile.mkstemp(prefix=f".{key}.", suffix=".tmp", dir=str(target_dir))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(payload)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp_name, path)
    except BaseException:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise
    return summarize(record)


def summarize(record: dict) -> dict:
    return {
        "dedupe_key": record["dedupe_key"],
        "method": record["method"],
        "path": record["path"],
        "label": record["label"],
        "branch_id": record["branch_id"],
        "queued_at": record["queued_at"],
        "body": record["body"],
    }


def drop(key: str) -> None:
    _file(key).unlink(missing_ok=True)


def read(key: str) -> dict | None:
    """Enregistrement complet d'une écriture, pour vérifier son périmètre avant de la retirer."""
    try:
        return json.loads(_file(key).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def listing(branch_ids: set[int] | None = None) -> list[dict]:
    """Écritures en attente, limitées aux branches autorisées quand l'appelant n'est pas global.

    Le journal peut contenir une vente, un retour ou un mouvement de stock d'une autre pharmacie
    du groupe : un caissier ne doit voir que sa branche, jamais le chiffre d'affaires d'à côté.
    """
    records = []
    for path in sorted(local_paths.outbox_dir().glob("*.json")):
        try:
            record = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if branch_ids is not None and record.get("branch_id") not in branch_ids:
            continue
        records.append(summarize(record))
    records.sort(key=lambda r: str(r.get("queued_at") or ""))
    return records


def pending_count() -> int:
    return len(list(local_paths.outbox_dir().glob("*.json")))


def used_bytes() -> int:
    total = 0
    for path in local_paths.outbox_dir().glob("*.json"):
        try:
            total += path.stat().st_size
        except OSError:
            continue
    return total
