from django.urls import include, path
from rest_framework.routers import SimpleRouter

from customers import views

router = SimpleRouter()
router.register("customers", views.CustomerViewSet, basename="customer")
router.register("credit-movements", views.CreditMovementViewSet, basename="credit-movement")
router.register("loyalty-entries", views.LoyaltyEntryViewSet, basename="loyalty-entry")

urlpatterns = [
    # L'action littérale passe avant le routeur : « customers/import-csv/ » serait sinon
    # pris pour la fiche « import-csv » et répondrait 405 au POST.
    path("customers/import-csv/", views.CustomerImportView.as_view(), name="customer-import-csv"),
    path("", include(router.urls)),
]
