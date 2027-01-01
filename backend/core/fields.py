"""Champs DRF adaptés à la saisie au comptoir, alignés sur le format Excel des montants.

Une seule grammaire, la même que le frontend (`frontend/src/lib/format.ts`) :
- virgule de milliers en groupes stricts de 3 sans zéro initial (« 13,800 » → 13800) ;
- virgule décimale quand elle ne forme pas ce groupement (« 12,50 » → 12.50) ; « 0,500 »
  n'est jamais 500 : c'est 0,5, refusé si le champ n'accepte que 2 décimales ;
- point toujours décimal ; plusieurs points en groupes stricts de 3 = milliers (« 177.787.616 ») ;
- point et virgule ensemble : le dernier est décimal (« 1.500,50 », « 1,500.50 ») ;
- espaces / insécables / apostrophes : milliers en groupes stricts de 3 uniquement ;
- « 1 500,000 » est refusé (ambigu : 1 500,000 ou 1 500 000) ;
- aucun signe « + », aucune notation scientifique, aucune lettre.
"""

import re
from decimal import Decimal

from rest_framework import serializers

_GROUP_SEP = r"[ \u00a0\u202f'\u2019]"
_GROUP_SEP_RE = re.compile(_GROUP_SEP)
_GROUP_SEP_RUN_RE = re.compile(_GROUP_SEP + r"{2}")
_GROUP_SPLIT_RE = re.compile(_GROUP_SEP)
_ALLOWED_RE = re.compile(r"^[0-9., \u00a0\u202f'\u2019]+$")
_SIMPLE_GROUP_RE = re.compile(r"[1-9]\d{0,2}")
_THREE_DIGITS_RE = re.compile(r"\d{3}")
_DIGITS_RE = re.compile(r"\d+")


def _parse_int_group_digits(int_raw: str, thousands_char: str | None) -> str | None:
    if not int_raw:
        return None
    if thousands_char == ".":
        return (
            int_raw.replace(".", "")
            if re.fullmatch(r"[1-9]\d{0,2}(?:\.\d{3})+", int_raw)
            else None
        )
    if thousands_char == ",":
        return (
            int_raw.replace(",", "")
            if re.fullmatch(r"[1-9]\d{0,2}(?:,\d{3})+", int_raw)
            else None
        )
    if not _GROUP_SEP_RE.search(int_raw):
        return int_raw if re.fullmatch(r"\d+", int_raw) else None
    if _GROUP_SEP_RUN_RE.search(int_raw):
        return None
    if _GROUP_SEP_RE.match(int_raw[0]) or _GROUP_SEP_RE.match(int_raw[-1]):
        return None
    groups = _GROUP_SPLIT_RE.split(int_raw)
    if len(groups) < 2 or not _SIMPLE_GROUP_RE.fullmatch(groups[0]):
        return None
    if any(not _THREE_DIGITS_RE.fullmatch(group) for group in groups[1:]):
        return None
    return "".join(groups)


def normalize_decimal_text(raw: str) -> str:
    """Retourne la chaîne décimale canonique à point, ou lève ValueError si invalide ou ambiguë."""
    text = str(raw).strip()
    if not text:
        raise ValueError("Valeur numérique vide.")
    sign = ""
    if text.startswith("-"):
        sign = "-"
        text = text[1:]
    if not text or not _ALLOWED_RE.fullmatch(text):
        raise ValueError("Valeur numérique invalide.")

    dot_count = text.count(".")
    comma_count = text.count(",")
    int_raw = text
    frac_raw: str | None = None
    thousands_char: str | None = None

    if dot_count > 0 and comma_count > 0:
        if text.rfind(".") > text.rfind(","):
            at = text.rfind(".")
            int_raw, frac_raw = text[:at], text[at + 1 :]
            thousands_char = ","
        else:
            at = text.rfind(",")
            int_raw, frac_raw = text[:at], text[at + 1 :]
            thousands_char = "."
    elif comma_count == 1:
        at = text.find(",")
        before, after = text[:at], text[at + 1 :]
        if _SIMPLE_GROUP_RE.fullmatch(before) and _THREE_DIGITS_RE.fullmatch(after):
            int_raw = text
            thousands_char = ","
        else:
            if _GROUP_SEP_RE.search(before) and _THREE_DIGITS_RE.fullmatch(after):
                raise ValueError("Valeur numérique ambiguë.")
            int_raw, frac_raw = before, after
    elif dot_count == 1:
        at = text.find(".")
        int_raw, frac_raw = text[:at], text[at + 1 :]
    elif comma_count > 1:
        int_raw = text
        thousands_char = ","
    elif dot_count > 1:
        int_raw = text
        thousands_char = "."

    int_digits = _parse_int_group_digits(int_raw, thousands_char)
    if int_digits is None:
        raise ValueError("Valeur numérique invalide.")
    if frac_raw is not None and not _DIGITS_RE.fullmatch(frac_raw):
        raise ValueError("Valeur numérique invalide.")
    int_canonical = int_digits.lstrip("0") or "0"
    canonical = f"{int_canonical}.{frac_raw}" if frac_raw is not None else int_canonical
    return f"{sign}{canonical}"


class LocalDecimalField(serializers.DecimalField):
    default_error_messages = {
        **serializers.DecimalField.default_error_messages,
        "invalid": (
            "Valeur numérique invalide (format Excel : 13,800 ou 8,554.00 ; "
            "virgule de milliers, point décimal)."
        ),
    }

    def to_internal_value(self, data):
        if isinstance(data, bool):
            raise serializers.ValidationError(self.error_messages["invalid"])
        if isinstance(data, str):
            try:
                data = normalize_decimal_text(data)
            except ValueError:
                raise serializers.ValidationError(self.error_messages["invalid"])
        return super().to_internal_value(data)


MONEY_FIELD_KWARGS = {
    "max_digits": 12,
    "decimal_places": 2,
    "min_value": Decimal("0"),
}
