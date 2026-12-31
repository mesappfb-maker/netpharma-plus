"""Génère le catalogue de référence NetPharma+ 1.1.3 depuis le dictionnaire enrichi.

Le catalogue livré est dédoublonné : deux lignes dont le nom normalisé est identique et dont
dosage / forme / conditionnement sont compatibles (égaux ou l'un des deux vide) sont fusionnées.
Les codes-barres distincts sont conservés dans ``alternate_barcodes`` ; le premier reste le code
principal importé sur la variante. Les formes galéniques sont abrégées (« Poudre pour solution
injectable » → « PDR INJ ») pour garder des libellés courts sur les factures et les tickets.
Aucun prix, aucune posologie et aucune indication ne sont inventés : les champs absents restent
vides et la fiche est marquée « à compléter » dans l'app.
"""

from __future__ import annotations

import gzip
import json
import re
import sys
import unicodedata
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

from products.presentations import abbreviate_form  # noqa: E402

DEFAULT_SOURCE = Path(
    r"C:\Users\Administrateur\Documents\Qoder\2026-12-19\c9ef67ea\outputs\Pharmacaisse_dictionnaire_produits.json"
)
BUNDLE_PATH = ROOT / "backend" / "products" / "data" / "catalogue_reference.json.gz"
DELIVERY_XLSX = (
    ROOT / "livraison" / "NetPharmaPlus-1.1.3" / "catalogue-reference"
    / "Catalogue-reference-NetPharmaPlus-1.1.3.xlsx"
)

NON_ALNUM = re.compile(r"[^A-Z0-9]+")


def norm_key(value) -> str:
    text = unicodedata.normalize("NFKD", str(value or "")).encode("ascii", "ignore").decode().upper()
    return NON_ALNUM.sub(" ", text).strip()


def signature(value) -> str:
    """Clé de comparaison : casse, accents, espaces et ponctuation indifférents.

    La frontière chiffre/lettre est marquée (« 250mg » = « 250 mg ») tandis que la virgule
    ou le point décimal reste un séparateur (« 1,5 % » = « 1 5 % », distinct de « 15 % »).
    """
    text = norm_key(value)
    text = re.sub(r"(?<=[0-9])(?=[A-Z])|(?<=[A-Z])(?=[0-9])", " ", text)
    return " ".join(text.split())


def clean(value) -> str:
    return " ".join(str(value or "").split()).strip()


def upper_name(value) -> str:
    return clean(value).upper()


def compact(value) -> str:
    return NON_ALNUM.sub("", norm_key(value))


def completeness(row: dict) -> int:
    score = 0
    if row.get("barcode"):
        score += 10
    if row.get("verification") == "verifie":
        score += 5
    for field in ("dosage", "forme", "conditionnement", "marque", "dci"):
        if clean(row.get(field)):
            score += 1
    source = row.get("source") or {}
    if clean(source.get("note")):
        score += 1
    if clean(source.get("amm")):
        score += 2
    if any(ord(ch) > 127 for ch in str(row.get("name") or "")):
        score += 1
    return score


def compatible(a: dict, b: dict) -> bool:
    for field in ("dosage", "forme", "conditionnement"):
        left, right = signature(a.get(field)), signature(b.get(field))
        if left and right and left != right:
            return False
    return True


