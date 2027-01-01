"""API de la caisse : registres, séances, mouvements et dépenses."""

import uuid
from pathlib import Path

from django.core.files.base import ContentFile
from django.core.files.storage import default_storage
from django.db import transaction
from django.db.models import Sum
from rest_framework import serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from audit.models import AuditAction
from audit.services import record_audit
from cash import services
from cash.filters import CashMovementFilter, CashSessionFilter, ExpenseFilter
from cash.models import CashKind, CashMovement, CashRegister, CashSession, Expense
from cash.serializers import (
    CashMovementSerializer,
    CashRegisterSerializer,
    CashSessionSerializer,
    CloseSessionSerializer,
    ExpenseSerializer,
    MovementInputSerializer,
    OpenSessionSerializer,
    can_oversee_till,
)
from core import permission_codes as pc
from core.branch_scope import resolve_active_branch
from core.exceptions import BusinessRuleViolation, InsufficientPermissions
from core.mixins import AuditedModelMixin, CSVExportMixin, ScopedQuerysetMixin
from core.pagination import DefaultPagination
from core.permissions import IsActiveUser, RolePermission, ScopedDataAccess, has_permission_code


class CashRegisterViewSet(
    AuditedModelMixin, CSVExportMixin, ScopedQuerysetMixin, viewsets.ModelViewSet
):
    serializer_class = CashRegisterSerializer
    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission, ScopedDataAccess]
    required_permissions = {"GET": pc.CASH_VIEW, "*": pc.CASH_MANAGE}
    queryset = CashRegister.objects.select_related("company", "branch").order_by("branch__name", "name")
    filterset_fields = ["branch", "status", "company"]
    search_fields = ["name", "code", "device_label"]
    ordering_fields = ["name", "created_at"]
    export_fields = ["id", "branch_id", "name", "code", "device_label", "opening_float", "status"]
    export_filename = "registres"
    pagination_class = DefaultPagination
    audit_model_label = "CashRegister"
    scope_field = "branch_id"

    def perform_create(self, serializer):
        branch = serializer.validated_data.get("branch")
        if branch is None:
            raise BusinessRuleViolation("Une branche est requise pour créer un tiroir.")
        with transaction.atomic():
            serializer.save(company=branch.company)

    def perform_destroy(self, instance):
        if instance.open_session is not None:
            raise BusinessRuleViolation("Clôturez la séance ouverte avant d'archiver ce tiroir.")
        instance.archive()
        instance.save(update_fields=["status", "archived_at", "updated_at"])


