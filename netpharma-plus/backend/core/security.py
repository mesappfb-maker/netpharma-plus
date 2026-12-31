"""En-têtes de sécurité communs à l'API, à l'interface servie et aux fichiers.

Le profil local n'a pas de reverse proxy pour poser ces en-têtes, et le profil de production
ne doit pas en dépendre uniquement : le serveur les ajoute lui-même. La CSP distingue deux
familles de réponses :

* une réponse JSON ou un fichier n'a besoin d'aucune ressource : tout est interdit ;
* une page HTML (interface gérant) ne charge que des scripts du même site ;
* seule la documentation OpenAPI (Swagger UI, activée à la demande) reçoit une CSP tolérant
  son script d'initialisation en ligne.

Aucun `unsafe-eval` n'est accordé. `style-src 'unsafe-inline'` reste nécessaire aux styles
calculés de React et aux quelques attributs `style=` de l'admin Django.
"""

from __future__ import annotations

from django.conf import settings

API_CSP = (
    "default-src 'none'; "
    "base-uri 'none'; "
    "form-action 'none'; "
    "frame-ancestors 'none'; "
    "sandbox"
)

HTML_CSP = (
    "default-src 'self'; "
    "script-src 'self'; "
    "style-src 'self' 'unsafe-inline'; "
    "img-src 'self' data: blob: http: https:; "
    "font-src 'self' data:; "
    "connect-src 'self' http: https:; "
    "manifest-src 'self'; "
    "worker-src 'self' blob:; "
    "frame-ancestors 'none'; "
    "base-uri 'self'; "
    "form-action 'self'"
)

# Swagger UI (drf-spectacular) embarque un script d'initialisation en ligne : cette variante
# n'est appliquée qu'à /api/docs/, uniquement quand la documentation est activée.
SWAGGER_CSP = HTML_CSP.replace("script-src 'self';", "script-src 'self' 'unsafe-inline';")

PERMISSIONS_POLICY = "camera=(), microphone=(), geolocation=(), payment=()"


class SecurityHeadersMiddleware:
    """Complète les en-têtes de Django, sans écraser un choix déjà posé par une vue."""

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        response = self.get_response(request)

        if not response.has_header("Referrer-Policy"):
            response["Referrer-Policy"] = "no-referrer"
        if not response.has_header("Permissions-Policy"):
            response["Permissions-Policy"] = PERMISSIONS_POLICY
        if not response.has_header("Cross-Origin-Opener-Policy"):
            response["Cross-Origin-Opener-Policy"] = "same-origin"
        if not response.has_header("X-Permitted-Cross-Domain-Policies"):
            response["X-Permitted-Cross-Domain-Policies"] = "none"
        if not response.has_header("X-Content-Type-Options"):
            response["X-Content-Type-Options"] = "nosniff"
        if not response.has_header("X-Frame-Options"):
            response["X-Frame-Options"] = "DENY"

        content_type = response.get("Content-Type", "")
        if content_type.lower().startswith("text/html"):
            is_swagger = request.path.startswith("/api/docs/") and bool(getattr(settings, "ENABLE_API_DOCS", False))
            csp = SWAGGER_CSP if is_swagger else HTML_CSP
        else:
            csp = API_CSP
        if not response.has_header("Content-Security-Policy"):
            response["Content-Security-Policy"] = csp

        # Les réponses d'API peuvent contenir des noms de clients, des montants ou des jetons :
        # aucun cache intermédiaire (navigateur, proxy de boutique) ne doit les conserver.
        if request.path.startswith("/api/") and not response.has_header("Cache-Control"):
            response["Cache-Control"] = "no-store"

        return response