# Certaines lignes source portent le conditionnement en préfixe et le nom réel entre parenthèses
# (« 1 gélule (Fluconazole 150 mg) ») ; leur DCI recopiait le préfixe (« élule »). On rétablit
# la DCI, le dosage, la forme et le conditionnement à partir du nom entre parenthèses.
PAREN_NAME = re.compile(r"^([^()]+?)\s*\(([^()]+)\)\s*$")
PACKAGING_PREFIX = re.compile(
    r"^(?:(?:BOITE|FLACON|TUBE|POT|SACHET|AMPOULE|STYLO|BOUTEILLE)\s*(?:DE\s+)?)?"
    r"(?:\d+\s*(?:X\s*\d+\s*)?)?"
    r"(?:(?:CP|COMPRIMES?|GELULES?|SACHETS?|AMP(?:OULES?)?|OVULES?|CAPSULES?|SUPPOSITOIRES?|PAIRES?|UNITES?)\s*\.?)?$"
)
PACKAGING_ANCHOR = re.compile(r"[0-9]|BOITE|FLACON|TUBE|POT|SACHET|AMPOULE|STYLO|BOUTEILLE")
INNER_DOSAGE = re.compile(
    r"\d+(?:[.,]\d+)?(?:\s*/\s*\d+(?:[.,]\d+)?)?\s*"
    r"(?:%|mg\s*/\s*ml|mg|mcg|µg|ug|kg|g|ml|l|ui|meq|mmol)(?![A-Za-zÀ-ÿ])",
    re.IGNORECASE,
)
TRAILING_FORM = re.compile(
    r"(?:[\s/]+)(?:CP|COMPRIM[ÉE]S?|G[ÉE]LULES?|CAPSULES?|OVULES?|SUPPOSITOIRES?|SACHETS?|"
    r"AMP(?:OULES?)?|INJECTABLES?|EFFERVESCENTS?|EFFERVESCENTES?|DISPERSIBLES?|ADULTE|ENFANT|"
    r"GYN[ÉE]COLOGIQUES?|VAGINAL(?:ES)?|UNIDOSES?|YEUX|NEZ|BUVABLES?|P[ÉE]DIATRIQUES?|SIROP|"
    r"SUSPENSION|SOLUTION|POMMADE|CR[ÈE]ME)\s*\.?\s*$",
    re.IGNORECASE,
)
NON_DCI_STARTS = ("COMPRESSE", "GANT", "GLUCOMETRE", "PRESERVATIF")


def repair_packaging_row(name: str) -> dict | None:
    match = PAREN_NAME.match(clean(name))
    if not match:
        return None
    prefix, inner = clean(match.group(1)), clean(match.group(2))
    prefix_key = norm_key(prefix)
    if not prefix_key or not PACKAGING_PREFIX.match(prefix_key) or not PACKAGING_ANCHOR.search(prefix_key):
        return None

    dosage_match = INNER_DOSAGE.search(inner)
    dosage = clean(dosage_match.group(0)) if dosage_match else ""
    head = inner[: dosage_match.start()] if dosage_match else inner
    head = head.strip(" -/,")
    while True:
        shortened = TRAILING_FORM.sub("", head).strip(" -/,")
        if shortened == head:
            break
        head = shortened
    dci = "" if norm_key(head).startswith(NON_DCI_STARTS) else head

    form_full = ""
    if re.search(r"\b(CP|COMPRIM[ÉE]S?)\b", prefix_key):
        form_full = "Comprimé"
    elif "GELULE" in prefix_key:
        form_full = "Gélule"
    elif "OVULE" in prefix_key:
        form_full = "Ovule"
    elif "AMP" in prefix_key:
        form_full = "Injectable"
    elif re.search(r"\bOVULES?\b", inner, re.IGNORECASE):
        form_full = "Ovule"
    elif re.search(r"\bCOMPRIM[ÉE]S?\b", inner, re.IGNORECASE):
        form_full = "Comprimé"
    elif re.search(r"\bG[ÉE]LULES?\b", inner, re.IGNORECASE):
        form_full = "Gélule"
    elif re.search(r"\bINJECTABLES?\b", inner, re.IGNORECASE):
        form_full = "Injectable"
    elif re.search(r"\bEFFERVESCENTS?\b", inner, re.IGNORECASE):
        form_full = "Comprimé effervescent"

    packaging = clean(prefix).lower()
    packaging = packaging[:1].upper() + packaging[1:]
    return {"dci": dci, "dosage": dosage, "form_full": form_full, "packaging": packaging}


