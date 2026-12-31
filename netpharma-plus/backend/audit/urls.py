from django.urls import include, path
from rest_framework.routers import SimpleRouter

from audit import views

router = SimpleRouter()
router.register("audit-logs", views.AuditLogViewSet, basename="audit-log")

urlpatterns = [
    path("", include(router.urls)),
    path("audit-actions/", views.AuditActionListView.as_view(), name="audit-actions"),
]
