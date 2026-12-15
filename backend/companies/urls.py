from rest_framework.routers import SimpleRouter

from companies import views

router = SimpleRouter()
router.register("companies", views.CompanyViewSet, basename="company")
router.register("tax-templates", views.TaxTemplateViewSet, basename="tax-template")

urlpatterns = router.urls
