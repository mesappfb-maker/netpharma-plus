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
    path("requisitions/suggestions/", views.RequisitionView.as_view(), name="requisition-suggestions"),
    path("requisitions/requests/", views.StockRequestView.as_view(), name="requisition-requests"),
    path("", include(router.urls)),
]
