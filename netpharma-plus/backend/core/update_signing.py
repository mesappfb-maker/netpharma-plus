"""Vérification de la signature RSA des manifestes de mise à jour.

Le manifeste publié dans GitHub Releases est signé par la clé privée de l'éditeur (jamais
présente dans le dépôt ni sur les postes clients). L'application embarque uniquement la clé
publique ci-dessous et refuse tout manifeste non signé, ou dont la signature ne couvre pas
exactement la version, l'empreinte SHA-256 et la taille de l'installeur.

RSA PKCS#1 v1.5 + SHA-256 en Python pur : la vérification n'utilise que l'exposant public,
ne dépend d'aucune bibliothèque externe et reste instantanée.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import hmac

# Clé publique de signature des manifestes. Rotation par version de transition : voir
# docs/PRODUCTION.md §7 « Rotation de la clé de signature des mises à jour ».
UPDATE_PUBLIC_KEY_PEM = """-----BEGIN PUBLIC KEY-----
MIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEAmgH3G5OzxTUK21uOfc+9
tdYoyIYlBLy6akodWXXpzY/txUGSCJ20tEDazTx7+OwzUant6ebfs4rLUKpKicSu
VIKxhE2YKEEZBfv43Pmm41unN5MgT0dztpHac6I1cwuPM2rxZLMo4ym98+uA4uhy
nkBnwCViIKP7vAs+5v8ZDBhetfwEAVFe74HCzBY6FlmtrVCyoU4mfbxVy6xuJAbx
sSvzoLJ/am/dtxcrJWGbX9O8q+WjhmdWW5yJMnuyh3Z8wpqUMw0RG+46T8G6dfpY
UWzVy48NIQtiDKaYJyr+56xxat8yIU2OQO8RnrYdpT9mAjq0JmoPdibLaUfPU6+v
dH0UVB5vxDf1EF6TmThZwT8AHMyOEqcbCzf2YeTqtrBfley1y3ohBlB3ThLNN0gu
mlV5Hq/MARR+KIhiz0HhDC2bzrNVAUrBpeiS/upnc0G32ByBd4nYN/MSRIMW9X+j
H7Qcv27SUh8wZmyZRj+zrQbGZEdqNWpHybW9TgoN+YgRAgMBAAE=
-----END PUBLIC KEY-----"""

_SHA256_DIGEST_INFO_PREFIX = bytes.fromhex("3031300d060960864801650304020105000420")


def canonical_payload(version: str, sha256: str, size: int) -> bytes:
    """Message signé : format strict, une ligne par champ, sans ambiguïté."""
    return (
        f"netpharma-update-v1\n{str(version).strip()}\n{str(sha256).strip().lower()}\n{int(size)}\n"
    ).encode("ascii")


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


def parse_public_key(pem: str) -> tuple[int, int]:
    """Extrait (n, e) d'une clé publique RSA au format PEM SubjectPublicKeyInfo."""
    lines = [
        line.strip()
        for line in str(pem or "").splitlines()
        if line.strip() and not line.strip().startswith("-----")
    ]
    der = base64.b64decode("".join(lines), validate=True)
    tag, spki, _ = _read_tlv(der, 0)
    if tag != 0x30:
        raise ValueError("SPKI attendu")
    tag, _algorithm, offset = _read_tlv(spki, 0)
    if tag != 0x30:
        raise ValueError("Algorithme attendu")
    tag, bit_string, _ = _read_tlv(spki, offset)
    if tag != 0x03 or not bit_string or bit_string[0] != 0:
        raise ValueError("BIT STRING attendu")
    tag, rsa_key, _ = _read_tlv(bit_string[1:], 0)
    if tag != 0x30:
        raise ValueError("Clé RSA attendue")
    tag, raw_n, offset = _read_tlv(rsa_key, 0)
    if tag != 0x02:
        raise ValueError("Module attendu")
    tag, raw_e, _ = _read_tlv(rsa_key, offset)
    if tag != 0x02:
        raise ValueError("Exposant attendu")
    return int.from_bytes(raw_n, "big"), int.from_bytes(raw_e, "big")


def _encoded_digest(digest: bytes, key_length: int) -> bytes:
    payload = _SHA256_DIGEST_INFO_PREFIX + digest
    padding_length = key_length - len(payload) - 3
    if padding_length < 8:
        raise ValueError("Clé trop courte")
    return b"\x00\x01" + b"\xff" * padding_length + b"\x00" + payload


def verify_signature(
    version: str,
    sha256: str,
    size: int,
    signature_b64: str,
    public_key_pem: str | None = None,
) -> bool:
    """Vrai uniquement si la signature correspond à ce manifeste et à la clé de l'éditeur."""
    try:
        n, e = parse_public_key(public_key_pem or UPDATE_PUBLIC_KEY_PEM)
        key_length = (n.bit_length() + 7) // 8
        signature = base64.b64decode(str(signature_b64 or "").strip(), validate=True)
        if len(signature) != key_length:
            return False
        digest = hashlib.sha256(canonical_payload(version, sha256, size)).digest()
        expected = _encoded_digest(digest, key_length)
        actual = pow(int.from_bytes(signature, "big"), e, n).to_bytes(key_length, "big")
        return hmac.compare_digest(actual, expected)
    except (ValueError, TypeError, binascii.Error, OverflowError):
        return False
