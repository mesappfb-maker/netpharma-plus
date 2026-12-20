from django.urls import include, path
from rest_framework.routers import SimpleRouter

from core import views

router = SimpleRouter()
router.register("currencies", views.CurrencyViewSet, basename="currency")
router.register("exchange-rates", views.ExchangeRateViewSet, basename="exchange-rate")
router.register("system-settings", views.SystemSettingViewSet, basename="system-setting")
router.register("notifications", views.NotificationViewSet, basename="notification")

urlpatterns = [
    path("", include(router.urls)),
    path("health/", views.HealthView.as_view(), name="health"),
    path("setup/", views.SetupView.as_view(), name="setup"),
    path("modules/", views.ModuleCatalogView.as_view(), name="modules"),
    path("dashboard/summary/", views.DashboardSummaryView.as_view(), name="dashboard-summary"),
    path("outbox/journal/", views.OutboxJournalView.as_view(), name="outbox-journal"),
    path("outbox/journal/<str:key>/", views.OutboxJournalItemView.as_view(), name="outbox-journal-item"),
    path("backups/", views.BackupListView.as_view(), name="backups"),
    path("local-server/network/", views.LocalNetworkView.as_view(), name="local-network"),
    path("local-server/remote-access/", views.RemoteAccessView.as_view(), name="remote-access"),
    path("updates/", views.UpdateView.as_view(), name="updates"),
    path("ecommerce/", views.EcommerceView.as_view(), name="ecommerce"),
    path("backups/<str:name>/", views.BackupDetailView.as_view(), name="backup-file"),
    path("backups/<str:name>/restore/", views.BackupRestoreView.as_view(), name="backup-restore"),
]
