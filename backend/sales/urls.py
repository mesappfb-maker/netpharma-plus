from django.urls import path
from rest_framework.routers import SimpleRouter

from sales import views

router = SimpleRouter()
router.register("sales", views.SaleViewSet, basename="sale")
router.register("sales-returns", views.ReturnViewSet, basename="sale-return")
router.register("pending-baskets", views.PendingBasketViewSet, basename="pending-basket")
router.register("payments", views.PaymentViewSet, basename="payment")

urlpatterns = [
    *router.urls,
    path("discount-approvals/", views.DiscountApprovalView.as_view(), name="discount-approval"),
    path("pos-rules/", views.PosRulesView.as_view(), name="pos-rules"),
]
