"""API interne « Commandes en ligne » branchée sur le site Bella (SITE OFFICINE)."""

from __future__ import annotations

from django.http import HttpResponse
from rest_framework import status
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from audit.models import AuditAction
from audit.services import record_audit
from core import permission_codes as pc
from core.branch_scope import resolve_active_branch
from core.exceptions import BusinessRuleViolation
from core.permissions import IsActiveUser, RolePermission
from sales import site_liaison


class SiteLiaisonBaseView(APIView):
    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission]

    def _branch(self, request):
        branch = resolve_active_branch(request)
        if branch is None:
            raise BusinessRuleViolation("Sélectionnez une branche active pour gérer les commandes en ligne.")
        return branch


class SiteRequestListView(SiteLiaisonBaseView):
    required_permissions = {"GET": pc.SALE_VIEW}

    def get(self, request):
        branch = self._branch(request)
        config = site_liaison.get_config(branch)
        if not site_liaison.is_configured(config):
            return Response(
                {
                    "configured": False,
                    "revision": "",
                    "demandes": [],
                    "config": site_liaison.serialize_config(config),
                    "branch": {"id": branch.id, "code": branch.code, "name": branch.name},
                }
            )
        payload = site_liaison.fetch_requests(branch)
        payload["branch"] = {"id": branch.id, "code": branch.code, "name": branch.name}
        return Response(payload)


class SiteLiaisonSettingsView(SiteLiaisonBaseView):
    required_permissions = {"GET": pc.SALE_VIEW, "PATCH": pc.SETTINGS_MANAGE, "POST": pc.SETTINGS_MANAGE}

    def get(self, request):
        branch = self._branch(request)
        return Response(site_liaison.serialize_config(site_liaison.get_config(branch)))

    def patch(self, request):
        return self._save(request)

    def post(self, request):
        return self._save(request)

    def _save(self, request):
        branch = self._branch(request)
        site_url = str(request.data.get("site_url") or "").strip()
        liaison_key = request.data.get("liaison_key") if "liaison_key" in request.data else None
        config = site_liaison.save_config(
            branch,
            site_url=site_url,
            liaison_key=None if liaison_key is None else str(liaison_key),
        )
        record_audit(
            action=AuditAction.SETTINGS,
            request=request,
            user=request.user,
            company=branch.company,
            branch=branch,
            model_name="SystemSetting",
            object_id=branch.id,
            reason="Configuration de la liaison Commandes en ligne avec le site Bella",
            changes={"site_url": config["site_url"], "key_configured": True},
        )
        payload = site_liaison.serialize_config(config)
        payload["message"] = "Liaison enregistrée : les demandes du site arriveront dans Commandes en ligne."
        return Response(payload)


class SiteRequestReplyView(SiteLiaisonBaseView):
    required_permissions = {"POST": pc.SALE_CREATE}

    def post(self, request, request_id):
        branch = self._branch(request)
        reply = request.data.get("reply") if "reply" in request.data else request.data.get("reponse")
        status_value = request.data.get("status") if "status" in request.data else request.data.get("statut")
        demande = site_liaison.reply_request(
            branch,
            request_id,
            reply=None if reply is None else str(reply),
            status_value=None if status_value is None else str(status_value),
        )
        record_audit(
            action=AuditAction.UPDATE,
            request=request,
            user=request.user,
            company=branch.company,
            branch=branch,
            model_name="SiteRequest",
            object_id=str(request_id)[:64],
            reason=f"Réponse à la demande site {demande['pickup_no']}",
            changes={"status": demande["status"], "has_reply": bool(demande["reply"])},
        )
        return Response({"ok": True, "demande": demande})


class SiteRequestPrescriptionView(SiteLiaisonBaseView):
    required_permissions = {"GET": pc.SALE_VIEW}

    def get(self, request, request_id):
        branch = self._branch(request)
        raw, mime = site_liaison.fetch_prescription(branch, request_id)
        extension = "png" if mime == "image/png" else "webp" if mime == "image/webp" else "jpg"
        response = HttpResponse(raw, content_type=mime, status=status.HTTP_200_OK)
        response["Content-Disposition"] = f'inline; filename="ordonnance-{request_id}.{extension}"'
        response["Cache-Control"] = "private, no-store, max-age=0"
        response["X-Content-Type-Options"] = "nosniff"
        return response
