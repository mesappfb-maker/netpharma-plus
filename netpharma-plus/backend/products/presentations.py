"""Formes galéniques abrégées pour les libellés courts (catalogue, imports, factures).

Les formes complètes (« Poudre pour solution injectable », « Comprimé pelliculé »…)
alourdissent les désignations et débordent sur les tickets et factures. Le catalogue de
référence, les imports CSV/Excel et l'impression utilisent les mêmes abréviations courtes.
Le module est volontairement sans dépendance Django : le générateur du catalogue, qui vit
hors du backend, l'importe directement.
"""

from __future__ import annotations

import re
import unicodedata

_SPACES = re.compile(r"\s+")
_NON_ALNUM = re.compile(r"[^A-Z0-9]+")


def _key(value) -> str:
    """Clé insensible aux accents, à la casse et aux espaces multiples."""
    text = unicodedata.normalize("NFKD", str(value or "")).encode("ascii", "ignore").decode()
    return " ".join(_NON_ALNUM.sub(" ", text.upper()).split())


def _clean(value) -> str:
    return _SPACES.sub(" ", str(value or "")).strip()


# Abréviations usuelles du comptoir. Chaque forme distincte garde sa propre abréviation
# pour ne pas créer de doublon quand le catalogue fusionne sur forme + dosage.
_RAW_FORM_ABBREVIATIONS: dict[str, str] = {
    "Comprimé": "CPR",
    "Comprimé pelliculé": "CPR PELL",
    "Comprimé enrobé": "CPR ENR",
    "Comprimé effervescent": "CPR EFF",
    "Comprimé dispersible": "CPR DISP",
    "Comprimé dispersible enrobé": "CPR DISP ENR",
    "Comprimé à libération prolongée": "CPR LP",
    "Comprimé vaginal": "CPR VAG",
    "Gélule": "GELU",
    "Gélule topique": "GELU TOP",
    "Gélule vaginal": "GELU VAG",
    "Gélule ophtalmique": "GELU OPHT",
    "Capsule": "CAPS",
    "Capsule molle": "CAPS MOLLE",
    "Capsule à libération prolongée": "CAPS LP",
    "Capsule vaginal": "CAPS VAG",
    "Dragée": "DRAG",
    "Pastille": "PAST",
    "Sirop": "SIROP",
    "Suspension": "SUSP",
    "Suspension buvable": "SUSP BUV",
    "Suspension ophtalmique": "SUSP OPHT",
    "Suspension nasal": "SUSP NAS",
    "Solution": "SOL",
    "Solution injectable": "SOL INJ",
    "Solution buvable": "SOL BUV",
    "Solution ophtalmique": "SOL OPHT",
    "Solution pour perfusion intraveineuse": "SOL PERF IV",
    "Solution topique": "SOL TOP",
    "Solution nasal": "SOL NAS",
    "Solution nasal ophtalmique": "SOL NAS OPHT",
    "Solution dermique": "SOL DERM",
    "Solution vaginal": "SOL VAG",
    "Solution à usage externe": "SOL EXT",
    "Solution IV": "SOL IV",
    "Poudre": "PDR",
    "Poudre pour solution injectable": "PDR INJ",
    "Poudre pour suspension buvable": "PDR SUSP BUV",
    "Poudre buvable": "PDR BUV",
    "Poudre topique": "PDR TOP",
    "Poudre dermique": "PDR DERM",
    "Injectable": "INJ",
    "Crème": "CRM",
    "Crème topique": "CRM TOP",
    "Crème rectal": "CRM RECT",
    "Crème vaginal": "CRM VAG",
    "Crème dermique": "CRM DERM",
    "Pommade": "POM",
    "Pommade ophtalmique": "POM OPHT",
    "Pommade topique": "POM TOP",
    "Lotion": "LOT",
    "Gouttes": "GTT",
    "Gouttes ophtalmique": "GTT OPHT",
    "Gouttes nasal": "GTT NAS",
    "Gouttes auriculaires": "GTT AUR",
    "Collyre": "COLLYRE",
    "Suppositoire": "SUPPO",
    "Suppositoire vaginal": "SUPPO VAG",
    "Ovule": "OVULE",
    "Ovule vaginal": "OVULE VAG",
    "Sachet": "SACH",
    "Gel": "GEL",
    "Granules": "GRAN",
    "Granules effervescent": "GRAN EFF",
    "Savon": "SAV",
    "Shampooing": "SHAMP",
    "Spray": "SPRAY",
    "Spray nasal": "SPRAY NAS",
    "Aérosol": "AERO",
    "Patch": "PATCH",
    "Huile": "HUILE",
    "Huile topique": "HUILE TOP",
    "Baume": "BAUME",
}