class CashSessionViewSet(ScopedQuerysetMixin, viewsets.ReadOnlyModelViewSet):
    serializer_class = CashSessionSerializer
    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission, ScopedDataAccess]
    required_permissions = {"GET": pc.CASH_VIEW, "*": pc.CASH_MANAGE}
    queryset = (
        CashSession.objects.select_related("register", "branch", "opened_by", "closed_by")
        .prefetch_related("movements")
        .order_by("-opened_at")
    )
    filterset_class = CashSessionFilter
    search_fields = ["register__name", "branch__name"]
    ordering_fields = ["opened_at", "closed_at", "status"]
    pagination_class = DefaultPagination
    scope_field = "branch_id"

    def get_active_branch(self):
        if not hasattr(self, "_active_branch"):
            self._active_branch = resolve_active_branch(self.request)
        return self._active_branch

    def get_queryset(self):
        qs = super().get_queryset()
        # Un caissier ne consulte que ses propres séances : les recettes et écarts des autres
        # tiroirs restent au gérant (clôture à l'aveugle).
        if not can_oversee_till(self.request.user) and self.action != "close":
            qs = qs.filter(opened_by=self.request.user)
        return qs

    @action(detail=False, methods=["get"], url_path="current",
            required_permissions=[pc.CASH_VIEW, pc.CASH_SHIFT])
    def current(self, request):
        """Session currently open for the active branch, with its till summary.

        `cash.shift` suffit pour lire son propre fond de caisse : l'écran de vente doit afficher l'état
        de la séance à un caissier qui n'a pas le droit de consulter les séances des autres jours.
        """
        branch = self.get_active_branch()
        if branch is None:
            # Pas `self.list()` ici : un titulaire de `cash.shift` n'a pas à dérouler toutes les séances.
            return Response({"session": None, "registers": [], "movements": []})
        session = self.get_queryset().filter(branch=branch, status=CashSession.Status.OPEN).first()
        registers = CashRegister.objects.filter(branch=branch, status=CashRegister.Status.ACTIVE)
        if session is None:
            return Response({"session": None, "registers": CashRegisterSerializer(
                registers, many=True, context={"request": request}
            ).data})
        movements = CashMovement.objects.filter(session=session).order_by("-created_at")
        return Response(
            {
                "session": self.get_serializer(session).data,
                "movements": CashMovementSerializer(movements[:50], many=True, context={"request": request}).data,
                "registers": CashRegisterSerializer(registers, many=True, context={"request": request}).data,
            }
        )

    @action(detail=False, methods=["post"], url_path="open",
            required_permissions=[pc.CASH_MANAGE, pc.CASH_SHIFT])
    def open_session(self, request):
        """Démarrer une séance — celle du gérant, ou la caisse du jour du caissier.

        Un caissier titulaire de `cash.shift` seulement ouvre sans choisir son fond : le sérialiseur
        a remis `opening_fund` à la valeur écrite sur le registre par le gérant. Le matin, il peut
        donc encaisser avant l'arrivée de son patron, et l'argent attendu reste décidé par le gérant.
        """
        serializer = OpenSessionSerializer(data=request.data, context={"request": request})
        serializer.is_valid(raise_exception=True)
        register = serializer.validated_data.get("register_object")
        if register is None:
            register = services.ensure_branch_register(
                serializer.validated_data["branch_object"], request.user
            )
        session = services.open_session(
            register,
            request.user,
            serializer.validated_data["opening_fund"],
            request=request,
        )
        return Response(self.get_serializer(session).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["post"], required_permissions=[pc.CASH_CLOSE, pc.CASH_SHIFT])
    def close(self, request, pk=None):
        """Compter le tiroir et clôturer : le gérant clôt toute séance, le caissier seulement la sienne."""
        session = self.get_object()
        if not has_permission_code(request.user, pc.CASH_CLOSE) and session.opened_by_id != request.user.id:
            raise InsufficientPermissions(
                "Vous ne pouvez clôturer que la caisse que vous avez ouverte. Le gérant peut clôturer "
                "n'importe quelle séance."
            )
        serializer = CloseSessionSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        session = services.close_session(
            session,
            request.user,
            serializer.validated_data["physical_fund"],
            serializer.validated_data.get("reason", ""),
            request=request,
            blind=not can_oversee_till(request.user),
        )
        return Response(self.get_serializer(session).data)

    @action(detail=True, methods=["get"])
    def report(self, request, pk=None):
        """Printable closure report data for one session (vue gérant)."""
        if not can_oversee_till(request.user):
            raise InsufficientPermissions(
                "Le rapport de clôture détaillé est réservé au gérant : clôturez à l'aveugle."
            )
        session = self.get_object()
        rows = session.movements.values("kind").annotate(total=Sum("amount")).order_by("kind")
        return Response(
            {
                "session": self.get_serializer(session).data,
                "totals": [{"kind": row["kind"], "total": str(row["total"])} for row in rows],
                "expenses": ExpenseSerializer(
                    Expense.objects.filter(session=session), many=True, context={"request": request}
                ).data,
            }
        )

    @action(detail=True, methods=["post"], url_path="entry", required_permissions=pc.CASH_MANAGE)
    def entry(self, request, pk=None):
        session = self.get_object()
        serializer = MovementInputSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        movement = services.record_entry(
            session, request.user, serializer.validated_data["amount"], serializer.validated_data["reason"]
        )
        record_audit(
            action=AuditAction.CASH_MOVEMENT,
            request=request,
            user=request.user,
            company=session.company,
            branch=session.branch,
            model_name="CashMovement",
            object_id=movement.pk,
            reason=movement.reason,
            changes={"kind": CashKind.ENTRY, "amount": str(movement.amount)},
        )
        return Response(CashMovementSerializer(movement, context={"request": request}).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["post"], url_path="exit", required_permissions=pc.CASH_MANAGE)
    def exit(self, request, pk=None):
        session = self.get_object()
        serializer = MovementInputSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        movement = services.record_exit(
            session, request.user, serializer.validated_data["amount"], serializer.validated_data["reason"]
        )
        record_audit(
            action=AuditAction.CASH_MOVEMENT,
            request=request,
            user=request.user,
            company=session.company,
            branch=session.branch,
            model_name="CashMovement",
            object_id=movement.pk,
            reason=movement.reason,
            changes={"kind": CashKind.EXIT, "amount": str(movement.amount)},
        )
        return Response(CashMovementSerializer(movement, context={"request": request}).data, status=status.HTTP_201_CREATED)


class CashMovementViewSet(ScopedQuerysetMixin, viewsets.ReadOnlyModelViewSet):
    serializer_class = CashMovementSerializer
    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission, ScopedDataAccess]
    required_permissions = {"GET": pc.CASH_VIEW}
    queryset = CashMovement.objects.select_related("session", "branch", "created_by").order_by("-created_at", "-id")
    filterset_class = CashMovementFilter
    search_fields = ["reason", "reference_id"]
    ordering_fields = ["created_at", "amount"]
    pagination_class = DefaultPagination
    scope_field = "branch_id"

    def get_queryset(self):
        qs = super().get_queryset()
        if not can_oversee_till(self.request.user):
            qs = qs.filter(session__opened_by=self.request.user)
        return qs