def build_catalog(source: dict) -> dict:
    raw_rows = source.get("produits") or []
    groups: dict[str, list[dict]] = defaultdict(list)
    for row in raw_rows:
        groups[signature(row.get("name"))].append(row)

    clusters: list[dict] = []
    for rows in groups.values():
        rows = sorted(rows, key=lambda item: (-completeness(item), int(item.get("n") or 0)))
        buckets: list[dict] = []
        for row in rows:
            target = next((bucket for bucket in buckets if compatible(bucket["canonical"], row)), None)
            if target is None:
                buckets.append({"canonical": row, "rows": [row]})
            else:
                target["rows"].append(row)
        for bucket in buckets:
            canonical = dict(bucket["canonical"])
            merged = list(bucket["rows"])
            for other in merged[1:]:
                for field in ("dci", "dosage", "forme", "marque", "conditionnement"):
                    if not clean(canonical.get(field)) and clean(other.get(field)):
                        canonical[field] = other[field]
                source_other = other.get("source") or {}
                source_main = dict(canonical.get("source") or {})
                for key in ("doc", "item", "page", "note", "amm", "ammDoc"):
                    if not clean(source_main.get(key)) and clean(source_other.get(key)):
                        source_main[key] = source_other.get(key)
                canonical["source"] = source_main
                if not canonical.get("barcode") and clean(other.get("barcode")):
                    canonical["barcode"] = other.get("barcode")
                if canonical.get("verification") != "verifie" and other.get("verification") == "verifie":
                    canonical["verification"] = "verifie"
            barcodes = []
            for item in merged:
                code = clean(item.get("barcode"))
                if code and code not in barcodes:
                    barcodes.append(code)
            primary = clean(canonical.get("barcode"))
            if primary in barcodes:
                barcodes.remove(primary)
            clusters.append(
                {
                    "canonical": canonical,
                    "rows": merged,
                    "barcodes": barcodes,
                    "n": min(int(item.get("n") or 0) for item in merged),
                }
            )

    clusters.sort(key=lambda item: (item["n"], upper_name(item["canonical"].get("name"))))
    products = []
    for index, cluster in enumerate(clusters, start=1):
        row = cluster["canonical"]
        source_data = row.get("source") or {}
        dci = clean(row.get("dci"))
        dosage = clean(row.get("dosage"))
        form_full = clean(row.get("forme"))
        packaging = clean(row.get("conditionnement"))
        repaired = repair_packaging_row(clean(row.get("name")))
        if repaired is not None:
            dci = repaired["dci"]
            dosage = repaired["dosage"]
            form_full = form_full or repaired["form_full"]
            packaging = packaging or repaired["packaging"]
        products.append(
            {
                "id": f"REF-{index:05d}",
                "n": cluster["n"],
                "name": upper_name(row.get("name")),
                "category": clean(row.get("category")) or "Autres",
                "barcode": clean(row.get("barcode")),
                "alternate_barcodes": cluster["barcodes"],
                "sale_mode": clean(row.get("saleMode")) or "detail",
                "package_size": int(row.get("packageSize") or 0) or None,
                "dci": dci,
                "dosage": dosage,
                "form": abbreviate_form(form_full),
                "form_full": form_full,
                "brand": clean(row.get("marque")),
                "packaging": packaging,
                "verification": "verifie" if row.get("verification") == "verifie" else "a-confirmer",
                "source": {
                    "doc": clean(source_data.get("doc")),
                    "item": clean(source_data.get("item")),
                    "page": source_data.get("page"),
                    "note": clean(source_data.get("note")),
                    "amm": clean(source_data.get("amm")),
                    "amm_doc": clean(source_data.get("ammDoc")),
                },
                "source_rows": sorted(int(item.get("n") or 0) for item in cluster["rows"]),
            }
        )

    category_counts = Counter(item["category"] for item in products)
    meta = {
        "title": "Catalogue de référence NetPharma+",
        "version": "1.1.3",
        "source_application": source.get("application") or "PharmaCaisse POS",
        "source_package": source.get("package") or "",
        "source_rows": len(raw_rows),
        "total": len(products),
        "duplicates_merged": len(raw_rows) - len(products),
        "categories": [
            {"name": name, "count": count}
            for name, count in sorted(category_counts.items(), key=lambda pair: (-pair[1], pair[0]))
        ],
        "verified": sum(1 for item in products if item["verification"] == "verifie"),
        "to_confirm": sum(1 for item in products if item["verification"] == "a-confirmer"),
        "with_amm": sum(1 for item in products if item["source"]["amm"]),
        "with_barcode": sum(1 for item in products if item["barcode"]),
        "with_dci": sum(1 for item in products if item["dci"]),
        "with_dosage": sum(1 for item in products if item["dosage"]),
        "with_form": sum(1 for item in products if item["form"]),
        "with_brand": sum(1 for item in products if item["brand"]),
        "with_packaging": sum(1 for item in products if item["packaging"]),
        "prices_included": False,
        "clinical_content_included": False,
        "notice": (
            "Référentiel d'identification pharmaceutique. Aucun prix, aucune posologie et aucune "
            "indication ne sont fournis : les champs absents restent à compléter par le pharmacien."
        ),
    }
    return {"meta": meta, "products": products}


