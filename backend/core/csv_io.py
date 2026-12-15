"""Lecture commune des listes d'import (produits, clients, fournisseurs).

Un gérant prépare sa liste dans Excel. Selon le poste, il enregistre un classeur
``.xlsx`` ou un CSV en virgules / points-virgules. Les deux sont acceptés : on
détecte le format et le séparateur au lieu d'imposer une manipulation que la
moitié des utilisateurs ne saurait pas faire.

Le classeur Excel est lu en mode « valeurs seulement » : une formule sans
résultat enregistré vaut une cellule vide, jamais une chaîne de formule.
"""

from __future__ import annotations

import csv
import io
import re
import unicodedata
import zipfile

EXTRA_KEY = "__colonnes_en_trop__"
ROW_KEY = "__ligne_source__"

# Un fichier .xlsx est une archive ZIP. Le plafond protège le poste d'une bombe ZIP :
# 5 Mo compressés peuvent sinon représenter plusieurs gigaoctets à la décompression.
MAX_XLSX_UNCOMPRESSED = 80 * 1024 * 1024
MAX_XLSX_ENTRIES = 5000
MAX_XLSX_ROWS = 50000


def read_text(file_stream) -> str:
    """Décode le fichier et retire le BOM qu'Excel ajoute devant la première colonne."""
    text = file_stream.read()
    if isinstance(text, bytes):
        text = text.decode("utf-8-sig", errors="replace")
    return text.lstrip("\ufeff")


def detect_delimiter(text: str) -> str:
    """Virgule, point-virgule ou tabulation, selon l'en-tête et les premières lignes."""
    sample = text[:8192]
    try:
        return csv.Sniffer().sniff(sample, delimiters=";,\t").delimiter
    except csv.Error:
        first = sample.splitlines()[0] if sample.splitlines() else ""
        counts = {delimiter: first.count(delimiter) for delimiter in (";", ",", "\t")}
        best = max(counts, key=counts.get)
        return best if counts[best] else ","


def csv_reader(file_stream, *, restkey: str | None = EXTRA_KEY):
    """Un ``DictReader`` qui accepte les CSV Excel français et anglais."""
    text = read_text(file_stream)
    if not text.strip():
        raise ValueError("Fichier CSV vide.")
    reader = csv.DictReader(io.StringIO(text), delimiter=detect_delimiter(text), restkey=restkey)
    if reader.fieldnames is None:
        raise ValueError("Fichier CSV vide.")
    reader.fieldnames = [normalize_key(name) for name in reader.fieldnames]
    return reader


def _blank(value) -> bool:
    return value is None or (isinstance(value, str) and not value.strip())


def normalize_key(value) -> str:
    """« Stock mini » et « STOCK_MINI » deviennent la même clé ``stock_mini``.

    Les listes P-Connect, les modèles français et les anciens CSV anglais doivent
    tous entrer dans le même lecteur sans imposer au gérant de renommer ses colonnes.
    """
    text = unicodedata.normalize("NFKD", str(value or ""))
    text = text.encode("ascii", "ignore").decode("ascii").lower()
    return re.sub(r"[^a-z0-9]+", "_", text).strip("_")


def _cell_text(value) -> str:
    """Une cellule Excel devient le texte que la caisse aurait reçu d'un CSV.

    Excel rend les nombres en ``int`` / ``float`` et les codes-barres sans zéro
    initial : on retire le ``.0`` des entiers pour ne pas transformer un prix en
    « 1500.0 », et la colonne code-barres du modèle est au format texte.
    """
    if value is None:
        return ""
    if isinstance(value, bool):
        return "Oui" if value else "Non"
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return str(value).strip()


class XlsxRows:
    """Petit lecteur compatible avec ``csv.DictReader`` : ``fieldnames`` + itération."""

    def __init__(self, fieldnames: list[str], rows: list[dict]):
        self.fieldnames = fieldnames
        self._rows = rows

    def __iter__(self):
        return iter(self._rows)


PREFERRED_SHEETS = {"referentiel", "produits", "catalogue", "products", "produits_catalogue"}


def _choose_sheet(workbook):
    """La feuille de données du classeur : « Référentiel » P-Connect ou « Produits ».

    Les classeurs P-Connect contiennent aussi « Origine » et « Notice ». Lire la
    première feuille au hasard risquerait d'importer une notice comme un catalogue.
    """
    for sheet in workbook.worksheets:
        if normalize_key(sheet.title) in PREFERRED_SHEETS:
            return sheet
    return workbook.active or (workbook.worksheets[0] if workbook.worksheets else None)


