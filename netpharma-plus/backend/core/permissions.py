"""DRF permission layer: role permissions + branch/company data scoping."""

from rest_framework.permissions import SAFE_METHODS, BasePermission

from core import permission_codes as pc
from core.branch_scope import get_allowed_branch_ids, get_allowed_company_ids

_MISSING = object()


def has_permission_code(user, code):
    if user is None or not getattr(user, "is_authenticated", False):
        return False
    if user.is_super_admin:
        return True
    return user.has_permission_code(code)


class IsActiveUser(BasePermission):
    def has_permission(self, request, view):
        user = request.user
        return bool(user and user.is_authenticated and user.is_active)


class RolePermission(BasePermission):
    """View declares ``required_permissions = {'GET': code, ...}`` or a single code.

    Une action peut aussi exiger l'un OU l'autre des codes : ``{'POST': ['cash.manage', 'cash.shift']}``.
    C'est ce qui permet au caissier d'ouvrir sa propre caisse sans pour autant obtenir les entrées
    et sorties d'argent du gérant.

    Pour exiger plusieurs codes à la fois (ET), la vue déclare ``required_permissions_all`` avec la
    même forme que ``required_permissions`` : tous les codes listés doivent être accordés. C'est le
    cas des rapports financiers, qui contiennent coût et marge et exigent donc aussi ``product.cost``.
    """

    message = "Permission insuffisante pour cette action."

    def has_permission(self, request, view):
        # Une vue qui déclare RolePermission sans borne explicite est fermée : l'absence de
        # ``required_permissions`` ne doit jamais ouvrir la ressource à tout compte connecté.
        # Une borne explicitement ``None`` ou ``{}`` reste un choix du développeur (lecture
        # ouverte aux comptes actifs), tandis qu'une méthode absente de la table est refusée.
        code_map = getattr(view, "required_permissions", _MISSING)
        if code_map is _MISSING:
            return False
        if not (code_map is None or code_map == "" or code_map == [] or code_map == () or code_map == {}):
            if isinstance(code_map, dict):
                code = code_map.get(request.method, code_map.get("*", _MISSING))
                if code is _MISSING:
                    return False
            else:
                code = code_map
            if not (code is None or code == "" or code == [] or code == ()):
                if isinstance(code, (list, tuple, set)):
                    if not any(has_permission_code(request.user, item) for item in code):
                        return False
                elif not has_permission_code(request.user, code):
                    return False
        all_map = getattr(view, "required_permissions_all", _MISSING)
        if all_map is _MISSING or all_map is None or all_map == {} or all_map == [] or all_map == ():
            return True
        if isinstance(all_map, dict):
            requis = all_map.get(request.method, all_map.get("*", _MISSING))
            if requis is _MISSING:
                return False
        else:
            requis = all_map
        if requis is None or requis == "" or requis == [] or requis == ():
            return True
        if isinstance(requis, (list, tuple, set)):
            return all(has_permission_code(request.user, item) for item in requis)
        return has_permission_code(request.user, requis)


class ScopedDataAccess(BasePermission):
    """Blocks any cross-company / cross-branch object access, read included."""

    message = "Cette ressource est hors de votre périmètre."

    def has_permission(self, request, view):
        user = request.user
        if not (user and user.is_authenticated):
            return False
        if user.is_super_admin:
            return True
        return bool(get_allowed_company_ids(user))

    def has_object_permission(self, request, view, obj):
        user = request.user
        if user.is_super_admin:
            return True
        scope = getattr(view, "scope_by", "company")
        if scope == "company":
            company_id = getattr(obj, "company_id", None)
            if company_id is not None:
                return company_id in get_allowed_company_ids(user)
            company = getattr(obj, "company", None)
            return company is not None and company.id in get_allowed_company_ids(user)
        if scope == "branch":
            branch_id = getattr(obj, "branch_id", None)
            if branch_id is None:
                branch = getattr(obj, "branch", None)
                branch_id = getattr(branch, "id", None)
            return branch_id is not None and branch_id in get_allowed_branch_ids(user)
        # Périmètre inconnu : on refuse plutôt que d'ouvrir la ressource à tous.
        return False


class IsSuperAdmin(BasePermission):
    message = "Réservé aux super-administrateurs."

    def has_permission(self, request, view):
        return bool(request.user and request.user.is_authenticated and request.user.is_super_admin)
