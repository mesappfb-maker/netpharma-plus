"""Uniform API error envelope."""

import logging

from django.core.exceptions import PermissionDenied
from django.db import IntegrityError
from django.http import Http404
from rest_framework import status
from rest_framework.exceptions import APIException, Throttled, ValidationError
from rest_framework.response import Response
from rest_framework.views import exception_handler

logger = logging.getLogger("api")


class BusinessRuleViolation(APIException):
    status_code = status.HTTP_400_BAD_REQUEST
    default_detail = "Cette opération viole une règle métier."
    default_code = "business_rule"


class OutOfStock(BusinessRuleViolation):
    default_detail = "Stock insuffisant pour cette opération."
    default_code = "out_of_stock"


class InvalidPeriod(BusinessRuleViolation):
    default_detail = "Période invalide."
    default_code = "invalid_period"


class ExportUnavailable(APIException):
    """Une bibliothèque d'export manque sur le poste : le gérant doit le savoir, pas voir une page blanche."""

    status_code = status.HTTP_500_INTERNAL_SERVER_ERROR
    default_detail = (
        "L’impression du rapport n’est pas disponible sur ce poste. Relancez l’application de la caisse ; "
        "si le message revient, signalez-le au support en précisant que l’export des rapports échoue."
    )
    default_code = "export_unavailable"


class InsufficientPermissions(APIException):
    status_code = status.HTTP_403_FORBIDDEN
    default_detail = "Vous n'avez pas le droit d'effectuer cette action."
    default_code = "permission_denied"


def _flatten(details, prefix=""):
    errors = []
    if isinstance(details, dict):
        for field, value in details.items():
            errors.extend(_flatten(value, f"{prefix}{field}." if prefix or field != "non_field_errors" else field))
    elif isinstance(details, (list, tuple)):
        for item in details:
            errors.extend(_flatten(item, prefix))
    else:
        errors.append({"field": prefix.rstrip("."), "message": str(details)})
    return errors


def api_exception_handler(exc, context):
    if isinstance(exc, Http404):
        code, message, http = "not_found", "Ressource introuvable.", status.HTTP_404_NOT_FOUND
    elif isinstance(exc, PermissionDenied):
        code, message, http = "permission_denied", "Accès refusé.", status.HTTP_403_FORBIDDEN
    elif isinstance(exc, IntegrityError):
        code, message, http = "conflict", "Ces données entrent en conflit avec un enregistrement existant.", 409
    elif isinstance(exc, ValidationError):
        details = _flatten(exc.detail)
        request = context.get("request")
        logger.warning(
            "Validation refusée %s %s : %s",
            getattr(request, "method", "?"),
            getattr(request, "path", "?"),
            details,
        )
        response = Response(
            {"error": {"code": "validation_error", "message": "Données invalides.", "details": details}},
            status=status.HTTP_422_UNPROCESSABLE_ENTITY,
        )
        return response
    elif isinstance(exc, APIException):
        code = getattr(exc, "default_code", "api_error")
        message = str(exc.detail) if not isinstance(exc.detail, dict) else "Requête invalide."
        http = exc.status_code
        if http in (400, 403, 409):
            request = context.get("request")
            logger.warning(
                "Refus API %s %s : %s",
                getattr(request, "method", "?"),
                getattr(request, "path", "?"),
                message,
            )
    else:
        logger.exception("Unhandled error", exc_info=exc)
        code, message, http = "server_error", "Erreur interne de l'application.", status.HTTP_500_INTERNAL_SERVER_ERROR

    response = Response({"error": {"code": code, "message": message, "details": _flatten(message)}}, status=http)
    # Un client qui reçoit 429 doit savoir quand réessayer : sans Retry-After il retente en
    # boucle (la caisse attend ce délai avant de rejouer ses identifiants ou sa file).
    if isinstance(exc, Throttled):
        try:
            wait = int(exc.wait)
        except (TypeError, ValueError):
            wait = 60
        response["Retry-After"] = str(max(1, wait))
    return response
