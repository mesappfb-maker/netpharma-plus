"""Authentication endpoints and user / role management."""

import logging
from collections.abc import Mapping
from urllib.parse import urlencode

from django.conf import settings
from django.contrib.auth import update_session_auth_hash
from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import ValidationError as DjangoValidationError
from django.core.mail import send_mail
from django.db import transaction
from django.db.models import Q
from django.utils import timezone
from rest_framework import status, viewsets
from rest_framework.decorators import action, throttle_scope
from rest_framework.exceptions import ValidationError as DRFValidationError
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView
from rest_framework_simplejwt.exceptions import TokenError
from rest_framework_simplejwt.tokens import RefreshToken
from rest_framework_simplejwt.views import TokenRefreshView

from accounts.models import DEFAULT_ROLE_PERMISSIONS, LoginLog, Role, User, generate_temporary_password
from branches.models import Branch
from accounts.serializers import (
    BranchBriefSerializer,
    LoginLogSerializer,
    LoginSerializer,
    PasswordChangeSerializer,
    PasswordResetConfirmSerializer,
    PasswordResetRequestSerializer,
    PinLoginSerializer,
    PinPasswordResetSerializer,
    RoleSerializer,
    SystemRoleImportSerializer,
    UserCreateSerializer,
    UserSerializer,
    UserSessionSerializer,
    UserUpdateSerializer,
)
from audit.services import record_audit
from core import permission_codes as pc
from core.branch_scope import get_allowed_branch_ids, get_allowed_company_ids
from core.exceptions import BusinessRuleViolation, InsufficientPermissions
from core.mixins import AuditedModelMixin
from core.net_guard import is_loopback_host
from core.pagination import DefaultPagination
from core.permissions import IsActiveUser, IsSuperAdmin, RolePermission, ScopedDataAccess

logger = logging.getLogger(__name__)


def session_payload(user):
    return {
        "user": UserSessionSerializer(user).data,
        "requires_branch_selection": user.default_branch_id is None
        and user.branches.filter(is_active=True).exists(),
    }


@throttle_scope("login")
class LoginView(APIView):
    """Password login: returns a JWT pair plus the session description."""

    permission_classes = [AllowAny]

    def post(self, request):
        serializer = LoginSerializer(data=request.data, context={"request": request})
        serializer.is_valid(raise_exception=True)
        tokens = serializer.issue_tokens()
        user = serializer.user
        LoginLog.objects.create(
            user=user,
            identifier=serializer.validated_data["identifier"],
            method="password",
            success=True,
            ip_address=request.META.get("REMOTE_ADDR"),
            user_agent=request.META.get("HTTP_USER_AGENT", "")[:255],
        )
        record_audit(action="login", request=request, user=user, model_name="User", object_id=user.pk)
        return Response({**tokens, **session_payload(user)})


class RefreshView(TokenRefreshView):
    """Un jeton de rafraîchissement peut désigner un compte absent de la base courante : le poste a
    été branché sur une autre installation ou la base a été réinitialisée. simplejwt laisse alors
    monter un ``User.DoesNotExist`` en 500 ; la caisse a besoin d'un 401 pour redemander la connexion.
    """

    def post(self, request, *args, **kwargs):
        try:
            return super().post(request, *args, **kwargs)
        except User.DoesNotExist:
            return Response(
                {"detail": "Le compte de ce poste n'existe plus dans l'application : reconnectez-vous."},
                status=status.HTTP_401_UNAUTHORIZED,
            )


_PROXY_HEADERS = ("HTTP_X_FORWARDED_FOR", "HTTP_X_REAL_IP", "HTTP_FORWARDED", "HTTP_X_FORWARDED_HOST")


def _is_proxied_remote(request) -> bool:
    """Derrière Tailscale Serve ou un reverse proxy, le PIN ne doit pas servir d'entrée distante."""
    return any(request.META.get(header) for header in _PROXY_HEADERS)


@throttle_scope("pin")
class PinLoginView(APIView):
    """Fast cashier login at the register with a numeric PIN."""

    permission_classes = [AllowAny]

    def post(self, request):
        if _is_proxied_remote(request):
            return Response(
                {"detail": "La connexion par code PIN est réservée au poste de caisse local ; utilisez le mot de passe à distance."},
                status=403,
            )
        serializer = PinLoginSerializer(data=request.data, context={"request": request})
        serializer.is_valid(raise_exception=True)
        tokens = serializer.issue_tokens()
        user = serializer.user
        record_audit(
            action="pin_login",
            request=request,
            user=user,
            branch=user.default_branch,
            model_name="User",
            object_id=user.pk,
        )
        return Response({**tokens, **session_payload(user)})


