"""Helpers that scope every request to the branches a user is allowed to see."""

from django.core.exceptions import PermissionDenied

BRANCH_HEADER = "X-Branch-Id"


def get_allowed_branch_ids(user):
    if not user.is_authenticated:
        return set()
    if user.is_super_admin:
        from branches.models import Branch

        return set(Branch.objects.values_list("id", flat=True))
    return set(user.branches.values_list("id", flat=True))


def get_allowed_company_ids(user):
    if not user.is_authenticated:
        return set()
    if user.is_super_admin:
        from companies.models import Company

        return set(Company.objects.values_list("id", flat=True))
    from branches.models import Branch

    return set(Branch.objects.filter(id__in=get_allowed_branch_ids(user)).values_list("company_id", flat=True))


def resolve_active_branch(request):
    """Return the branch selected through the X-Branch-Id header, or None.

    A branch that is not granted to the user is a hard denial: it prevents any
    cross-branch data leak driven by a tampered header.
    """
    raw = request.headers.get(BRANCH_HEADER)
    if not raw:
        return None
    try:
        branch_id = int(raw)
    except (TypeError, ValueError):
        raise PermissionDenied("Identifiant de branche invalide.")
    if branch_id not in get_allowed_branch_ids(request.user):
        raise PermissionDenied("Cette branche ne fait pas partie de votre périmètre.")
    from branches.models import Branch

    branch = Branch.objects.filter(id=branch_id, is_active=True).first()
    if branch is None:
        raise PermissionDenied("Branche introuvable ou inactive.")
    return branch


def branch_of(obj):
    return getattr(obj, "branch", None) or getattr(obj, "branch_id", None)


def company_of(obj):
    return getattr(obj, "company", None) or getattr(obj, "company_id", None)
