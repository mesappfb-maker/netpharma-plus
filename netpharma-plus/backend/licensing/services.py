"""Activation et renouvellement : le serveur est la seule autorité qui délivre et révoque.

Le jeton signé sert au poste à se ré-authentifier sans compte (heartbeat) et à mesurer
sa grâce hors-ligne ; il ne remplace jamais le contrôle serveur, qui revoit la licence
à chaque renouvellement.
"""

from datetime import timedelta

from django.core import signing
from django.db import transaction
from django.utils import timezone
from rest_framework.exceptions import APIException

from core.base_models import ArchivableModel
from licensing.models import WEB_FINGERPRINT_PREFIX, Activation, License

TOKEN_SALT = "netpharma.license"
# Jetons émis avant le changement de marque : ils restent vérifiables jusqu'à leur expiration,
# sinon un poste déjà activé devrait ressaisir sa clé après une simple mise à jour.
LEGACY_TOKEN_SALTS = ("multicommerce.license",)
OFFLINE_GRACE_DAYS = 30
# Les navigateurs ne consomment pas de siège de caisse, mais chaque poste souscrit ouvre droit
# à un nombre borné de navigateurs simultanés (au moins trois par licence).
WEB_SEATS_PER_DEVICE = 3
WEB_SEATS_MINIMUM = 3


class LicenseRefused(APIException):
    """Activation ou renouvellement refusé : clé inconnue, licence éteinte, sièges épuisés…"""

    status_code = 403
    default_code = "license_refused"
    default_detail = "Licence refusée."


def _ensure_usable(license_obj):
    if license_obj.status == ArchivableModel.Status.ARCHIVED:
        raise LicenseRefused("Cette licence a été révoquée.")
    if license_obj.status == ArchivableModel.Status.INACTIVE:
        raise LicenseRefused("Cette licence est suspendue.")
    if license_obj.expires_at <= timezone.now():
        raise LicenseRefused(f"Cette licence a expiré le {license_obj.expires_at:%d/%m/%Y}.")
    if not license_obj.company.is_active:
        raise LicenseRefused("L'entreprise liée à cette licence est inactive.")


def _too_many_devices(license_obj):
    return LicenseRefused(
        f"Tous les postes de cette licence sont déjà activés ({license_obj.max_devices})."
    )


def _web_seat_limit(license_obj):
    return max(WEB_SEATS_MINIMUM, license_obj.max_devices * WEB_SEATS_PER_DEVICE)


def _too_many_web_seats(license_obj):
    return LicenseRefused(
        f"Trop de navigateurs activés pour cette licence ({_web_seat_limit(license_obj)} maximum). "
        "Fermez une session sur un autre appareil ou demandez plus de postes."
    )


def activate(*, key, fingerprint, device_name="", ip=None):
    license_obj = License.objects.filter(key__iexact=key).select_related("company").first()
    if license_obj is None:
        raise LicenseRefused("Clé de licence inconnue.")

    with transaction.atomic():
        license_obj = License.objects.select_for_update().select_related("company").get(pk=license_obj.pk)
        _ensure_usable(license_obj)
        is_web = fingerprint.startswith(WEB_FINGERPRINT_PREFIX)
        active_seats = license_obj.activations.filter(deactivated_at__isnull=True).exclude(
            fingerprint__startswith=WEB_FINGERPRINT_PREFIX
        )
        other_web_seats = license_obj.activations.filter(
            deactivated_at__isnull=True, fingerprint__startswith=WEB_FINGERPRINT_PREFIX
        ).exclude(fingerprint=fingerprint)
        activation = license_obj.activations.filter(fingerprint=fingerprint).first()

        if activation is None:
            if is_web:
                if other_web_seats.count() >= _web_seat_limit(license_obj):
                    raise _too_many_web_seats(license_obj)
            elif active_seats.count() >= license_obj.max_devices:
                raise _too_many_devices(license_obj)
            activation = Activation.objects.create(
                license=license_obj,
                fingerprint=fingerprint,
                device_name=device_name,
                last_seen_at=timezone.now(),
                last_ip=ip,
            )
        else:
            if activation.deactivated_at is not None:
                if is_web and other_web_seats.count() >= _web_seat_limit(license_obj):
                    raise _too_many_web_seats(license_obj)
                if not is_web and active_seats.count() >= license_obj.max_devices:
                    raise _too_many_devices(license_obj)
            activation.deactivated_at = None
            activation.device_name = device_name or activation.device_name
            activation.last_seen_at = timezone.now()
            activation.last_ip = ip
            activation.save(update_fields=["deactivated_at", "device_name", "last_seen_at", "last_ip", "updated_at"])

    return activation