@throttle_scope("sensitive")
class PinOperatorView(APIView):
    """Les visages de l'écran de caisse. Personne n'est encore connecté au premier ticket du jour,
    donc cette liste est publique : elle ne montre que le prénom, le poste et la branche des comptes
    qui ont un code PIN. Aucun e-mail, aucun téléphone, aucun PIN n'en sort."""

    permission_classes = [AllowAny]

    def get(self, request):
        if _is_proxied_remote(request):
            return Response(
                {"results": [], "detail": "La liste des opérateurs PIN est réservée au poste de caisse local."}
            )
        queryset = (
            User.objects.filter(is_active=True)
            .exclude(pin_hash="")
            .select_related("default_branch")
            .order_by("full_name", "id")
        )
        branch_id = request.query_params.get("branch")
        if branch_id:
            company_id = Branch.objects.filter(pk=branch_id).values_list("company_id", flat=True).first()
            if company_id is None:
                return Response({"results": []})
            queryset = queryset.filter(branches__id=branch_id, branches__company_id=company_id)
        else:
            # Sans magasin précisé, l'écran PIN n'a aucun moyen de savoir à quelle entreprise il
            # appartient : on se limite à l'entreprise du magasin principal de l'installation.
            # Sinon un poste afficherait les opérateurs de toutes les entreprises hébergées.
            company_id = Branch.objects.filter(is_main=True).values_list("company_id", flat=True).first()
            queryset = queryset.filter(branches__company_id=company_id) if company_id else queryset.none()
        queryset = queryset.distinct()
        results = [
            {
                "id": user.pk,
                "name": (user.full_name or user.login_identifier or "Opérateur").strip(),
                "job_title": user.job_title or "",
                "branch": user.default_branch.name if user.default_branch_id else "",
            }
            for user in queryset[:12]
        ]
        return Response({"results": results})


class LogoutView(APIView):
    # La sortie doit fonctionner même quand le jeton d'accès (15 min) a expiré : le seul
    # secret présenté par l'interface est le refresh, qui est immédiatement révoqué.
    authentication_classes = []
    permission_classes = [AllowAny]

    def post(self, request):
        refresh = request.data.get("refresh") if isinstance(request.data, Mapping) else None
        user = request.user if getattr(request.user, "is_authenticated", False) else None
        if refresh:
            try:
                token = RefreshToken(refresh)
                token.blacklist()
                if user is None:
                    user = User.objects.filter(pk=token.payload.get("user_id")).first()
            except TokenError:
                pass
        record_audit(
            action="logout",
            request=request,
            user=user,
            model_name="User",
            object_id=(user.pk if user is not None else ""),
        )
        return Response({"status": "logged_out"})


class MeView(APIView):
    permission_classes = [IsAuthenticated, IsActiveUser]

    def get(self, request):
        return Response(UserSessionSerializer(request.user).data)

    def patch(self, request):
        if not isinstance(request.data, Mapping):
            raise DRFValidationError({"detail": "Un objet JSON est attendu."})
        allowed = {"full_name", "phone", "language", "theme", "avatar_url"}
        data = {key: request.data[key] for key in allowed if key in request.data}
        serializer = UserSerializer(request.user, data=data, partial=True, context={"request": request})
        serializer.is_valid(raise_exception=True)
        serializer.save()
        return Response(UserSessionSerializer(request.user).data)


class SwitchBranchView(APIView):
    """Validate and activate a branch for the session; returns its configuration."""

    permission_classes = [IsAuthenticated, IsActiveUser]

    def post(self, request):
        from branches.models import Branch

        raw_branch = request.data.get("branch") if isinstance(request.data, Mapping) else None
        try:
            branch_id = int(raw_branch)
        except (TypeError, ValueError):
            return Response(
                {"error": {"code": "invalid_branch", "message": "Branche invalide.", "details": []}}, status=400
            )
        if branch_id not in get_allowed_branch_ids(request.user):
            raise InsufficientPermissions("Cette branche ne fait pas partie de votre périmètre.")
        branch = Branch.objects.select_related("company").filter(id=branch_id, is_active=True).first()
        if branch is None:
            return Response(
                {"error": {"code": "not_found", "message": "Branche introuvable.", "details": []}}, status=404
            )
        if request.user.default_branch_id != branch.id:
            request.user.default_branch = branch
            request.user.save(update_fields=["default_branch"])
        record_audit(
            action="update",
            request=request,
            branch=branch,
            model_name="Session",
            reason="Sélection de branche active",
        )
        return Response({"branch": BranchBriefSerializer(branch).data})


