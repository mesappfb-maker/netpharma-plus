"""Fiche produit imprimable en PDF : identification structurée et dossier documentaire.

La fiche ne contient ni prix d'achat, ni posologie inventée : elle reprend uniquement les
informations d'identification portées par la fiche et la liste des pièces jointes. Les champs
absents sont affichés « à compléter » pour que le pharmacien sache ce qui reste à documenter.
"""

from __future__ import annotations

import html
from io import BytesIO

from django.utils import timezone
from reportlab.lib import colors
from reportlab.lib.enums import TA_RIGHT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle


def _escape(value, fallback="À compléter") -> str:
    text = " ".join(str(value or "").split()).strip()
    return html.escape(text or fallback)


def _date(value) -> str:
    if not value:
        return "—"
    try:
        return value.strftime("%d/%m/%Y %H:%M")
    except AttributeError:
        return str(value)


def _size(size: int) -> str:
    if not size:
        return "—"
    if size < 1024:
        return f"{size} o"
    if size < 1024 * 1024:
        return f"{size / 1024:.0f} Ko"
    return f"{size / (1024 * 1024):.1f} Mo"


DOC_TYPE_LABELS = {
    "notice": "Notice / prospectus",
    "amm": "AMM / autorisation",
    "certificate": "Certificat / analyse",
    "photo": "Photo / emballage",
    "price_list": "Liste de prix fournisseur",
    "other": "Autre pièce",
}