# Clés normalisées : « comprime » et « COMPRIMÉ » retombent sur la même entrée.
FORM_ABBREVIATIONS: dict[str, str] = {
    _key(form): abbreviation for form, abbreviation in _RAW_FORM_ABBREVIATIONS.items()
}
_FORMS_BY_ABBREVIATION: dict[str, str] = {
    abbreviation: form for form, abbreviation in _RAW_FORM_ABBREVIATIONS.items()
}

# Remplacements dans un libellé déjà écrit (factures, tickets, anciens produits importés).
# Seules les formes longues sont abrégées : « Sirop », « Gel » ou « Savon » restent lisibles.
_TEXT_REPLACEMENTS: list[tuple[re.Pattern, str]] = [
    (
        re.compile(rf"(?<![A-Z0-9]){re.escape(form)}(?![A-Z0-9])", re.IGNORECASE),
        abbreviation,
    )
    for form, abbreviation in sorted(
        _RAW_FORM_ABBREVIATIONS.items(),
        key=lambda pair: len(pair[0]),
        reverse=True,
    )
    if len(form) >= 8 and len(abbreviation) < len(form)
]


def abbreviate_form(value) -> str:
    """Forme galénique courte ; une forme inconnue est rendue nettoyée telle quelle."""
    cleaned = _clean(value)
    if not cleaned:
        return ""
    return FORM_ABBREVIATIONS.get(_key(cleaned), cleaned)


def default_pharmacy_unit(form="", packaging="") -> str:
    """Unité de base comptée en stock pour un médicament : la boîte, sauf présentation évidente."""
    pack = _key(packaging)
    for token, unit in (
        ("AMPOULE", "ampoule"),
        ("FLACON", "flacon"),
        ("SACHET", "sachet"),
        ("TUBE", "tube"),
        ("PLAQUETTE", "plaquette"),
        ("BOITE", "boite"),
    ):
        if token in pack:
            return unit
    key = _key(form)
    if key.startswith("SUPPO"):
        return "suppositoire"
    if key.startswith("SACH"):
        return "sachet"
    if key.startswith(("GTT", "COLLYRE", "SOL OPHT", "SOL NAS", "SOL AUR")):
        return "flacon"
    if key.startswith(("CRM", "POM", "BAUME")):
        return "tube"
    return "boite"


def canonical_form(value) -> str:
    """Forme complète de référence : « CPR PELL » redevient « Comprimé pelliculé ».

    Sert aux rapprochements (équivalents, catalogue) pour qu'une fiche importée avec une
    abréviation reste comparable à une fiche saisie en toutes lettres.
    """
    cleaned = _clean(value)
    if not cleaned:
        return ""
    shortened = FORM_ABBREVIATIONS.get(_key(cleaned))
    if shortened:
        return _FORMS_BY_ABBREVIATION.get(shortened, cleaned)
    return _FORMS_BY_ABBREVIATION.get(cleaned.upper(), cleaned)


def shorten_presentation_text(value) -> str:
    """Abrège les formes longues dans un libellé (nom de produit, ligne de facture)."""
    text = _clean(value)
    if not text:
        return ""
    for pattern, abbreviation in _TEXT_REPLACEMENTS:
        text = pattern.sub(abbreviation, text)
    return _SPACES.sub(" ", text).strip()