class BranchListView(APIView):
    permission_classes = [IsAuthenticated, IsActiveUser]

    def get(self, request):
        qs = Branch.objects.select_related("company").filter(is_active=True)
        if not request.user.is_super_admin:
            qs = qs.filter(id__in=request.user.branches.values_list("id", flat=True))
        return Response({"results": BranchBriefSerializer(qs.order_by("company__name", "name"), many=True).data})


@throttle_scope("password_reset")
class ForgotPasswordView(APIView):
    permission_classes = [AllowAny]

    def post(self, request):
        serializer = PasswordResetRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        raw_token, user = serializer.get_reset_token()
        if raw_token and user:
            backend = str(getattr(settings, "EMAIL_BACKEND", ""))
            if backend.endswith(("console.EmailBackend", "filebased.EmailBackend", "dummy.EmailBackend")):
                # Le backend console écrit tout le message dans les journaux du serveur : le lien
                # de réinitialisation (donc le jeton) finirait lisible par quiconque consulte les
                # logs. Sans transport d'e-mail réel, on n'émet rien ; le gérant réinitialise.
                logger.warning(
                    "Réinitialisation par e-mail ignorée : aucun transport d'e-mail n'est configuré (%s).",
                    backend,
                )
            else:
                # Le frontend utilise un HashRouter : sans le « # », le lien ouvrirait une route
                # inexistante côté serveur et le jeton serait perdu avant d'atteindre React.
                query = urlencode({"token": raw_token})
                reset_url = f"{settings.FRONTEND_BASE_URL.rstrip('/')}/#/reset-password?{query}"
                send_mail(
                    subject="Réinitialisation de votre mot de passe NetPharma+",
                    message=f"Utilisez ce lien pour choisir un nouveau mot de passe : {reset_url}",
                    from_email=settings.DEFAULT_FROM_EMAIL,
                    recipient_list=[user.email],
                    fail_silently=True,
                )
        # Réponse identique que le compte existe, ait un e-mail ou non : pas d'énumération.
        return Response({"sent": True}, status=status.HTTP_200_OK)


@throttle_scope("password_reset")
class ResetPasswordView(APIView):
    permission_classes = [AllowAny]

    def post(self, request):
        serializer = PasswordResetConfirmSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        serializer.save()
        return Response({"status": "password_changed"})


@throttle_scope("pin")
class PinResetPasswordView(APIView):
    """Le propriétaire a oublié son mot de passe : il le refait avec son code PIN de caisse.

    Le PIN est un secret court : cette remise à zéro n'est acceptée que depuis le poste local,
    jamais à travers Tailscale/relais distant.
    """

    permission_classes = [AllowAny]

    def post(self, request):
        if _is_proxied_remote(request) or not is_loopback_host(request.META.get("REMOTE_ADDR", "")):
            return Response(
                {"detail": "La réinitialisation par code PIN est réservée au poste local."},
                status=403,
            )
        serializer = PinPasswordResetSerializer(data=request.data, context={"request": request})
        serializer.is_valid(raise_exception=True)
        serializer.save()
        return Response({"status": "password_changed"})


@throttle_scope("sensitive")
class ChangePasswordView(APIView):
    permission_classes = [IsAuthenticated, IsActiveUser]

    def post(self, request):
        serializer = PasswordChangeSerializer(data=request.data, context={"request": request})
        serializer.is_valid(raise_exception=True)
        user = serializer.save()
        update_session_auth_hash(request, user)
        return Response({"status": "password_changed"})


@throttle_scope("sensitive")
class ConfirmPasswordView(APIView):
    """Confirme le mot de passe du compte avant de déverrouiller un réglage sensible."""

    permission_classes = [IsAuthenticated, IsActiveUser]

    def post(self, request):
        password = request.data.get("password")
        if not isinstance(password, str) or not password or not request.user.check_password(password):
            return Response({"detail": "Mot de passe incorrect."}, status=status.HTTP_400_BAD_REQUEST)
        return Response({"ok": True})


