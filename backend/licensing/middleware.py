"""Verrou serveur : sans jeton de licence valide, l'API ne sert aucune donnée.

Le poste desktop et le navigateur du réseau envoient le jeton signé remis à l'activation
dans l'en-tête ``X-License-Token``. La signature et la base locale sont revérifiées à chaque
requête : une licence révoquée, expirée ou un poste désactivé coupe l'accès immédiatement.

Seuls le diagnostic (santé), la première configuration et les endpoints d'activation,
de reprise et de renouvellement restent joignables sans jeton — l'activation vérifie elle-même
la clé et le heartbeat vérifie lui-même le jeton.
"""

from django.conf import settings
from django.http import JsonResponse

from licensing import services
from licensing.services import LicenseRefused

EXEMPT_PATHS = frozenset(
    {
        "/api/v1/health/",
        "/api/v1/setup/",
        "/api/v1/licensing/activate/",
        "/api/v1/licensing/resume/",
        "/api/v1/licensing/heartbeat/",
    }
)
# Le site client public (vitrine + commande + suivi par jeton) et la vérification d'un ticket
# scanné au QR ne peuvent pas porter le jeton de licence personnel de la pharmacie. Seuls ces
# préfixes strictement publics sont exemptés ; toute l'API interne reste derrière le verrou.
PUBLIC_EXEMPT_PREFIXES = ("/api/v1/public/storefront/", "/api/v1/sales/verify/")
LICENSE_HEADER = "X-License-Token"
MISSING_MESSAGE = "Cette installation n'est pas activée : saisissez la clé de licence."


class LicenseGateMiddleware:
    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        if not getattr(settings, "LICENSE_GATE_ENABLED", False):
            return self.get_response(request)
        path = request.path
        normalized = path if path.endswith("/") else f"{path}/"
        if path.startswith(PUBLIC_EXEMPT_PREFIXES):
            return self.get_response(request)
        # Les médias (logos, photos produits) sont servis par Django hors /api/ : sans contrôle,
        # une simple URL /media/... livrait les fichiers du commerce sans jeton de licence. Une
        # balise <img> ne porte pas d'en-tête : le jeton signé est accepté en `?t=` pour ce seul
        # préfixe, jamais pour l'API.
        media_prefix = f"/{settings.MEDIA_URL.strip('/')}/"
        if path.startswith(media_prefix):
            token = (request.headers.get(LICENSE_HEADER) or request.GET.get("t") or "").strip()
            if not token:
                return _refuse(MISSING_MESSAGE)
            try:
                services.check_token(token)
            except LicenseRefused as refusal:
                return _refuse(str(refusal.detail))
            return self.get_response(request)
        # Le préflight CORS (OPTIONS) ne porte ni jeton ni données : il doit passer pour que
        # le webview Tauri puisse ensuite envoyer l'en-tête de licence.
        if not path.startswith("/api/") or request.method == "OPTIONS" or normalized in EXEMPT_PATHS:
            return self.get_response(request)
        token = (request.headers.get(LICENSE_HEADER) or "").strip()
        if not token:
            return _refuse(MISSING_MESSAGE)
        try:
            request.license_activation = services.check_token(token)
        except LicenseRefused as refusal:
            return _refuse(str(refusal.detail))
        return self.get_response(request)


def _refuse(message):
    return JsonResponse(
        {
            "error": {
                "code": "license_required",
                "message": message,
                "details": [{"field": "", "message": message}],
            }
        },
        status=403,
    )