class ExpenseViewSet(AuditedModelMixin, CSVExportMixin, ScopedQuerysetMixin, viewsets.ModelViewSet):
    serializer_class = ExpenseSerializer
    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission, ScopedDataAccess]
    required_permissions = {
        "GET": [pc.CASH_MANAGE, pc.CASH_CLOSE, pc.REPORT_FINANCIAL],
        "*": pc.EXPENSE_MANAGE,
    }
    queryset = Expense.objects.select_related("branch", "company", "session", "created_by").order_by("-created_at")
    filterset_class = ExpenseFilter
    search_fields = ["label", "reason", "category"]
    ordering_fields = ["created_at", "amount"]
    export_fields = ["id", "branch_id", "label", "category", "amount", "payment_method", "created_at"]
    export_filename = "depenses"
    pagination_class = DefaultPagination
    audit_model_label = "Expense"
    scope_field = "branch_id"
    # Une dépense est une pièce comptable : une fois imputée à la caisse, elle ne se
    # modifie ni ne se supprime (on corrige par une écriture inverse).
    http_method_names = ["get", "post", "head", "options"]

    def perform_create(self, serializer):
        with transaction.atomic():
            expense = serializer.save(created_by=self.request.user)
            services.register_expense(expense, request=self.request)

    @action(
        detail=False,
        methods=["post"],
        url_path="upload-receipt",
        required_permissions=pc.EXPENSE_MANAGE,
    )
    def upload_receipt(self, request):
        from core.uploads import read_receipt

        upload = request.FILES.get("file") or request.FILES.get("receipt")
        extension, error, content = read_receipt(upload, field="file")
        if error is not None:
            raise serializers.ValidationError({"receipt_url": error[1]})
        stored = default_storage.save(f"depenses/{uuid.uuid4().hex}{extension}", ContentFile(content))
        original = Path(upload.name or "").name.strip()[:120] or f"justificatif{extension}"
        return Response(
            {"receipt_url": default_storage.url(stored), "name": original, "size": len(content)},
            status=status.HTTP_201_CREATED,
        )

    @action(
        detail=False,
        methods=["get"],
        url_path="receipt",
        required_permissions=[pc.EXPENSE_MANAGE, pc.CASH_MANAGE, pc.CASH_CLOSE, pc.REPORT_FINANCIAL],
    )
    def receipt(self, request):
        """Justificatif privé : authentifié, contrôlé par permission et périmètre de branche."""
        import re

        from django.conf import settings
        from django.http import FileResponse

        raw_url = (request.query_params.get("url") or "").strip()
        path = raw_url
        if path.startswith(str(settings.MEDIA_URL)):
            path = path[len(str(settings.MEDIA_URL)):]
        path = path.lstrip("/")
        if not re.fullmatch(r"depenses/[0-9a-f]{32}\.(png|jpg|jpeg|pdf)", path, re.I):
            return Response({"detail": "Justificatif introuvable."}, status=status.HTTP_404_NOT_FOUND)
        # Si la dépense est déjà enregistrée, elle doit appartenir au périmètre de l'utilisateur.
        if Expense.objects.filter(receipt_url__endswith=path).exists():
            if self.get_queryset().filter(receipt_url__endswith=path).first() is None:
                return Response({"detail": "Justificatif introuvable."}, status=status.HTTP_404_NOT_FOUND)
        elif not has_permission_code(request.user, pc.EXPENSE_MANAGE):
            # Un justificatif tout juste téléversé (avant enregistrement de la dépense) n'a pas
            # encore de branche : on l'autorise seulement avec la permission de dépense.
            return Response({"detail": "Justificatif introuvable."}, status=status.HTTP_404_NOT_FOUND)
        try:
            handle = default_storage.open(path, "rb")
        except (FileNotFoundError, OSError):
            return Response({"detail": "Justificatif introuvable."}, status=status.HTTP_404_NOT_FOUND)
        suffix = Path(path).suffix.lower()
        content_type = {
            ".png": "image/png",
            ".jpg": "image/jpeg",
            ".jpeg": "image/jpeg",
            ".pdf": "application/pdf",
        }.get(suffix, "application/octet-stream")
        response = FileResponse(handle, as_attachment=False, filename=Path(path).name, content_type=content_type)
        response["Cache-Control"] = "private, no-store"
        response["X-Content-Type-Options"] = "nosniff"
        return response
