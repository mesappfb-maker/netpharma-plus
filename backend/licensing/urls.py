"""Routes publiques d'activation + console super-admin (montées sous /api/v1/)."""

from django.urls import path

from licensing.views import (
    ActivateView,
    HeartbeatView,
    LicenseAdminView,
    LicenseCompanyListView,
    ResumeView,
)

urlpatterns = [
    path("licensing/activate/", ActivateView.as_view(), name="license-activate"),
    path("licensing/resume/", ResumeView.as_view(), name="license-resume"),
    path("licensing/heartbeat/", HeartbeatView.as_view(), name="license-heartbeat"),
    path("licensing/admin/licenses/", LicenseAdminView.as_view(), name="license-admin"),
    path("licensing/admin/companies/", LicenseCompanyListView.as_view(), name="license-admin-companies"),
]