class PermissionCatalogView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        rows = [{"code": code, "label": label} for code, label in sorted(pc.ALL_PERMISSIONS.items())]
        return Response({"results": rows})


class UserViewSet(AuditedModelMixin, viewsets.ModelViewSet):
    """Comptes : get_queryset et get_object bornent déjà chaque accès au périmètre de branches."""

    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission]
    required_permissions = {
        "GET": pc.USER_VIEW,
        "POST": pc.USER_MANAGE,
        "PUT": pc.USER_MANAGE,
        "PATCH": pc.USER_MANAGE,
        "DELETE": pc.USER_MANAGE,
    }
    filterset_fields = ["is_active", "is_super_admin", "branches", "default_branch"]
    search_fields = ["email", "full_name", "phone", "username"]
    ordering_fields = ["full_name", "email", "date_joined", "last_login"]
    pagination_class = DefaultPagination
    audit_model_label = "User"

    @staticmethod
    def _audit_snapshot(user):
        """Champs de compte journalisables, jamais un mot de passe ni un hash de PIN."""
        return {
            "full_name": user.full_name,
            "job_title": user.job_title,
            "phone": user.phone,
            "email": user.email,
            "is_active": user.is_active,
            "is_super_admin": user.is_super_admin,
            "default_branch": user.default_branch_id,
            "branches": sorted(user.branches.values_list("id", flat=True)),
            "roles": sorted(user.role_assignments.values_list("role__slug", flat=True)),
            "has_pin": bool(user.pin_hash),
        }

    @staticmethod
    def _audit_place(user):
        branch = user.default_branch if user.default_branch_id else None
        return {"branch": branch, "company": branch.company if branch is not None else None}

    def _ensure_can_manage(self, target):
        """On ne gère pas un compte plus fort que soi : ni super-admin, ni détenteur de droits exclusifs."""
        actor = self.request.user
        if actor.is_super_admin:
            return
        if target.is_super_admin:
            raise InsufficientPermissions("Seul un super-administrateur peut modifier un compte super-administrateur.")
        if not set(target.permission_codes()) <= set(actor.permission_codes()):
            raise InsufficientPermissions(
                "Ce compte détient des droits que vous ne détenez pas : modification refusée."
            )

    def create(self, request, *args, **kwargs):
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        self.perform_create(serializer)
        payload = dict(serializer.data)
        if serializer.generated_password:
            # Affiché une seule fois, à la personne qui vient d'ouvrir le compte.
            payload["temporary_password"] = serializer.generated_password
        return Response(payload, status=status.HTTP_201_CREATED, headers=self.get_success_headers(payload))

    def perform_create(self, serializer):
        with transaction.atomic():
            user = serializer.save()
            record_audit(
                request=self.request,
                action="create",
                model_name="User",
                object_id=user.pk,
                reason="Création d'un compte",
                changes={"account": self._audit_snapshot(user)},
                **self._audit_place(user),
            )

    def perform_update(self, serializer):
        before = self._audit_snapshot(serializer.instance)
        with transaction.atomic():
            user = serializer.save()
            after = self._audit_snapshot(user)
            diff = {
                key: {"before": before.get(key), "after": after.get(key)}
                for key in after
                if before.get(key) != after.get(key)
            }
            if diff:
                record_audit(
                    request=self.request,
                    action="update",
                    model_name="User",
                    object_id=user.pk,
                    reason="Modification d'un compte",
                    changes=diff,
                    **self._audit_place(user),
                )

    def get_queryset(self):
        qs = User.objects.select_related("default_branch").prefetch_related(
            "branches", "role_assignments__role"
        )
        user = self.request.user
        if user.is_super_admin:
            return qs
        allowed = set(get_allowed_branch_ids(user))
        return qs.filter(branches__id__in=allowed).distinct()

    def get_serializer_class(self):
        if self.action == "create":
            return UserCreateSerializer
        if self.action in {"update", "partial_update"}:
            return UserUpdateSerializer
        return UserSerializer

    def get_object(self):
        obj = super().get_object()
        user = self.request.user
        if not user.is_super_admin and obj.pk != user.pk:
            if not set(obj.branches.values_list("id", flat=True)) & set(get_allowed_branch_ids(user)):
                raise InsufficientPermissions("Cet utilisateur est hors de votre périmètre.")
        if self.action != "retrieve":
            self._ensure_can_manage(obj)
        return obj

    def perform_destroy(self, instance):
        self._ensure_can_manage(instance)
        if instance.is_super_admin and not self.request.user.is_super_admin:
            raise InsufficientPermissions("Seul un super-administrateur peut désactiver un pair.")
        if instance.pk == self.request.user.pk:
            raise InsufficientPermissions("Vous ne pouvez pas désactiver votre propre compte.")
        instance.is_active = False
        instance.deleted_at = timezone.now()
        instance.save(update_fields=["is_active", "deleted_at"])
        record_audit(
            request=self.request,
            action="archive",
            model_name="User",
            object_id=instance.pk,
            reason="Désactivation de compte",
            changes={"is_active": {"before": True, "after": False}},
            **self._audit_place(instance),
        )

    @action(detail=True, methods=["post"], url_path="set-pin", required_permissions=pc.USER_MANAGE)
    def set_pin(self, request, pk=None):
        user = self.get_object()
        had_pin = bool(user.pin_hash)
        raw_pin = request.data.get("pin", "") if isinstance(request.data, Mapping) else ""
        pin = str(raw_pin) if raw_pin is not None else ""
        try:
            user.set_pin(pin)
        except ValueError as exc:
            return Response(
                {"error": {"code": "invalid_pin", "message": str(exc), "details": []}}, status=400
            )
        user.save()
        record_audit(
            request=request,
            action="update",
            model_name="User",
            object_id=user.pk,
            reason="PIN caisse défini",
            changes={"has_pin": {"before": had_pin, "after": True}},
            **self._audit_place(user),
        )
        return Response({"status": "pin_set"})

    @action(detail=True, methods=["post"], required_permissions=pc.USER_MANAGE)
    def unlock(self, request, pk=None):
        """Déverrouille un compte bloqué par des essais répétés de mot de passe ou de PIN.

        Sans cette porte de sortie, cinq codes PIN erronés (ou cinq mots de passe) laissaient un
        caissier bloqué jusqu'à expiration du verrou, voire jusqu'à réinitialisation par le gérant.
        """
        user = self.get_object()
        self._ensure_can_manage(user)
        now = timezone.now()
        before = {
            "login_locked": bool(user.login_locked_until and user.login_locked_until > now),
            "pin_locked": bool(user.pin_locked_until and user.pin_locked_until > now),
        }
        user.failed_login_attempts = 0
        user.login_locked_until = None
        user.failed_pin_attempts = 0
        user.pin_lockouts = 0
        user.pin_locked_until = None
        user.save(
            update_fields=[
                "failed_login_attempts",
                "login_locked_until",
                "failed_pin_attempts",
                "pin_lockouts",
                "pin_locked_until",
            ]
        )
        record_audit(
            request=request,
            action="update",
            model_name="User",
            object_id=user.pk,
            reason="Déverrouillage du compte (mot de passe et PIN)",
            changes={"lock": {"before": before, "after": {"login_locked": False, "pin_locked": False}}},
            **self._audit_place(user),
        )
        return Response({"status": "unlocked"})

    @action(detail=True, methods=["post"], required_permissions=pc.USER_MANAGE)
    def reset_password(self, request, pk=None):
        user = self.get_object()
        provided = (request.data.get("password") if isinstance(request.data, Mapping) else None) or None
        if provided:
            try:
                validate_password(provided, user)
            except DjangoValidationError as exc:
                raise DRFValidationError({"password": list(exc.messages)})
            new_password = provided
        else:
            new_password = generate_temporary_password()
        previous_changed_at = user.password_changed_at
        user.set_password(new_password)
        user.must_change_password = True
        user.password_changed_at = timezone.now()
        user.failed_login_attempts = 0
        user.login_locked_until = None
        user.save(
            update_fields=[
                "password",
                "must_change_password",
                "password_changed_at",
                "failed_login_attempts",
                "login_locked_until",
            ]
        )
        record_audit(
            request=request,
            action="password_reset",
            model_name="User",
            object_id=user.pk,
            reason="Réinitialisation par un gestionnaire",
            changes={
                "password_changed_at": {
                    "before": previous_changed_at.isoformat() if previous_changed_at else None,
                    "after": user.password_changed_at.isoformat(),
                }
            },
            **self._audit_place(user),
        )
        return Response({"status": "password_reset", "temporary_password": new_password})

    @action(detail=False, methods=["post"], url_path="revoke-passwords", required_permissions=pc.USER_MANAGE)
    def revoke_passwords(self, request):
        """Révoque d'un coup le mot de passe de tous les autres comptes : chacun reçoit un
        temporaire à changer à la prochaine connexion, et ses sessions ouvertes tombent."""
        actor = request.user
        targets = []
        for user in self.get_queryset().filter(is_active=True).exclude(pk=actor.pk).order_by("full_name", "id"):
            try:
                self._ensure_can_manage(user)
            except InsufficientPermissions:
                continue
            targets.append(user)
        issued = []
        now = timezone.now()
        with transaction.atomic():
            for user in targets:
                temporary = generate_temporary_password()
                user.set_password(temporary)
                user.must_change_password = True
                user.password_changed_at = now
                user.failed_login_attempts = 0
                user.login_locked_until = None
                user.save(
                    update_fields=[
                        "password",
                        "must_change_password",
                        "password_changed_at",
                        "failed_login_attempts",
                        "login_locked_until",
                    ]
                )
                issued.append(
                    {
                        "id": user.pk,
                        "full_name": user.full_name,
                        "login_identifier": user.login_identifier,
                        "temporary_password": temporary,
                    }
                )
            record_audit(
                request=request,
                action="password_reset",
                model_name="User",
                object_id=actor.pk,
                reason="Révocation des mots de passe des autres comptes",
                changes={"revoked": [item["id"] for item in issued]},
                **self._audit_place(actor),
            )
        return Response({"count": len(issued), "results": issued})

    @action(detail=True, methods=["post"], required_permissions=pc.USER_MANAGE)
    def restore(self, request, pk=None):
        user = self.get_object()
        user.is_active = True
        user.deleted_at = None
        user.save(update_fields=["is_active", "deleted_at"])
        record_audit(
            request=request,
            action="update",
            model_name="User",
            object_id=user.pk,
            reason="Réactivation",
            changes={"is_active": {"before": False, "after": True}},
            **self._audit_place(user),
        )
        return Response(UserSerializer(user, context={"request": request}).data)


