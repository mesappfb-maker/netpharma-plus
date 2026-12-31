from django.urls import path

from reports import views

urlpatterns = [
    path("reports/mensuel/", views.MonthlyReportView.as_view(), name="monthly-report"),
    path("reports/journalier/", views.DailyReportView.as_view(), name="daily-report"),
    path("reports/mensuel/pdf/", views.MonthlyReportPdfView.as_view(), name="monthly-report-pdf"),
    path("reports/mensuel/xlsx/", views.MonthlyReportXlsxView.as_view(), name="monthly-report-xlsx"),
]
