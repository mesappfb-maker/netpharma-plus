#!/usr/bin/env python3
"""Publie une version de NetPharma+ dans GitHub Releases avec son manifeste de MAJ auto.

Utilisation (PowerShell ou Git Bash) :

    set GITHUB_TOKEN=...            # jeton GitHub avec accès au dépôt (jamais dans le code)
    python packaging\\publier-release.py --version 1.0.7 --notes "Ce qui change..."

Le script :
1. lit l'installeur livraison\\NetPharmaPlus-<version>\\NetPharmaPlus-Setup-<version>.exe ;
2. calcule SHA-256 et taille, signe le manifeste (RSA PKCS#1 v1.5 / SHA-256) avec la clé
   privée de l'éditeur et écrit manifest.json (format attendu par backend/core/updates.py) ;
3. crée (ou met à jour) la release GitHub v<version> et y joint l'installeur, le manifeste et
   INSTALLEUR-SHA256.txt.

La clé privée de signature ne doit JAMAIS entrer dans le dépôt ni dans le livrable. Par
défaut le script lit ~/.netpharma/update-signing-key.pem (ou --private-key / variable
NETPHARMA_UPDATE_SIGNING_KEY). La clé publique correspondante est embarquée dans
backend/core/update_signing.py : si la clé privée est perdue, les postes déjà livrés ne
pourront plus accepter de mise à jour signée (il faudra une nouvelle clé publique).

Adresse du manifeste pour l'application :
    https://github.com/mesappfb-maker/netpharma-plus/releases/latest/download/manifest.json
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import NoReturn

ROOT = Path(__file__).resolve().parent.parent
REPO_DEFAULT = "mesappfb-maker/netpharma-plus"
API = "https://api.github.com"
UPLOADS = "https://uploads.github.com"


def log(message: str) -> None:
    print(message, flush=True)


def die(message: str) -> NoReturn:
    print(f"ERREUR : {message}", file=sys.stderr, flush=True)
    raise SystemExit(1)


def product_version() -> str:
    text = (ROOT / "backend" / "core" / "product.py").read_text(encoding="utf-8")
    match = re.search(r'VERSION\s*=\s*"([^"]+)"', text)
    if not match:
        die("Impossible de lire VERSION dans backend/core/product.py.")
    return match.group(1).strip()


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest().lower()


_SHA256_DIGEST_INFO_PREFIX = bytes.fromhex("3031300d060960864801650304020105000420")


def _read_tlv(data: bytes, offset: int) -> tuple[int, bytes, int]:
    if offset + 2 > len(data):
        raise ValueError("DER tronqué")
    tag = data[offset]
    length = data[offset + 1]
    offset += 2
    if length & 0x80:
        count = length & 0x7F
        if count == 0 or count > 4 or offset + count > len(data):
            raise ValueError("Longueur DER invalide")
        length = int.from_bytes(data[offset : offset + count], "big")
        offset += count
    end = offset + length
    if end > len(data):
        raise ValueError("DER tronqué")
    return tag, data[offset:end], end


def read_private_key(path: Path) -> tuple[int, int, int]:
    """Lit une clé privée RSA PKCS#1 (-----BEGIN RSA PRIVATE KEY-----) et renvoie (n, e, d)."""
    if not path.is_file():
        die(
            f"Clé privée de signature introuvable : {path} — "
            "générez-la une fois avec : openssl genrsa -traditional -out <chemin> 3072 "
            "(elle ne doit jamais être copiée dans le dépôt)."
        )
    text = path.read_text(encoding="utf-8")
    if "-----BEGIN RSA PRIVATE KEY-----" not in text:
        die(
            "Format de clé privée non reconnu : une clé RSA PKCS#1 est attendue "
            "(commençant par -----BEGIN RSA PRIVATE KEY-----)."
        )
    body = text.split("-----BEGIN RSA PRIVATE KEY-----", 1)[1].split("-----END RSA PRIVATE KEY-----", 1)[0]
    try:
        der = base64.b64decode("".join(line.strip() for line in body.splitlines() if line.strip()), validate=True)
        tag, rsa, _ = _read_tlv(der, 0)
        if tag != 0x30:
            raise ValueError("SEQUENCE attendue")
        tag, _version, offset = _read_tlv(rsa, 0)
        tag, raw_n, offset = _read_tlv(rsa, offset)
        if tag != 0x02:
            raise ValueError("module attendu")
        tag, raw_e, offset = _read_tlv(rsa, offset)
        if tag != 0x02:
            raise ValueError("exposant public attendu")
        tag, raw_d, _ = _read_tlv(rsa, offset)
        if tag != 0x02:
            raise ValueError("exposant privé attendu")
    except ValueError as error:
        die(f"Clé privée de signature illisible : {error}")
    return int.from_bytes(raw_n, "big"), int.from_bytes(raw_e, "big"), int.from_bytes(raw_d, "big")