def resume(*, fingerprint, ip=None):
    """Rend son jeton à un poste déjà activé, sans réclamer la clé de licence.

    Le changement de marque a changé l'identifiant Tauri, donc le dossier WebView2 : un poste
    mis à jour a perdu son jeton local alors que son activation est toujours dans la base
    migrée. Le serveur local, qui est la seule autorité, la retrouve par l'empreinte de la
    machine. Un poste sans activation reste refusé et doit saisir sa clé.
    """
    activation = (
        Activation.objects.filter(fingerprint=fingerprint, deactivated_at__isnull=True)
        .exclude(fingerprint__startswith=WEB_FINGERPRINT_PREFIX)
        .select_related("license", "license__company")
        .order_by("-last_seen_at")
        .first()
    )
    if activation is None:
        raise LicenseRefused("Aucune activation pour ce poste : saisissez la clé de licence.")
    _ensure_usable(activation.license)

    activation.last_seen_at = timezone.now()
    activation.last_ip = ip
    activation.save(update_fields=["last_seen_at", "last_ip", "updated_at"])
    return activation


def _read_token(token):
    """Lire un jeton avec le sel courant, puis les sels historiques encore acceptés."""
    for salt in (TOKEN_SALT, *LEGACY_TOKEN_SALTS):
        try:
            return signing.loads(token, salt=salt, max_age=timedelta(days=OFFLINE_GRACE_DAYS))
        except signing.SignatureExpired:
            raise LicenseRefused("Code d'activation expiré : reconnectez ce poste à Internet.")
        except signing.BadSignature:
            continue
    raise LicenseRefused("Jeton d'activation invalide.")


def check_token(token):
    """Valide un jeton sans rien écrire : le verrou serveur l'exige à chaque requête API.

    La signature et la base locale font foi à chaque appel : révoquer la licence ou désactiver
    le poste coupe l'accès immédiatement, sans attendre la fin de la grâce hors-ligne.
    """
    payload = _read_token(token)

    activation = (
        Activation.objects.filter(pk=payload.get("activation"))
        .select_related("license", "license__company")
        .first()
    )
    if activation is None:
        raise LicenseRefused("Activation introuvable : réactivez ce poste.")
    # Les jetons historiques portaient aussi la clé et l'empreinte en clair. On les accepte
    # encore, mais seulement s'ils désignent bien la même activation ; les nouveaux jetons ne
    # contiennent plus que l'identifiant d'activation et l'échéance hors-ligne.
    if payload.get("license") and payload["license"] != activation.license.key:
        raise LicenseRefused("Jeton d'activation invalide.")
    if payload.get("fingerprint") and payload["fingerprint"] != activation.fingerprint:
        raise LicenseRefused("Jeton d'activation invalide.")
    if activation.deactivated_at is not None:
        raise LicenseRefused("Ce poste a été désactivé par l'éditeur.")
    _ensure_usable(activation.license)
    return activation


def heartbeat(*, token, ip=None):
    activation = check_token(token)
    activation.last_seen_at = timezone.now()
    activation.last_ip = ip
    activation.save(update_fields=["last_seen_at", "last_ip", "updated_at"])
    return activation


def _issue_token(activation):
    offline_until = timezone.now() + timedelta(days=OFFLINE_GRACE_DAYS)
    # Ni la clé de licence ni l'empreinte en clair dans le jeton : même intercepté ou recopié
    # depuis le stockage du navigateur, il ne révèle pas un secret réutilisable ailleurs.
    payload = {
        "activation": activation.pk,
        "offline_until": offline_until.isoformat(),
    }
    return {
        "token": signing.dumps(payload, salt=TOKEN_SALT, compress=True),
        "offline_until": offline_until.isoformat(),
    }


def activation_payload(activation, *, reveal_key=False):
    """Réponse d'activation. Seule l'activation explicite avec la clé complète la renvoie ;
    reprise, heartbeat et renouvellement ne rendent qu'une clé masquée."""
    license_obj = activation.license
    key = license_obj.key if reveal_key else f"{license_obj.key[:5]}••••-••••-{license_obj.key[-4:]}"
    return {
        "license": {
            "key": key,
            "company": license_obj.company.name,
            "label": license_obj.label,
            "expires_at": license_obj.expires_at.isoformat(),
            "max_devices": license_obj.max_devices,
            "seats_used": license_obj.seats_used,
        },
        "device": {"fingerprint": activation.fingerprint, "name": activation.device_name},
        **_issue_token(activation),
    }
