"""Endpoint du rapport mensuel : le gérant choisit une période, jamais le contraire.

L'écran, le PDF et le classeur Excel servent le même dictionnaire : un chiffre qui changerait d'un
support à l'autre serait pire qu'un absent.
"""

from datetime import date

from django.http import HttpResponse
from rest_framework.exceptions import PermissionDenied
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from branches.models import Branch
from core import permission_codes as pc
from core.branch_scope import get_allowed_branch_ids
from core.exceptions import ExportUnavailable, InvalidPeriod
from core.mixins import FichierBinaireMixin
from core.permissions import IsActiveUser, RolePermission
from reports import exports, services


class _RapportMensuel(APIView):
    """Périmètre et période contrôlés une fois, pour l'écran comme pour les fichiers."""

    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission]
    # Le rapport mensuel et le rapport journalier portent le chiffre d'affaires, les coûts, les
    # marges et les charges : `report.view` seul (magasinier, lecteur) ne suffit pas, et un profil
    # financier sans `product.cost` ne doit pas lire coût/marge par ce détour.
    required_permissions = {"GET": pc.REPORT_FINANCIAL}
    required_permissions_all = {"GET": (pc.REPORT_FINANCIAL, pc.PRODUCT_COST)}

    def _rapport(self, request):
        allowed = get_allowed_branch_ids(request.user)
        if not allowed:
            raise PermissionDenied("Aucun point de vente ne vous est rattaché.")
        branch_ids = self._perimetre(request, allowed)
        debut, fin = self._periode(request, branch_ids)
        rapport = services.rapport(branch_ids, debut, fin)
        etablissements = list(
            Branch.objects.filter(id__in=branch_ids)
            .select_related("company", "currency", "company__base_currency")
            .order_by("name")
        )
        rapport["perimetre"]["noms"] = [etablissement.name for etablissement in etablissements]
        return rapport, _contexte(etablissements)

    def _piece(self, contenu, nom, media):
        """Le fichier part en une seule réponse : rien n'est écrit sur le disque du poste de caisse."""
        reponse = HttpResponse(contenu, content_type=media)
        reponse["Content-Disposition"] = 'attachment; filename="{}"'.format(nom)
        return reponse

    def _perimetre(self, request, allowed):
        brute = (request.query_params.get("branche") or "").strip()
        if not brute:
            return sorted(allowed)
        try:
            branche = int(brute)
        except ValueError:
            raise InvalidPeriod("Identifiant de point de vente invalide.")
        if branche not in allowed:
            raise PermissionDenied("Ce point de vente ne fait pas partie de votre périmètre.")
        return [branche]

    def _periode(self, request, branch_ids):
        params = request.query_params
        valeur = (params.get("mois") or "").strip()
        if valeur:
            return services.mois_de(valeur)
        try:
            debut = _date(params.get("debut"))
            fin = _date(params.get("fin"))
        except ValueError:
            raise InvalidPeriod("Les dates doivent s'écrire AAAA-MM-DD.")
        if debut is None and fin is None:
            return services.mois_courant(branch_ids)
        if debut is None or fin is None:
            raise InvalidPeriod("Indiquez un premier et un dernier jour.")
        return debut, fin


class MonthlyReportView(_RapportMensuel):
    """Compte de résultat, stock valorisé et alertes de marchandise sur la période demandée."""

    def get(self, request):
        rapport, _ = self._rapport(request)
        return Response(rapport)


class DailyReportView(_RapportMensuel):
    """Le tableau du gérant pour une journée : stock, ventes de la caisse, reste, bénéfice, caissiers."""

    def get(self, request):
        allowed = get_allowed_branch_ids(request.user)
        if not allowed:
            raise PermissionDenied("Aucun point de vente ne vous est rattaché.")
        branch_ids = self._perimetre(request, allowed)
        debut, fin = self._periode(request, branch_ids)
        rapport = services.rapport_journalier(branch_ids, debut, fin)
        etablissements = list(
            Branch.objects.filter(id__in=branch_ids).select_related("company").order_by("name")
        )
        rapport["perimetre"]["noms"] = [etablissement.name for etablissement in etablissements]
        return Response(rapport)

    def _periode(self, request, branch_ids):
        params = request.query_params
        date_unique = (params.get("date") or "").strip()
        debut_brut = (params.get("debut") or date_unique).strip()
        fin_brute = (params.get("fin") or date_unique).strip()
        if not debut_brut and not fin_brute:
            aujourdhui = services.aujourdhui(branch_ids)
            return aujourdhui, aujourdhui
        if not debut_brut:
            debut_brut = fin_brute
        if not fin_brute:
            fin_brute = debut_brut
        try:
            debut = date.fromisoformat(debut_brut)
            fin = date.fromisoformat(fin_brute)
        except ValueError:
            raise InvalidPeriod("La date doit s'écrire AAAA-MM-JJ.")
        if fin < debut:
            raise InvalidPeriod("Le dernier jour vient avant le premier.")
        if (fin - debut).days + 1 > 370:
            raise InvalidPeriod("Une période ne peut pas dépasser un an.")
        return debut, fin


class MonthlyReportPdfView(FichierBinaireMixin, _RapportMensuel):
    """La même période, en A4 signable : le gérant l'imprime, l'envoie ou la classe sans écran."""

    def get(self, request):
        rapport, contexte = self._rapport(request)
        return self._piece(_exporter(exports.pdf, rapport, contexte), exports.nom_fichier(rapport, "pdf"),
                           "application/pdf")


class MonthlyReportXlsxView(FichierBinaireMixin, _RapportMensuel):
    """Le classeur de travail : des nombres, pas des images, pour le comptable ou le carnet Excel."""

    def get(self, request):
        rapport, contexte = self._rapport(request)
        return self._piece(_exporter(exports.xlsx, rapport, contexte), exports.nom_fichier(rapport, "xlsx"),
                           "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")


def _exporter(rendu, rapport, contexte):
    """Une bibliothèque d'export manquante sur le poste doit se dire en français, pas en pile d'appels."""
    try:
        return rendu(rapport, contexte)
    except ImportError:
        raise ExportUnavailable()


def _contexte(etablissements):
    """L'en-tête du document : une entreprise, ses coordonnées, la devise du premier établissement."""
    societe = etablissements[0].company
    devise = (
        (getattr(societe.base_currency, "symbol", "") or "").strip()
        or (getattr(etablissements[0].effective_currency, "symbol", "") or "").strip()
        or "FC"
    )
    return {
        "entreprise": societe.name,
        "adresse": societe.address,
        "ville": societe.city,
        "telephone": "Tél. {}".format(societe.phone) if societe.phone else "",
        "email": societe.email,
        "immatriculation": "NIF / ICE / RCCM : {}".format(societe.tax_id) if societe.tax_id else "",
        "etablissements": [etablissement.name for etablissement in etablissements],
        "devise": devise,
    }


def _date(valeur):
    valeur = (valeur or "").strip()
    return date.fromisoformat(valeur) if valeur else None
