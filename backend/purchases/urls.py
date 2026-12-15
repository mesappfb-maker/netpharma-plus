from django.urls import include, path
from rest_framework.routers import SimpleRouter

from purchases import views

router = SimpleRouter()
router.register("suppliers", views.SupplierViewSet, basename="supplier")
router.register("purchase-orders", views.PurchaseOrderViewSet, basename="purchase-order")

urlpatterns = [
    # L'action littérale passe avant le routeur : « suppliers/import-csv/ » serait sinon
    # pris pour la fiche « import-csv » et répondrait 405 au POST.
    path("suppliers/import-csv/", views.SupplierImportView.as_view(), name="supplier-import-csv"),
    path("", include(router.urls)),
]
