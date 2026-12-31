"""Validation et stockage des pièces du dossier produit.

Le navigateur ne décide ni du type ni de l'extension : on lit les octets, on vérifie la
signature réelle (PDF, PNG ou JPEG), on borne la taille et on range le fichier sous un nom
uuid. Le téléchargement repart toujours en pièce jointe, jamais rendu dans la page.
"""

from __future__ import annotations

from io import BytesIO
from pathlib import Path

from PIL import Image, UnidentifiedImageError

DOCUMENT_MAX_BYTES = 10 * 1024 * 1024
DOCUMENT_MAX_PIXELS = 24_000_000
ALLOWED_DOC_TYPES = {"notice", "amm", "certificate", "photo", "price_list", "other"}


def _png() -> tuple[str, str, str]:
    return "image/png", ".png", "PNG"


def _jpeg() -> tuple[str, str, str]:
    return "image/jpeg", ".jpg", "JPEG"


def _pdf() -> tuple[str, str, str]:
    return "application/pdf", ".pdf", "PDF"


def detect_document(content: bytes) -> tuple[str, str, str]:
    """Répond (type MIME, extension, format) ou lève ValueError avec un message lisible."""
    if not content:
        raise ValueError("Fichier vide.")
    if len(content) > DOCUMENT_MAX_BYTES:
        raise ValueError("Document trop volumineux : 10 Mo maximum.")
    if b"%PDF-" in content[:1024] and len(content) >= 8:
        mime, extension, kind = _pdf()
        return mime, extension, kind
    if content.startswith(b"\x89PNG\r\n\x1a\n"):
        mime, extension, kind = _png()
    elif content.startswith(b"\xff\xd8\xff"):
        mime, extension, kind = _jpeg()
    else:
        raise ValueError("Format non supporté : envoyez un PDF, une image PNG ou JPEG.")
    try:
        with Image.open(BytesIO(content)) as image:
            if image.format != kind:
                raise ValueError("Le contenu de l'image ne correspond pas à son format.")
            width, height = image.size
            if width <= 0 or height <= 0 or width * height > DOCUMENT_MAX_PIXELS:
                raise ValueError("Image trop grande : réduisez-la avant de l'envoyer.")
            image.load()
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError) as exc:
        raise ValueError("Fichier image illisible : envoyez une image PNG ou JPEG.") from exc
    return mime, extension, kind


def clean_original_name(filename: str) -> str:
    name = Path(str(filename or "document")).name
    name = "".join(ch for ch in name if ch.isprintable() and ch not in '<>:"/\\|?*')
    return name.strip()[:255] or "document"


def clean_doc_type(raw: str) -> str:
    value = str(raw or "other").strip().lower()
    return value if value in ALLOWED_DOC_TYPES else "other"


def default_title(original_name: str, fallback: str) -> str:
    stem = Path(original_name).stem.strip()
    return (stem or fallback)[:160]
