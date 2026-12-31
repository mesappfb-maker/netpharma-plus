from django.urls import include, path
from rest_framework.routers import SimpleRouter

from accounts import views

router = SimpleRouter()
router.register("users", views.UserViewSet, basename="user")
router.register("roles", views.RoleViewSet, basename="role")
router.register("login-logs", views.LoginLogViewSet, basename="login-log")

auth_patterns = [
    path("auth/login/", views.LoginView.as_view(), name="auth-login"),
    path("auth/refresh/", views.RefreshView.as_view(), name="auth-refresh"),
    path("auth/login-pin/", views.PinLoginView.as_view(), name="auth-pin-login"),
    path("auth/pin-operators/", views.PinOperatorView.as_view(), name="auth-pin-operators"),
    path("auth/logout/", views.LogoutView.as_view(), name="auth-logout"),
    path("auth/me/", views.MeView.as_view(), name="auth-me"),
    path("auth/branches/", views.BranchListView.as_view(), name="auth-branches"),
    path("auth/switch-branch/", views.SwitchBranchView.as_view(), name="auth-switch-branch"),
    path("auth/password/forgot/", views.ForgotPasswordView.as_view(), name="auth-forgot-password"),
    path("auth/password/reset/", views.ResetPasswordView.as_view(), name="auth-reset-password"),
    path("auth/password/reset-pin/", views.PinResetPasswordView.as_view(), name="auth-reset-password-pin"),
    path("auth/password/change/", views.ChangePasswordView.as_view(), name="auth-change-password"),
    path("auth/confirm-password/", views.ConfirmPasswordView.as_view(), name="auth-confirm-password"),
    path("auth/permissions/", views.PermissionCatalogView.as_view(), name="auth-permissions"),
]

urlpatterns = [
    path("", include(auth_patterns)),
    path("", include(router.urls)),
]