def write_bundle(catalog: dict, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = json.dumps(catalog, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    with gzip.open(path, "wb", compresslevel=9) as handle:
        handle.write(payload)
    print(f"Bundle : {path} ({path.stat().st_size:,} octets, {len(catalog['products']):,} références)")


def write_xlsx(catalog: dict, path: Path) -> None:
    import os

    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.utils import get_column_letter

    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Catalogue"
    headers = [
        "Réf. NetPharma+",
        "N° source",
        "Désignation",
        "DCI",
        "Dosage",
        "Forme",
        "Marque",
        "Conditionnement",
        "Catégorie",
        "Code-barres",
        "Codes-barres alternatifs",
        "Mode de vente",
        "Taille colis",
        "Vérification",
        "Source",
        "Référence source",
        "Page",
        "AMM",
        "Document AMM",
        "Note source",
    ]
    sheet.append(headers)
    header_fill = PatternFill("solid", fgColor="0F766E")
    for cell in sheet[1]:
        cell.font = Font(bold=True, color="FFFFFF")
        cell.fill = header_fill
        cell.alignment = Alignment(vertical="center", wrap_text=True)
    for item in catalog["products"]:
        source = item["source"]
        sheet.append(
            [
                item["id"],
                item["n"],
                item["name"],
                item["dci"],
                item["dosage"],
                item["form"],
                item["brand"],
                item["packaging"],
                item["category"],
                item["barcode"],
                ", ".join(item["alternate_barcodes"]),
                "Détail" if item["sale_mode"] == "detail" else "Gros",
                item["package_size"],
                "Vérifié" if item["verification"] == "verifie" else "À confirmer",
                source["doc"],
                source["item"],
                source["page"],
                source["amm"],
                source["amm_doc"],
                source["note"],
            ]
        )
    sheet.freeze_panes = "C2"
    sheet.auto_filter.ref = f"A1:{get_column_letter(len(headers))}{sheet.max_row}"
    widths = [15, 9, 48, 26, 16, 22, 20, 22, 22, 16, 22, 12, 11, 14, 28, 26, 7, 28, 20, 46]
    for index, width in enumerate(widths, start=1):
        sheet.column_dimensions[get_column_letter(index)].width = width

    notes = workbook.create_sheet("Lisez-moi")
    meta = catalog["meta"]
    lines = [
        ["Catalogue de référence NetPharma+ — version 1.1.3"],
        ["Source", meta["source_application"]],
        ["Lignes source", meta["source_rows"]],
        ["Références livrées (doublons fusionnés)", meta["total"]],
        ["Doublons fusionnés", meta["duplicates_merged"]],
        ["Vérifiées", meta["verified"]],
        ["À confirmer", meta["to_confirm"]],
        ["Avec AMM", meta["with_amm"]],
        ["Avec code-barres", meta["with_barcode"]],
        [""],
        ["Aucun prix n'est inclus : l'import dans NetPharma+ laisse les prix à 0, à renseigner avant la première vente."],
        ["Aucune posologie, indication ou contre-indication n'est générée : la fiche produit et le dossier de pièces jointes restent à compléter par un professionnel."],
        ["Dans NetPharma+ : menu Catalogue > Catalogue de référence, recherchez, filtrez, prévisualisez puis importez tout ou une sélection."],
        ["L'import ne crée pas de doublon : correspondance par référence, code-barres puis nom normalisé."],
        ["L'écran Produits permet aussi d'importer un Excel/CSV et d'attacher des documents (notice, AMM, photo, analyse) à chaque produit."],
    ]
    for line in lines:
        notes.append(line)
    notes.column_dimensions["A"].width = 58
    notes.column_dimensions["B"].width = 80
    notes["A1"].font = Font(bold=True, size=13)

    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".tmp")
    workbook.save(temporary)
    try:
        os.replace(temporary, path)
    except PermissionError:
        print(
            f"Classeur ouvert dans Excel : le nouveau fichier est écrit dans {temporary}. "
            "Fermez Excel puis remplacez le classeur livré par ce fichier.",
            file=sys.stderr,
        )
        return
    print(f"Classeur : {path} ({path.stat().st_size:,} octets)")


def main() -> int:
    source_path = Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_SOURCE
    if not source_path.exists():
        print(f"Source introuvable : {source_path}", file=sys.stderr)
        return 2
    source = json.loads(source_path.read_text(encoding="utf-8"))
    catalog = build_catalog(source)
    write_bundle(catalog, BUNDLE_PATH)
    write_xlsx(catalog, DELIVERY_XLSX)
    meta = catalog["meta"]
    print(json.dumps({k: meta[k] for k in ("total", "duplicates_merged", "verified", "to_confirm", "with_amm", "categories")}, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
