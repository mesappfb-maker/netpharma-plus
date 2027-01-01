"""Activation de licence : endpoints publics (avant tout compte), throttlés et journalisés.

Les endpoints ``licensing/admin/`` sont réservés au super-administrateur : c'est la
console branchée par le générateur de clés pour créer des licences chez un client.
"""

from datetime import timedelta

from django.utils import timezone
from rest_framework import status
from rest_framework.decorators import throttle_scope
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from audit.models import AuditAction
from audit.services import client_ip, record_audit
from companies.models import Company
from core.net_guard import is_loopback_host
from core.permissions import IsActiveUser, IsSuperAdmin
from licensing import services
from licensing.models import License
from licensing.serializers import (
    ActivateSerializer,
    HeartbeatSerializer,
    LicenseCreateSerializer,
    LicenseSerializer,
    ResumeSerializer,
)


@throttle_scope("licensing")
class ActivateView(APIView):
    """Active ce poste pour une clé donnée et renvoie un jeton de grâce hors-ligne."""

    permission_classes = [AllowAny]
    authentication_classes = []

    def post(self, request):
        serializer = ActivateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        try:
            activation = services.activate(
                key=data["key"],
                fingerprint=data["fingerprint"],
                device_name=data["device_name"],
                ip=client_ip(request),
            )
        except services.LicenseRefused as refusal:
            record_audit(
                action=AuditAction.LICENSE_REFUSED,
                request=request,
                model_name="License",
                reason=str(refusal.detail),
                changes={"key_tail": data["key"][-4:], "fingerprint": data["fingerprint"]},
            )
            raise
        record_audit(
            action=AuditAction.LICENSE,
            request=request,
            company=activation.license.company,
            model_name="Activation",
            object_id=activation.pk,
            reason=f"Poste activé : {activation.device_name or activation.fingerprint}",
        )
        return Response(services.activation_payload(activation, reveal_key=True))


@throttle_scope("licensing")
class ResumeView(APIView):
    """Rend son jeton à un poste déjà activé, sans redemander la clé de licence.

    Cas visés : mise à jour depuis l'ancienne marque (le dossier WebView2 change et le jeton
    local disparaît), cache du poste effacé, réinstallation sur la même machine.

    Réservé aux appels provenant du poste lui-même (boucle locale) : un autre appareil du
    réseau ne peut pas récupérer un jeton avec la seule empreinte.
    """

    permission_classes = [AllowAny]
    authentication_classes = []

    def post(self, request):
        serializer = ResumeSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        fingerprint = serializer.validated_data["fingerprint"]
        # La reprise est réservée au poste lui-même. Derrière Tailscale Serve ou un reverse
        # proxy local, REMOTE_ADDR vaut 127.0.0.1 pour tout le monde : la présence d'en-têtes
        # de relais trahit un appel distant et doit donc être refusée elle aussi.
        proxy_headers = ("HTTP_X_FORWARDED_FOR", "HTTP_X_REAL_IP", "HTTP_FORWARDED", "HTTP_X_FORWARDED_HOST")
        local_request = is_loopback_host(request.META.get("REMOTE_ADDR", "")) and not any(
            request.META.get(header) for header in proxy_headers
        )
        if not local_request:
            refusal = services.LicenseRefused(
                "La reprise d'un poste se fait uniquement depuis le poste lui-même. Saisissez la clé de licence."
            )
            record_audit(
                action=AuditAction.LICENSE_REFUSED,
                request=request,
                model_name="Activation",
                reason=f"Reprise refusée (hors poste local) : {refusal.detail}",
                changes={"fingerprint": fingerprint},
            )
            raise refusal
        try:
            activation = services.resume(fingerprint=fingerprint, ip=client_ip(request))
        except services.LicenseRefused as refusal:
            record_audit(
                action=AuditAction.LICENSE_REFUSED,
                request=request,
                model_name="Activation",
                reason=f"Reprise refusée : {refusal.detail}",
                changes={"fingerprint": fingerprint},
            )
            raise
        record_audit(
            action=AuditAction.LICENSE,
            request=request,
            company=activation.license.company,
            model_name="Activation",
            object_id=activation.pk,
            reason=f"Poste repris : {activation.device_name or activation.fingerprint}",
        )
        return Response(services.activation_payload(activation, reveal_key=False))


class LicenseAdminView(APIView):
    """Liste et création de licences — réservé au super-administrateur (générateur de clés)."""

    permission_classes = [IsAuthenticated, IsActiveUser, IsSuperAdmin]

    def get(self, request):
        licenses = License.objects.select_related("company").order_by("-created_at")[:200]
        return Response({"results": LicenseSerializer(licenses, many=True).data})

    def post(self, request):
        from django.conf import settings as django_settings

        if getattr(django_settings, "LICENSE_SIGNED_ONLY", False):
            return Response(
                {
                    "error": {
                        "code": "license_issuer_only",
                        "message": "L'émission des clés de licence est réservée à l'éditeur.",
                        "details": [],
                    }
                },
                status=status.HTTP_403_FORBIDDEN,
            )
        serializer = LicenseCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        company = Company.objects.filter(pk=data["company"]).first()
        if company is None:
            return Response(
                {"error": {"code": "not_found", "message": f"Entreprise {data['company']} introuvable.", "details": []}},
                status=status.HTTP_404_NOT_FOUND,
            )
        license_obj = License.objects.create(
            company=company,
            label=data["label"],
            max_devices=data["max_devices"],
            expires_at=timezone.now() + timedelta(days=30 * data["months"]),
            notes=data["notes"],
        )
        record_audit(
            action="create",
            request=request,
            company=company,
            model_name="License",
            object_id=license_obj.pk,
            reason=f"Licence créée ({data['months']} mois, {data['max_devices']} poste(s))",
            changes={"key_tail": license_obj.key[-4:]},
        )
        return Response(LicenseSerializer(license_obj).data, status=status.HTTP_201_CREATED)


class LicenseCompanyListView(APIView):
    """Sociétés visibles pour rattacher une licence — réservé au super-administrateur."""

    permission_classes = [IsAuthenticated, IsActiveUser, IsSuperAdmin]

    def get(self, request):
        companies = Company.objects.order_by("name").values("id", "name", "city", "country")
        return Response({"results": list(companies)})


@throttle_scope("licensing")
class HeartbeatView(APIView):
    """Renouvelle le jeton d'un poste déjà activé ; un refus ici doit bloquer la caisse."""

    permission_classes = [AllowAny]
    authentication_classes = []

    def post(self, request):
        serializer = HeartbeatSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            activation = services.heartbeat(token=serializer.validated_data["token"], ip=client_ip(request))
        except services.LicenseRefused as refusal:
            record_audit(
                action=AuditAction.LICENSE_REFUSED,
                request=request,
                model_name="Activation",
                reason=f"Renouvellement refusé : {refusal.detail}",
            )
            raise
        return Response(services.activation_payload(activation))
