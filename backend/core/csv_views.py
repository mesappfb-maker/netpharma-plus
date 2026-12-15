"""Vue d'import CSV partagée par les listes (produits, clients, fournisseurs).

Chaque import répond le même rapport : aperçu sans écriture ou import définitif,
créations, mises à jour, lignes ignorées et erreurs ligne par ligne. Le classeur
du gérant n'a donc jamais besoin d'un terminal pour être corrigé.
"""

from __future__ import annotations

from rest_framework import serializers
from rest_framework.decorators import throttle_scope
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from companies.models import Company
from core.branch_scope import resolve_active_branch
from core.permissions import IsActiveUser, RolePermission

MAX_IMPORT_BYTES = 5 * 1024 * 1024
IMPORT_SUFFIXES = (".csv", ".xlsx")


class CsvImportSerializer(serializers.Serializer):
    file = serializers.FileField()
    company = serializers.IntegerField(required=False)
    dry_run = serializers.BooleanField(default=False)

    def validate_file(self, value):
        name = getattr(value, "name", "") or ""
        if not name.lower().endswith(IMPORT_SUFFIXES):
            raise serializers.ValidationError("Format non supporté : envoyez un fichier .xlsx ou .csv.")
        if value.size and value.size > MAX_IMPORT_BYTES:
            raise serializers.ValidationError("Fichier trop volumineux (max 5 Mo).")
        return value


@throttle_scope("sensitive")
class CompanyCsvImportView(APIView):
    """Résout l'entreprise de la branche active, puis délègue l'écriture à l'import du module."""

    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission]
    required_permissions = None
    import_func = None

    def post(self, request):
        serializer = CsvImportSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        company_id = serializer.validated_data.get("company")
        if company_id is None:
            branch = resolve_active_branch(request)
            company_id = branch.company_id if branch else None
        if company_id is None:
            return Response(
                {
                    "error": {
                        "code": "missing_company",
                        "message": "Précisez une entreprise ou sélectionnez une branche active.",
                        "details": [],
                    }
                },
                status=400,
            )

        company = Company.objects.filter(pk=company_id).first()
        if company is None:
            return Response(
                {"error": {"code": "not_found", "message": "Entreprise introuvable.", "details": []}},
                status=404,
            )
        if not request.user.is_super_admin and company.id not in {
            branch.company_id for branch in request.user.branches.all()
        }:
            return Response(
                {"error": {"code": "permission_denied", "message": "Entreprise hors périmètre.", "details": []}},
                status=403,
            )

        try:
            report = self.import_func(
                file_stream=serializer.validated_data["file"],
                company=company,
                user=request.user,
                dry_run=serializer.validated_data["dry_run"],
            )
        except ValueError as exc:
            # Un en-tête manquant ou un fichier vide est une erreur de document, pas une panne :
            # la caisse doit afficher la raison, pas un « 500 » incompréhensible.
            return Response(
                {"error": {"code": "invalid_csv", "message": str(exc), "details": []}},
                status=400,
            )
        return Response(report)
