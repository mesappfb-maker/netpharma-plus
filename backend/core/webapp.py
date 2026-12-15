"""Interface gérant servie par le serveur local (réseau de la pharmacie ou VPN privé).

Le même bundle React est utilisé par la caisse Windows et par un navigateur distant. Il est
construit séparément (`npm run build:web`) avec une API relative — sinon un téléphone ouvrirait
l'API de son propre appareil au lieu de celle de la pharmacie. Le routeur du frontend est un
HashRouter : toutes les routes visibles sont donc sous `/`, mais les fichiers de `assets/`
doivent être servis tels quels.
"""

from __future__ import annotations

import sys
from pathlib import Path

from django.conf import settings
from django.http import Http404
from django.views.static import serve


def web_root() -> Path | None:
    """Dossier du build web, ou None si l'installation ne l'a pas embarqué."""
    configured = str(getattr(settings, "WEB_APP_DIR", "") or "").strip()
    if configured:
        candidate = Path(configured)
    elif getattr(sys, "frozen", False):
        candidate = Path(sys.executable).resolve().parent / "web"
    else:
        candidate = Path(settings.BASE_DIR).parent / "frontend" / "dist-web"
    return candidate if (candidate / "index.html").is_file() else None


def web_app(request, path: str = ""):
    """Sert un fichier du build, sinon `index.html` (routes du HashRouter)."""
    if not getattr(settings, "SERVE_WEB_APP", False):
        raise Http404
    if request.method not in {"GET", "HEAD"}:
        from django.http import HttpResponseNotAllowed

        return HttpResponseNotAllowed(["GET", "HEAD"])

    root = web_root()
    if root is None:
        raise Http404

    relative = path.lstrip("/") or "index.html"
    try:
        response = serve(request, relative, document_root=str(root))
    except Http404:
        # Un fichier absent (script, icône) doit rester un 404 : renvoyer l'application à sa
        # place masquerait un bundle incomplet derrière une page qui semble fonctionner.
        if "." in Path(relative).name:
            raise
        response = serve(request, "index.html", document_root=str(root))

    if relative.startswith("assets/"):
        response["Cache-Control"] = "public, max-age=31536000, immutable"
    elif relative in {"index.html", "sw.js", "manifest.webmanifest"} or not path:
        response["Cache-Control"] = "no-cache, no-store, must-revalidate"
    return response