def sign_payload(version: str, sha256: str, size: int, n: int, e: int, d: int) -> str:
    """Signature RSA PKCS#1 v1.5 / SHA-256 du manifeste (même message que backend/core/update_signing.py)."""
    key_length = (n.bit_length() + 7) // 8
    message = chr(10).join(["netpharma-update-v1", version.strip(), sha256.strip().lower(), str(int(size)), ""])
    digest = hashlib.sha256(message.encode("ascii")).digest()
    digest_info = _SHA256_DIGEST_INFO_PREFIX + digest
    padding_length = key_length - len(digest_info) - 3
    if padding_length < 8:
        die("Clé de signature trop courte (2048 bits minimum).")
    encoded = bytes([0, 1]) + bytes([255]) * padding_length + bytes([0]) + digest_info
    signature_int = pow(int.from_bytes(encoded, "big"), d, n)
    if pow(signature_int, e, n) != int.from_bytes(encoded, "big"):
        die("Autovérification de la signature échouée : la clé privée est incohérente.")
    return base64.b64encode(signature_int.to_bytes(key_length, "big")).decode("ascii")


def request_json(method: str, url: str, token: str, payload: dict | None = None, expect: tuple[int, ...] = (200,)):
    headers = {
        "Authorization": f"Bearer {token}",
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "NetPharmaPlus-release-publisher",
    }
    body = None
    if payload is not None:
        body = json.dumps(payload).encode("utf-8")
        headers["Content-Type"] = "application/json"
    request = urllib.request.Request(url, data=body, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            raw = response.read()
            return response.status, (json.loads(raw.decode("utf-8")) if raw else None)
    except urllib.error.HTTPError as error:
        detail = error.read().decode("utf-8", "replace")
        if error.code in expect:
            try:
                return error.code, json.loads(detail) if detail else None
            except ValueError:
                return error.code, None
        die(f"GitHub a répondu {error.code} pour {method} {url} : {detail[:500]}")
    except urllib.error.URLError as error:
        die(f"GitHub est injoignable ({error.reason}).")


def upload_asset(upload_url: str, token: str, path: Path) -> None:
    separator = "&" if "?" in upload_url else "?"
    url = f"{upload_url}{separator}name={urllib.parse.quote(path.name)}"
    size = path.stat().st_size
    headers = {
        "Authorization": f"Bearer {token}",
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "NetPharmaPlus-release-publisher",
        "Content-Type": "application/octet-stream",
        "Content-Length": str(size),
    }
    log(f"  Envoi de {path.name} ({size / (1024 * 1024):.1f} Mo)...")
    with path.open("rb") as handle:
        request = urllib.request.Request(url, data=handle, headers=headers, method="POST")
        try:
            with urllib.request.urlopen(request, timeout=300) as response:
                if response.status not in (200, 201):
                    die(f"Envoi de {path.name} refusé (HTTP {response.status}).")
        except urllib.error.HTTPError as error:
            detail = error.read().decode("utf-8", "replace")
            die(f"Envoi de {path.name} refusé (HTTP {error.code}) : {detail[:400]}")
        except urllib.error.URLError as error:
            die(f"Envoi de {path.name} interrompu : {error.reason}")


def create_release(token: str, repo: str, tag: str, title: str, notes: str, target: str) -> dict:
    status, release = request_json(
        "GET", f"{API}/repos/{repo}/releases/tags/{tag}", token, expect=(200, 404)
    )
    data = {
        "name": title,
        "body": notes,
        "draft": False,
        "prerelease": False,
        "make_latest": "true",
    }
    if status == 404:
        log(f"Création de la release {tag}...")
        _, release = request_json(
            "POST",
            f"{API}/repos/{repo}/releases",
            token,
            {"tag_name": tag, "target_commitish": target, **data},
            expect=(201,),
        )
    else:
        log(f"Mise à jour de la release existante {tag}...")
        _, release = request_json(
            "PATCH",
            f"{API}/repos/{repo}/releases/{release['id']}",
            token,
            data,
            expect=(200,),
        )
    return release


def delete_asset(release: dict, token: str, name: str) -> None:
    for asset in release.get("assets") or []:
        if asset.get("name") == name:
            log(f"  Remplacement de l'actif existant {name}...")
            request_json("DELETE", asset["url"], token, expect=(204, 200))


def main() -> None:
    parser = argparse.ArgumentParser(description="Publier NetPharma+ dans GitHub Releases.")
    parser.add_argument("--version", default="", help="Version à publier (défaut : celle du code).")
    parser.add_argument("--notes", default="", help="Notes de version affichées dans l'application.")
    parser.add_argument("--notes-file", default="", help="Fichier texte contenant les notes de version.")
    parser.add_argument("--repo", default=REPO_DEFAULT, help="Dépôt GitHub propriétaire/nom.")
    parser.add_argument("--target", default="main", help="Branche ou commit pour le tag créé.")
    parser.add_argument("--installer", default="", help="Chemin explicite vers l'installeur .exe.")
    parser.add_argument(
        "--private-key",
        default="",
        help="Clé privée RSA PKCS#1 de signature (défaut : NETPHARMA_UPDATE_SIGNING_KEY ou ~/.netpharma/update-signing-key.pem).",
    )
    args = parser.parse_args()

    token = (os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN") or "").strip()
    if not token:
        die(
            "Jeton GitHub manquant. Définissez la variable d'environnement GITHUB_TOKEN "
            "(jeton personnel avec accès au dépôt), jamais dans un fichier du projet."
        )

    version = (args.version or product_version()).strip().lstrip("v")
    if not re.fullmatch(r"\d+\.\d+\.\d+(?:\.\d+)?", version):
        die(f"Version invalide : {version!r} (format attendu : 1.2.3 ou 1.2.3.1).")

    folder = ROOT / "livraison" / f"NetPharmaPlus-{version}"
    installer = Path(args.installer) if args.installer else folder / f"NetPharmaPlus-Setup-{version}.exe"
    if not installer.is_file():
        die(
            f"Installeur introuvable : {installer}\n"
            "Lancez d'abord : powershell -ExecutionPolicy Bypass -File packaging\\construire-installeur.ps1"
        )
    expected_name = f"NetPharmaPlus-Setup-{version}.exe"
    if installer.name != expected_name:
        die(
            f"Le nom de l'installeur ({installer.name}) ne correspond pas à la version publiée "
            f"({expected_name})."
        )

    notes = args.notes.strip()
    if args.notes_file:
        notes = Path(args.notes_file).read_text(encoding="utf-8").strip()
    if not notes:
        notes = f"NetPharma+ {version}."

    key_path = Path(
        args.private_key
        or os.environ.get("NETPHARMA_UPDATE_SIGNING_KEY")
        or (Path.home() / ".netpharma" / "update-signing-key.pem")
    ).expanduser()
    n, e, d = read_private_key(key_path)
    if n.bit_length() < 2048:
        die(f"Clé de signature trop courte ({n.bit_length()} bits) : 2048 bits minimum.")

    log(f"Empreinte SHA-256 de {installer.name}...")
    digest = sha256_file(installer)
    size = installer.stat().st_size
    signature = sign_payload(version, digest, size, n, e, d)
    manifest = {
        "version": version,
        "installer_url": installer.name,
        "sha256": digest,
        "size": size,
        "notes": notes[:4000],
        "signature": signature,
    }
    manifest_path = folder / "manifest.json"
    manifest_path.parent.mkdir(parents=True, exist_ok=True)
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    sha_file = folder / "INSTALLEUR-SHA256.txt"
    # Toujours réécrire le sidecar : une reconstruction du même numéro de version ne doit pas
    # publier l'ancienne empreinte à côté du nouvel installeur.
    sha_file.write_text(
        f"{installer.name}  -  {round(size / (1024 * 1024), 1)} Mo\nSHA-256 : {digest}\n",
        encoding="utf-8",
    )

    tag = f"v{version}"
    title = f"v{version}"
    release = create_release(token, args.repo, tag, title, notes, args.target)

    assets = [installer, manifest_path, sha_file]
    for asset_path in assets:
        delete_asset(release, token, asset_path.name)
    upload_url = release["upload_url"].split("{", 1)[0]
    for asset_path in assets:
        upload_asset(upload_url, token, asset_path)

    page = f"https://github.com/{args.repo}/releases/tag/{tag}"
    manifest_url = f"https://github.com/{args.repo}/releases/latest/download/manifest.json"
    log("")
    log(f"Release publiée : {page}")
    log(f"Manifeste MAJ   : {manifest_url}")
    log(f"SHA-256         : {digest}")
    log(f"Signature       : RSA-{n.bit_length()} (manifeste vérifié par la clé publique embarquée)")


if __name__ == "__main__":
    main()
