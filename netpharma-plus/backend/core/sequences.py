"""Numérotation atomique et sans collision entre caisses concurrentes."""

from collections.abc import Callable

from django.db import IntegrityError, transaction
from django.db.models import F

from core.models import NumberSequence


def next_sequence(key: str, initial_value: Callable[[], int]) -> int:
    """Renvoie la prochaine valeur strictement croissante du compteur `key`.

    `initial_value` n'est appelé qu'à la toute première création du compteur : il permet de
    reprendre la suite des numéros déjà enregistrés avant l'installation de ce mécanisme.
    L'appelant doit idéalement être dans la même transaction que l'enregistrement créé.
    """
    with transaction.atomic():
        updated = NumberSequence.objects.filter(key=key).update(last_value=F("last_value") + 1)
        if not updated:
            start = int(initial_value())
            try:
                with transaction.atomic():
                    NumberSequence.objects.create(key=key, last_value=start)
                return start
            except IntegrityError:
                NumberSequence.objects.filter(key=key).update(last_value=F("last_value") + 1)
        return NumberSequence.objects.values_list("last_value", flat=True).get(key=key)


def next_formatted(
    key: str,
    prefix: str,
    width: int,
    existing_values: Callable[[], object],
) -> str:
    """Numéro `prefix` + suite numérique (`001`, `0001`…), en ignorant les codes non numériques."""

    def initial_value() -> int:
        highest = 0
        for value in existing_values():
            text = str(value or "")
            if text.startswith(prefix):
                suffix = text[len(prefix) :]
                if suffix.isdigit():
                    highest = max(highest, int(suffix))
        return highest + 1

    sequence = next_sequence(key, initial_value)
    return f"{prefix}{sequence:0{width}d}"
