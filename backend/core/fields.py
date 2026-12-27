"""Champs DRF adaptés à la saisie française au comptoir (espaces de milliers, virgule décimale)."""

import re
from decimal import Decimal

from rest_framework import serializers

_SPACES_RE = re.compile(r'[\s\u00a0\u202f\x27]+')
_NUMERIC_RE = re.compile(r"^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$")


def normalize_decimal_text(raw: str) -> str:
    text = _SPACES_RE.sub("", str(raw).strip())
    if "," in text and "." in text:
        if text.rfind(",") > text.rfind("."):
            text = text.replace(".", "").replace(",", ".")
        else:
            text = text.replace(",", "")
    else:
        text = text.replace(",", ".")
    return text


class LocalDecimalField(serializers.DecimalField):
    default_error_messages = {
        **serializers.DecimalField.default_error_messages,
        "invalid": "Valeur numérique invalide (exemples acceptés : 1500 ou 1500,50).",
    }

    def to_internal_value(self, data):
        if isinstance(data, bool):
            raise serializers.ValidationError(self.error_messages["invalid"])
        if isinstance(data, str):
            normalized = normalize_decimal_text(data)
            if not _NUMERIC_RE.match(normalized):
                raise serializers.ValidationError(self.error_messages["invalid"])
            data = normalized
        return super().to_internal_value(data)


MONEY_FIELD_KWARGS = {
    "max_digits": 12,
    "decimal_places": 2,
    "min_value": Decimal("0"),
}
