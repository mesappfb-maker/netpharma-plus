"""DRF permission layer: role permissions + branch/company data scoping."""

from rest_framework.permissions import SAFE_METHODS, BasePermission

from core import permission_codes as pc
from core.branch_scope import get_allowed_branch_ids, get_allowed_company_ids


def has_permission_code(user, code):
    if not user.is_authenticated:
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
    """

    message = "Permission insuffisante pour cette action."

    def has_permission(self, request, view):
        code_map = getattr(view, "required_permissions", None)
        if not code_map:
            return True
        if isinstance(code_map, dict):
            code = code_map.get(request.method, code_map.get("*"))
        else:
            code = code_map
        if not code:
            return True
        if isinstance(code, (list, tuple)):
            return any(has_permission_code(request.user, item) for item in code)
        return has_permission_code(request.user, code)


class ScopedDataAccess(BasePermission):
    """Blocks any cross-company / cross-branch object access, read included."""

    message = "Cette ressource est hors de votre périmètre."

    def has_permission(self, request, view):
        user = request.user
        if not (user and user.is_authenticated):
            return False
        if getattr(view, "scope_by", "company") == "none":
            return True
        if user.is_super_admin:
            return True
        return bool(get_allowed_company_ids(user))

    def has_object_permission(self, request, view, obj):
        user = request.user
        if user.is_super_admin:
            return True
        scope = getattr(view, "scope_by", "company")
        if scope == "none":
            return True
        if scope == "company":
            company_id = getattr(obj, "company_id", None)
            if company_id is not None:
                return company_id in get_allowed_company_ids(user)
            company = getattr(obj, "company", None)
            return bool(company) and company.id in get_allowed_company_ids(user)
        branch_id = getattr(obj, "branch_id", None)
        if branch_id is None:
            branch = getattr(obj, "branch", None)
            branch_id = getattr(branch, "id", None)
        return branch_id is not None and branch_id in get_allowed_branch_ids(user)


class IsSuperAdmin(BasePermission):
    message = "Réservé aux super-administrateurs."

    def has_permission(self, request, view):
        return bool(request.user and request.user.is_authenticated and request.user.is_super_admin)
