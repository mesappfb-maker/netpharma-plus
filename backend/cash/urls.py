from rest_framework.routers import SimpleRouter

from cash import views

router = SimpleRouter()
router.register("cash-registers", views.CashRegisterViewSet, basename="cash-register")
router.register("cash-sessions", views.CashSessionViewSet, basename="cash-session")
router.register("cash-movements", views.CashMovementViewSet, basename="cash-movement")
router.register("expenses", views.ExpenseViewSet, basename="expense")

urlpatterns = router.urls
