from django.urls import path
from rest_framework.routers import SimpleRouter

from sales import online_orders as online_views
from sales import site_liaison_views
from sales import views

router = SimpleRouter()
router.register("sales", views.SaleViewSet, basename="sale")
router.register("promotions", views.PromotionViewSet, basename="promotion")
router.register("sales-returns", views.ReturnViewSet, basename="sale-return")
router.register("pending-baskets", views.PendingBasketViewSet, basename="pending-basket")
router.register("proformas", views.ProformaViewSet, basename="proforma")
router.register("payments", views.PaymentViewSet, basename="payment")
router.register("online-orders", online_views.OnlineOrderViewSet, basename="online-order")

urlpatterns = [
    *router.urls,
    path("sales/verify/<str:token>/", views.VerifySaleView.as_view(), name="sale-verify"),
    path("discount-approvals/", views.DiscountApprovalView.as_view(), name="discount-approval"),
    path("pos-rules/", views.PosRulesView.as_view(), name="pos-rules"),
    # Commandes en ligne branchées sur le site Bella (SITE OFFICINE, API /api/liaison/*).
    path("site-requests/", site_liaison_views.SiteRequestListView.as_view(), name="site-request-list"),
    path("site-requests/settings/", site_liaison_views.SiteLiaisonSettingsView.as_view(), name="site-request-settings"),
    path("site-requests/<str:request_id>/reply/", site_liaison_views.SiteRequestReplyView.as_view(), name="site-request-reply"),
    path(
        "site-requests/<str:request_id>/prescription/",
        site_liaison_views.SiteRequestPrescriptionView.as_view(),
        name="site-request-prescription",
    ),
    # Vitrine client publique : seule cette arborescence est exemptée du verrou de licence.
    path("public/storefront/<slug:slug>/", online_views.PublicStorefrontView.as_view(), name="public-storefront"),
    path("public/storefront/<slug:slug>/catalog/", online_views.PublicCatalogView.as_view(), name="public-storefront-catalog"),
    path("public/storefront/<slug:slug>/logo/", online_views.PublicLogoView.as_view(), name="public-storefront-logo"),
    path(
        "public/storefront/<slug:slug>/products/<int:variant_id>/image/",
        online_views.PublicProductImageView.as_view(),
        name="public-storefront-product-image",
    ),
    path("public/storefront/<slug:slug>/orders/", online_views.PublicOrderCreateView.as_view(), name="public-storefront-order"),
    path(
        "public/storefront/<slug:slug>/orders/<str:token>/",
        online_views.PublicOrderTrackView.as_view(),
        name="public-storefront-order-track",
    ),
]