@throttle_scope("sensitive")
class RoleViewSet(viewsets.ModelViewSet):
    """Rôles : le queryset borne déjà lecture et écriture aux entreprises autorisées."""

    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission]
    serializer_class = RoleSerializer
    required_permissions = {
        "GET": [pc.ROLE_MANAGE, pc.USER_VIEW, pc.USER_MANAGE],
        "POST": pc.ROLE_MANAGE,
        "PUT": pc.ROLE_MANAGE,
        "PATCH": pc.ROLE_MANAGE,
        "DELETE": pc.ROLE_MANAGE,
        "*": pc.ROLE_MANAGE,
    }
    queryset = Role.objects.select_related("company").order_by("name")
    filterset_fields = ["company", "is_active", "is_system"]
    search_fields = ["name", "slug", "description"]
    pagination_class = DefaultPagination
    audit_model_label = "Role"

    @staticmethod
    def _actor_is_owner_or_manager(user):
        if user.is_super_admin:
            return True
        return user.role_assignments.filter(
            role__slug="manager", role__is_system=True, role__is_active=True
        ).exists()

    def get_queryset(self):
        qs = super().get_queryset()
        user = self.request.user
        if user.is_super_admin:
            return qs
        company_ids = get_allowed_company_ids(user)
        # Les rôles globaux restent lisibles pour l'écran des rôles. Le propriétaire et le gérant
        # (rôle système manager) peuvent ajuster les rôles système globaux, après mot de passe.
        # Un autre gestionnaire de rôles ne peut agir que sur les rôles personnalisés de ses
        # propres entreprises.
        if self.action in {"update", "partial_update", "destroy", "restore_default"}:
            if self.action != "destroy" and self._actor_is_owner_or_manager(user):
                return qs.filter(Q(company_id__in=company_ids) | Q(company__isnull=True, is_system=True))
            return qs.filter(company_id__in=company_ids, is_system=False)
        return qs.filter(Q(company_id__in=company_ids) | Q(company__isnull=True))

    def _require_owner_password(self, request):
        password = request.data.get("password") if isinstance(request.data, Mapping) else None
        if not isinstance(password, str) or not password or not request.user.check_password(password):
            raise InsufficientPermissions(
                "Mot de passe du propriétaire (ou du gérant connecté) incorrect ou manquant : modification refusée."
            )

    def update(self, request, *args, **kwargs):
        self.get_object()
        self._require_owner_password(request)
        return super().update(request, *args, **kwargs)

    def partial_update(self, request, *args, **kwargs):
        self.get_object()
        self._require_owner_password(request)
        return super().partial_update(request, *args, **kwargs)

    @action(detail=True, methods=["post"], url_path="restore-default")
    def restore_default(self, request, pk=None):
        """Remet un rôle système dans sa configuration livrée (droits, nom et description)."""
        self._require_owner_password(request)
        role = self.get_object()
        if not role.is_system or role.slug not in DEFAULT_ROLE_PERMISSIONS:
            raise BusinessRuleViolation("Seuls les rôles système peuvent être restaurés par défaut.")
        if role.slug == "super_admin":
            raise InsufficientPermissions("Le rôle super-administrateur garde tous les droits.")
        before = self._role_audit_data(role)
        role.name = role.slug.replace("_", " ").title()
        role.description = "Rôle système NetPharma+"
        role.permissions = sorted(set(DEFAULT_ROLE_PERMISSIONS[role.slug]))
        role.save()
        after = self._role_audit_data(role)
        diff = {key: {"before": before[key], "after": after[key]} for key in after if before[key] != after[key]}
        record_audit(
            action="role_changed",
            request=request,
            company=role.company,
            model_name="Role",
            object_id=role.pk,
            reason=f"Restauration par défaut du rôle {role.name}",
            changes=diff,
        )
        return Response(RoleSerializer(role, context={"request": request}).data)

    @staticmethod
    def _role_audit_data(role):
        return {
            "name": role.name,
            "description": role.description,
            "is_active": role.is_active,
            "company": role.company_id,
            "permissions": sorted(role.effective_permissions()),
        }

    def perform_create(self, serializer):
        with transaction.atomic():
            role = serializer.save()
            data = self._role_audit_data(role)
            record_audit(
                action="role_changed",
                request=self.request,
                company=role.company,
                model_name="Role",
                object_id=role.pk,
                reason=f"Création du rôle {role.name}",
                changes={
                    "name": role.name,
                    "slug": role.slug,
                    "company": role.company_id,
                    "is_active": role.is_active,
                    "permissions": {"before": [], "after": data["permissions"]},
                },
            )

    def perform_update(self, serializer):
        before = self._role_audit_data(serializer.instance)
        with transaction.atomic():
            role = serializer.save()
            after = self._role_audit_data(role)
            diff = {key: {"before": before[key], "after": after[key]} for key in after if before[key] != after[key]}
            if diff:
                record_audit(
                    action="role_changed",
                    request=self.request,
                    company=role.company,
                    model_name="Role",
                    object_id=role.pk,
                    reason=f"Modification du rôle {role.name}",
                    changes=diff,
                )

    def perform_destroy(self, instance):
        if instance.is_system:
            raise InsufficientPermissions("Un rôle système ne peut pas être supprimé.")
        if instance.user_assignments.exists():
            raise BusinessRuleViolation(
                f"Le rôle « {instance.name} » est encore attribué à des utilisateurs : réaffectez-les avant de l'archiver."
            )
        before = instance.is_active
        instance.is_active = False
        instance.save(update_fields=["is_active"])
        record_audit(
            request=self.request,
            action="archive",
            company=instance.company,
            model_name="Role",
            object_id=instance.pk,
            reason=f"Archivage du rôle {instance.name}",
            changes={"is_active": {"before": before, "after": False}},
        )

    @action(
        detail=False,
        methods=["post"],
        url_path="sync-system",
        permission_classes=[IsSuperAdmin],
        required_permissions=None,
    )
    def sync_system(self, request):
        serializer = SystemRoleImportSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        result = serializer.save()
        record_audit(request=request, action="settings", model_name="Role", changes={"sync": result})
        return Response({"results": result})


class LoginLogViewSet(viewsets.ReadOnlyModelViewSet):
    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission]
    serializer_class = LoginLogSerializer
    required_permissions = {"GET": pc.USER_VIEW}
    pagination_class = DefaultPagination
    filterset_fields = ["method", "success", "user"]
    ordering_fields = ["created_at"]

    def get_queryset(self):
        qs = LoginLog.objects.select_related("user").order_by("-created_at")
        user = self.request.user
        if user.is_super_admin:
            return qs
        if self.request.query_params.get("mine") == "1":
            return qs.filter(user=user)
        allowed = set(get_allowed_branch_ids(user))
        return qs.filter(user__branches__id__in=allowed).distinct()
