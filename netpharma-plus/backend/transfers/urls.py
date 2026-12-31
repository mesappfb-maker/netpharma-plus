from rest_framework.routers import SimpleRouter

from transfers import views

router = SimpleRouter()
router.register("transfers", views.StockTransferViewSet, basename="stock-transfer")
router.register("transfer-availability", views.TransferAvailabilityView, basename="transfer-availability")

urlpatterns = router.urls
