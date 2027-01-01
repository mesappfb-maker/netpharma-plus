"""URL map: /api/v1/ is the supported API surface; the manager UI is optional.

Les docs OpenAPI, l'admin Django et l'interface gérant ne sont pas des surfaces par défaut :
elles ne s'ouvrent que si le profil ou l'exploitant le demande explicitement.
"""

import re

from django.conf import settings
from django.contrib import admin
from django.urls import include, path, re_path
from django.views.static import serve
from drf_spectacular.views import SpectacularAPIView, SpectacularSwaggerView

from core import media as core_media
from core import webapp
from core.views import HealthView

api_v1 = [
    path("", include("accounts.urls")),
    path("", include("companies.urls")),
    path("", include("branches.urls")),
    path("", include("products.urls")),
    path("", include("inventory.urls")),
    path("", include("transfers.urls")),
    path("", include("purchases.urls")),
    path("", include("cash.urls")),
    path("", include("customers.urls")),
    path("", include("sales.urls")),
    path("", include("licensing.urls")),
    path("", include("reports.urls")),
    path("", include("audit.urls")),
    path("", include("core.urls")),
]

urlpatterns = [
    # Alias racine pour les sondes de supervision (certaines interrogent /health sans préfixe).
    path("health", HealthView.as_view()),
    path("health/", HealthView.as_view()),
    path("api/v1/", include((api_v1, "api-v1"))),
    # Médias : le serveur local n'a pas de nginx, et le proxy de production peut transmettre
    # /media/ à Django. `serve` refuse toute évasion hors du dossier racine.
    re_path(
        rf"^{re.escape(settings.MEDIA_URL.strip('/'))}/(?P<path>.*)$",
        core_media.serve_media,
        name="media",
    ),
]

if settings.ENABLE_API_DOCS:
    urlpatterns += [
        path("api/schema/", SpectacularAPIView.as_view(), name="schema"),
        path("api/docs/", SpectacularSwaggerView.as_view(url_name="schema"), name="swagger-ui"),
    ]

if settings.ENABLE_ADMIN:
    urlpatterns.append(path(f"{settings.ADMIN_PATH}/", admin.site.urls))

urlpatterns.append(
    # Le préfixe API reste hors du catch-all : une route inconnue doit répondre 404, jamais
    # une page HTML que le client prendrait pour une réponse JSON.
    re_path(
        r"^(?!api(?:/|$)|admin(?:/|$)|media(?:/|$)|static(?:/|$)|health(?:/|$))(?P<path>.*)$",
        webapp.web_app,
        name="web-app",
    ),
)

admin.site.site_header = "NetPharma+ — Administration"
admin.site.site_title = "NetPharma+"