def xlsx_reader(file_stream, *, restkey: str | None = EXTRA_KEY):
    """Lit la feuille de données d'un classeur Excel et rend des lignes nommées.

    La première ligne non vide porte les en-têtes. Les lignes vides sont sautées
    mais ``__ligne_source__`` conserve le numéro Excel réel, pour que le rapport
    d'erreur renvoie le gérant à la bonne ligne de son classeur.
    """
    # openpyxl est déjà livré avec NetPharma+ pour le rapport mensuel : l'import
    # Excel ne tire donc aucune dépendance supplémentaire dans l'installeur.
    from openpyxl import load_workbook

    raw = file_stream.read()
    if isinstance(raw, str):
        raw = raw.encode("utf-8")
    if not raw.startswith(b"PK"):
        raise ValueError(
            "Fichier Excel illisible : envoyez un classeur .xlsx enregistré depuis Excel "
            "(pas un ancien .xls)."
        )

    try:
        with zipfile.ZipFile(io.BytesIO(raw)) as archive:
            entries = archive.infolist()
            if len(entries) > MAX_XLSX_ENTRIES:
                raise ValueError("Classeur Excel trop complexe : simplifiez-le puis réessayez.")
            if sum(entry.file_size for entry in entries) > MAX_XLSX_UNCOMPRESSED:
                raise ValueError("Classeur Excel trop volumineux une fois décompressé.")
    except zipfile.BadZipFile as exc:
        raise ValueError("Fichier Excel illisible : ce n'est pas un classeur .xlsx valide.") from exc

    try:
        workbook = load_workbook(io.BytesIO(raw), read_only=True, data_only=True, keep_links=False)
    except Exception as exc:  # openpyxl lève des erreurs variées sur un fichier corrompu.
        raise ValueError("Fichier Excel illisible : ce n'est pas un classeur .xlsx valide.") from exc

    try:
        sheet = _choose_sheet(workbook)
        if sheet is None:
            raise ValueError("Le classeur Excel ne contient aucune feuille.")
        values = sheet.iter_rows(values_only=True)

        header = None
        header_row = 0
        for number, row in enumerate(values, start=1):
            if any(not _blank(value) for value in row):
                header = row
                header_row = number
                break
        if header is None:
            raise ValueError("Fichier Excel vide.")

        fieldnames = [normalize_key(value) for value in header]
        if not any(fieldnames):
            raise ValueError("Fichier Excel vide.")

        rows: list[dict] = []
        for number, row in enumerate(values, start=header_row + 1):
            if not any(not _blank(value) for value in row):
                continue
            if len(rows) >= MAX_XLSX_ROWS:
                raise ValueError(f"Trop de lignes (max {MAX_XLSX_ROWS}).")
            data: dict = {}
            extra: list[str] = []
            for position, value in enumerate(row):
                text = _cell_text(value)
                if position < len(fieldnames) and fieldnames[position]:
                    data.setdefault(fieldnames[position], text)
                elif text:
                    extra.append(text)
            if extra and restkey:
                data[restkey] = extra
            data[ROW_KEY] = number
            rows.append(data)
        return XlsxRows(fieldnames, rows)
    finally:
        workbook.close()


def table_reader(file_stream, *, restkey: str | None = EXTRA_KEY):
    """Choisit le lecteur Excel ou CSV selon l'extension du fichier envoyé."""
    name = (getattr(file_stream, "name", "") or "").lower()
    if name.endswith(".xlsx"):
        return xlsx_reader(file_stream, restkey=restkey)
    return csv_reader(file_stream, restkey=restkey)


def check_required_columns(fieldnames, required) -> set[str]:
    """Vérifie l'en-tête, insensible à la casse, et rend les colonnes réellement présentes."""
    header = {(name or "").strip().lower() for name in fieldnames}
    missing = set(required) - header
    if missing:
        raise ValueError(f"Colonnes obligatoires absentes : {', '.join(sorted(missing))}")
    return header


def cell(row: dict, key: str, *, default: str = "") -> str:
    """Valeur texte nettoyée d'une ligne ; une colonne absente vaut la valeur par défaut."""
    return (row.get(key) or default).strip()
