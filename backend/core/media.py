"""Service des médias : seuls les visuels publics passent par /media/.

Les justificatifs de dépense et pièces du dossier produit sont des données privées : ils ne
doivent jamais être lisibles par une simple URL /media/... (même avec un jeton de licence
partagé). Ils restent stockés dans MEDIA_ROOT pour la sauvegarde, mais sont servis uniquement
par les endpoints API authentifiés et bornés au périmètre de l'utilisateur.
"""

from __future__ import annotations

import posixpath

from django.conf import settings
from django.http import Http404
from django.views.static import serve

PRIVATE_MEDIA_PREFIXES = ("depenses/", "produits/documents/", "private/")


def serve_media(request, path: str):
    """Sert un média public ; refuse les préfixes privés (casse, séparateurs et `..` compris)."""
    raw = (path or "").replace("\\", "/")
    normalized = posixpath.normpath(raw).lstrip("/").lower()
    if normalized == "." or normalized.startswith("../") or "/../" in f"/{normalized}/":
        raise Http404
    if any(normalized.startswith(prefix) for prefix in PRIVATE_MEDIA_PREFIXES):
        raise Http404
    return serve(request, path, document_root=str(settings.MEDIA_ROOT))
