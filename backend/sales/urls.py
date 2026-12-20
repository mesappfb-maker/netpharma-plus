from django.urls import path
from rest_framework.routers import SimpleRouter

from sales import views

router = SimpleRouter()
router.register("sales", views.SaleViewSet, basename="sale")
router.register("promotions", views.PromotionViewSet, basename="promotion")
router.register("sales-returns", views.ReturnViewSet, basename="sale-return")
router.register("pending-baskets", views.PendingBasketViewSet, basename="pending-basket")
router.register("proformas", views.ProformaViewSet, basename="proforma")
router.register("payments", views.PaymentViewSet, basename="payment")

urlpatterns = [
    *router.urls,
    path("sales/verify/<str:token>/", views.VerifySaleView.as_view(), name="sale-verify"),
    path("discount-approvals/", views.DiscountApprovalView.as_view(), name="discount-approval"),
    path("pos-rules/", views.PosRulesView.as_view(), name="pos-rules"),
]
