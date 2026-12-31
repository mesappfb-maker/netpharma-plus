from django.urls import include, path
from rest_framework.routers import SimpleRouter

from products import views

router = SimpleRouter()
router.register("categories", views.CategoryViewSet, basename="category")
router.register("product-attributes", views.ProductAttributeViewSet, basename="product-attribute")
router.register("products", views.ProductViewSet, basename="product")
router.register("product-documents", views.ProductDocumentViewSet, basename="product-document")
router.register("variants", views.VariantViewSet, basename="variant")

urlpatterns = [
    # Les actions littérales passent AVANT le routeur : « products/import-csv/ » correspondrait
    # aussi à products/<pk>/ du routeur, qui répond 405 à un POST et rend l'import inutilisable.
    path("products/import-csv/", views.ProductImportView.as_view(), name="product-import-csv"),
    path("products/<int:pk>/generate-variants/", views.GenerateVariantsView.as_view(), name="product-generate-variants"),
    # Catalogue de référence embarqué : recherche, filtres, compteurs et import sans doublon.
    path("reference-catalog/", views.ReferenceCatalogView.as_view(), name="reference-catalog"),
    path("", include(router.urls)),
]
