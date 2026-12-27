"""Import d'images depuis le poste : on décode les octets, jamais le type déclaré par le navigateur.

Une caisse accepte des visuels (logo de l'entreprise, vignette d'un produit) que le gérant choisit
avec « Parcourir ». Le fichier arrive par HTTP : son nom et son Content-Type sont ce que le client a
bien voulu dire. Une image valide est ré-encodée par Pillow : un exécutable renommé, un fichier
polyglotte ou des métadonnées piégées ne sont jamais écrits tels quels sur le serveur.
"""

from __future__ import annotations

from io import BytesIO

from PIL import Image, ImageOps, UnidentifiedImageError

IMAGE_MAX_BYTES = 2 * 1024 * 1024
RECEIPT_MAX_BYTES = 5 * 1024 * 1024
# Un PNG de 2 Mo peut se décompresser en milliards de pixels et épuiser la mémoire du poste.
IMAGE_MAX_PIXELS = 24_000_000

SIGNATURES = (
    (b"\xff\xd8\xff", "image/jpeg", ".jpg"),
    (b"\x89PNG\r\n\x1a\n", "image/png", ".png"),
)


def detect_image(content: bytes) -> tuple[str | None, str | None]:
    """(type MIME, extension) d'après les premiers octets, ou (None, None)."""
    for signature, content_type, extension in SIGNATURES:
        if content.startswith(signature):
            return content_type, extension
    return None, None


def _reject(code: str, message: str):
    return None, (code, message), None


def read_image(upload, field: str):
    """Vérifie et ré-encode une image reçue ; répond (extension, None, octets) ou (None, erreur, None)."""
    if upload is None:
        return _reject("missing_file", f"Aucune image reçue (champ « {field} »).")
    if upload.size > IMAGE_MAX_BYTES:
        return _reject("file_too_large", "Image trop volumineuse : 2 Mo maximum.")

    content = upload.read()
    upload.seek(0)
    try:
        with Image.open(BytesIO(content)) as image:
            image_format = image.format
            if image_format not in {"PNG", "JPEG"}:
                return _reject("invalid_image", "Format non supporté : envoyez une image PNG ou JPEG.")
            width, height = image.size
            if width <= 0 or height <= 0 or width * height > IMAGE_MAX_PIXELS:
                return _reject("invalid_image", "Image trop grande : réduisez-la avant de l’envoyer.")
            # `load()` force le décodage complet dans la limite de pixels ci-dessus.
            image.load()
            image = ImageOps.exif_transpose(image)
            output = BytesIO()
            if image_format == "PNG":
                has_alpha = image.mode in {"RGBA", "LA"} or (
                    image.mode == "P" and "transparency" in image.info
                )
                image.convert("RGBA" if has_alpha else "RGB").save(output, format="PNG", optimize=True)
                extension = ".png"
            else:
                image.convert("RGB").save(output, format="JPEG", quality=88, optimize=True)
                extension = ".jpg"
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError):
        return _reject("invalid_image", "Fichier image illisible : envoyez une image PNG ou JPEG.")
    return extension, None, output.getvalue()


def read_receipt(upload, field: str = "file"):
    """Justificatif de dépense : photo PNG/JPEG ré-encodée (2 Mo) ou PDF authentique (5 Mo)."""
    if upload is None:
        return _reject("missing_file", "Aucun justificatif reçu : choisissez une photo ou un PDF.")
    if not upload.size:
        return _reject("empty_file", "Le justificatif choisi est vide.")
    if upload.size > RECEIPT_MAX_BYTES:
        return _reject(
            "file_too_large", "Justificatif trop volumineux : 5 Mo maximum (2 Mo pour une image)."
        )

    head = upload.read(8)
    upload.seek(0)
    if head.startswith(b"%PDF-"):
        content = upload.read()
        upload.seek(0)
        if b"%%EOF" not in content[-1024:]:
            return _reject("invalid_pdf", "Fichier PDF illisible ou incomplet : renvoyez le document original.")
        return ".pdf", None, content

    return read_image(upload, field)