def build_product_fiche_pdf(product) -> bytes:
    buffer = BytesIO()
    document = SimpleDocTemplate(
        buffer,
        pagesize=A4,
        leftMargin=16 * mm,
        rightMargin=16 * mm,
        topMargin=15 * mm,
        bottomMargin=16 * mm,
        title=f"Fiche produit — {product.name}",
        author=product.company.name if product.company_id else "NetPharma+",
    )

    base = getSampleStyleSheet()["Normal"]
    ink = colors.HexColor("#0f172a")
    slate = colors.HexColor("#475569")
    line = colors.HexColor("#e2e8f0")
    sand = colors.HexColor("#f8fafc")
    brand = colors.HexColor("#0f766e")
    title = ParagraphStyle("title", parent=base, fontName="Helvetica-Bold", fontSize=15, leading=18, textColor=ink)
    label = ParagraphStyle("label", parent=base, fontName="Helvetica-Bold", fontSize=7.4, leading=9, textColor=slate)
    value = ParagraphStyle("value", parent=base, fontSize=8.8, leading=11.2, textColor=ink)
    small = ParagraphStyle("small", parent=base, fontSize=7.6, leading=10, textColor=slate)
    small_right = ParagraphStyle("small_right", parent=small, alignment=TA_RIGHT)
    section = ParagraphStyle(
        "section", parent=base, fontName="Helvetica-Bold", fontSize=9.6, leading=12, textColor=brand,
        spaceBefore=8, spaceAfter=4,
    )
    warning = ParagraphStyle("warning", parent=base, fontSize=8.2, leading=11, textColor=colors.HexColor("#92400e"))

    def p(text: str, style=value) -> Paragraph:
        return Paragraph(text, style)

    story = []
    header = Table(
        [
            [
                [p(_escape(product.name), title), p(f"Référence produit #{product.pk} · {_escape(product.category.name if product.category_id else '', 'Non classée')}", small)],
                [
                    p("FICHE PRODUIT", title),
                    p(f"Édité le {_date(timezone.now())}", small_right),
                ],
            ]
        ],
        colWidths=[118 * mm, 60 * mm],
    )
    header.setStyle(
        TableStyle(
            [
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LINEBELOW", (0, 0), (-1, -1), 1.2, brand),
                ("LEFTPADDING", (0, 0), (-1, -1), 0),
                ("RIGHTPADDING", (0, 0), (-1, -1), 0),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 8),
            ]
        )
    )
    story.append(header)
    story.append(Spacer(1, 6))

    documents = list(product.documents.all().order_by("-created_at"))
    variants = list(product.variants.all().order_by("-is_default", "id"))
    barcodes = []
    skus = []
    for variant in variants:
        if variant.barcode and variant.barcode not in barcodes:
            barcodes.append(variant.barcode)
        if variant.sku and variant.sku not in skus:
            skus.append(variant.sku)
    verification = product.get_verification_status_display()
    doc_status = f"{len(documents)} pièce(s) jointe(s)" if documents else "À compléter — aucune pièce jointe"
    status_line = (
        f"<b>Vérification source :</b> {_escape(verification)} &nbsp;&nbsp;·&nbsp;&nbsp; "
        f"<b>Dossier documentaire :</b> {_escape(doc_status)}"
    )
    story.append(
        Table(
            [[p(status_line, small)]],
            colWidths=[178 * mm],
            style=TableStyle(
                [
                    ("BACKGROUND", (0, 0), (-1, -1), sand),
                    ("BOX", (0, 0), (-1, -1), 0.5, line),
                    ("LEFTPADDING", (0, 0), (-1, -1), 8),
                    ("RIGHTPADDING", (0, 0), (-1, -1), 8),
                    ("TOPPADDING", (0, 0), (-1, -1), 6),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
                ]
            ),
        )
    )

    story.append(p("Identification pharmaceutique", section))
    identity_rows = [
        ("Dénomination commune (DCI)", _escape(product.dci)),
        ("Dosage", _escape(product.dosage)),
        ("Forme galénique", _escape(product.form)),
        ("Marque / laboratoire", _escape(product.brand)),
        ("Conditionnement", _escape(product.packaging)),
        ("Catégorie / rayon", _escape(product.category.name if product.category_id else "", "Non classée")),
        ("Mode de vente", product.get_sale_mode_display() or "À compléter"),
        ("Taille du colis source", str(product.package_size) if product.package_size else "À compléter"),
        ("Code-barres", ", ".join(barcodes) or "À compléter"),
        ("SKU variante(s)", ", ".join(skus) or "À compléter"),
        ("Référence catalogue", _escape(product.reference_id)),
        ("AMM", _escape(product.amm_number)),
        ("Document AMM", _escape(product.amm_document)),
    ]
    table_rows = []
    for index in range(0, len(identity_rows), 2):
        left = identity_rows[index]
        right = identity_rows[index + 1] if index + 1 < len(identity_rows) else ("", "")
        table_rows.append(
            [
                p(left[0], label),
                p(left[1], value),
                p(right[0], label),
                p(right[1], value),
            ]
        )
    identity = Table(table_rows, colWidths=[38 * mm, 51 * mm, 38 * mm, 51 * mm])
    identity.setStyle(
        TableStyle(
            [
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("GRID", (0, 0), (-1, -1), 0.35, line),
                ("BACKGROUND", (0, 0), (0, -1), sand),
                ("BACKGROUND", (2, 0), (2, -1), sand),
                ("LEFTPADDING", (0, 0), (-1, -1), 5),
                ("RIGHTPADDING", (0, 0), (-1, -1), 5),
                ("TOPPADDING", (0, 0), (-1, -1), 4),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
            ]
        )
    )
    story.append(identity)

    story.append(p("Traçabilité de la source", section))
    trace_rows = [
        ("Document source", _escape(product.reference_source)),
        ("Référence / item", _escape(product.reference_item)),
        ("Page", _escape(product.reference_page, "—")),
        ("Statut de vérification", _escape(verification)),
    ]
    trace = Table(
        [[p(heading, label), p(content, value)] for heading, content in trace_rows],
        colWidths=[42 * mm, 136 * mm],
    )
    trace.setStyle(
        TableStyle(
            [
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("GRID", (0, 0), (-1, -1), 0.35, line),
                ("BACKGROUND", (0, 0), (0, -1), sand),
                ("LEFTPADDING", (0, 0), (-1, -1), 5),
                ("RIGHTPADDING", (0, 0), (-1, -1), 5),
                ("TOPPADDING", (0, 0), (-1, -1), 4),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
            ]
        )
    )
    story.append(trace)
    if product.catalog_note:
        story.append(Spacer(1, 4))
        story.append(p(f"<b>Note de source :</b> {_escape(product.catalog_note)}", small))

    story.append(p("Dossier documentaire", section))
    if documents:
        doc_rows = [
            [p("Type", label), p("Titre / pièce", label), p("Source", label), p("Ajoutée le", label), p("Taille", label)]
        ]
        for item in documents:
            doc_rows.append(
                [
                    p(_escape(DOC_TYPE_LABELS.get(item.doc_type, item.doc_type), "Autre")),
                    p(
                        f"<b>{_escape(item.title, 'Sans titre')}</b><br/>"
                        f"<font color='#64748b'>{_escape(item.original_name, '')}</font>",
                        small,
                    ),
                    p(_escape(item.source_reference, "—"), small),
                    p(_date(item.created_at), small),
                    p(_size(item.size), small),
                ]
            )
        docs_table = Table(doc_rows, colWidths=[31 * mm, 70 * mm, 40 * mm, 23 * mm, 14 * mm], repeatRows=1)
        docs_table.setStyle(
            TableStyle(
                [
                    ("VALIGN", (0, 0), (-1, -1), "TOP"),
                    ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#334155")),
                    ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
                    ("GRID", (0, 0), (-1, -1), 0.35, line),
                    ("LEFTPADDING", (0, 0), (-1, -1), 4),
                    ("RIGHTPADDING", (0, 0), (-1, -1), 4),
                    ("TOPPADDING", (0, 0), (-1, -1), 4),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
                ]
            )
        )
        # Le texte de l'en-tête du tableau doit être blanc : on remplace les styles des cellules.
        header_style = ParagraphStyle("doc_header", parent=label, textColor=colors.white)
        for cell in doc_rows[0]:
            cell.style = header_style
        story.append(docs_table)
    else:
        story.append(
            Table(
                [[p("Aucune pièce jointe pour ce produit. Documentation à compléter : joignez la notice, l'AMM ou l'analyse validée depuis l'onglet « Dossier » de la fiche produit.", warning)]],
                colWidths=[178 * mm],
                style=TableStyle(
                    [
                        ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#fffbeb")),
                        ("BOX", (0, 0), (-1, -1), 0.6, colors.HexColor("#fcd34d")),
                        ("LEFTPADDING", (0, 0), (-1, -1), 8),
                        ("RIGHTPADDING", (0, 0), (-1, -1), 8),
                        ("TOPPADDING", (0, 0), (-1, -1), 6),
                        ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
                    ]
                ),
            )
        )

    story.append(Spacer(1, 10))
    story.append(
        p(
            "<b>Avertissement.</b> NetPharma+ n'invente ni posologie, ni indication, ni contre-indication. "
            "Cette fiche rassemble l'identification issue du catalogue de référence et les pièces "
            "jointes déposées par l'officine. Les mentions « À compléter » doivent être renseignées "
            "à partir de sources officielles validées (notice, AMM, documentation professionnelle) "
            "avant toute utilisation comme support de conseil.",
            small,
        )
    )

    def footer(canvas, doc):
        canvas.saveState()
        canvas.setStrokeColor(line)
        canvas.setLineWidth(0.4)
        canvas.line(16 * mm, 12 * mm, A4[0] - 16 * mm, 12 * mm)
        canvas.setFont("Helvetica", 7)
        canvas.setFillColor(slate)
        canvas.drawString(16 * mm, 8 * mm, f"NetPharma+ · Fiche produit #{product.pk} · {product.name[:70]}")
        canvas.drawRightString(A4[0] - 16 * mm, 8 * mm, f"Page {doc.page}")
        canvas.restoreState()

    document.build(story, onFirstPage=footer, onLaterPages=footer)
    return buffer.getvalue()
