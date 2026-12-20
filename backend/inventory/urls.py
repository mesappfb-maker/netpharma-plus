from django.urls import include, path
from rest_framework.routers import SimpleRouter

from inventory import views

router = SimpleRouter()
router.register("stocks", views.StockViewSet, basename="stock")
router.register("lots", views.LotViewSet, basename="lot")
router.register("stock-movements", views.StockMovementViewSet, basename="stock-movement")
router.register("stock-snapshots", views.StockSnapshotViewSet, basename="stock-snapshot")
router.register("stock-counts", views.StockCountViewSet, basename="stock-count")

urlpatterns = [
    path("", include(router.urls)),
    path("stock/initial/", views.StockInitialView.as_view(), name="stock-initial"),
]
