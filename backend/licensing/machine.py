"""Code machine stable d'une installation NetPharma+.

Le code affiché au client (``NPHA-M-XXXX-XXXX-XXXX``) est dérivé du MachineGuid Windows par
hachage : il identifie l'installation sans exposer l'identifiant brut de la machine. C'est ce
code qui est inscrit dans la licence signée par l'éditeur.
"""

from __future__ import annotations

import hashlib
import os
import platform
import uuid
from pathlib import Path

MACHINE_CODE_PREFIX = "NPHA-M"
_SALT = "netpharma-machine-v1:"


def raw_machine_id() -> str:
    """Identifiant matériel brut : MachineGuid Windows, machine-id Linux, sinon nom + MAC."""
    if os.name == "nt":
        try:
            import winreg

            with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\Cryptography") as key:
                value, _kind = winreg.QueryValueEx(key, "MachineGuid")
                if value:
                    return str(value).strip()
        except OSError:
            pass
    for candidate in ("/etc/machine-id", "/var/lib/dbus/machine-id"):
        try:
            value = Path(candidate).read_text(encoding="utf-8").strip()
        except OSError:
            continue
        if value:
            return value
    return f"{platform.node()}-{uuid.getnode()}"


def machine_code_from_raw(raw: str) -> str:
    digest = hashlib.sha256(f"{_SALT}{raw.strip()}".encode("utf-8")).hexdigest().upper()
    body = digest[:16]
    return f"{MACHINE_CODE_PREFIX}-{body[0:4]}-{body[4:8]}-{body[8:12]}-{body[12:16]}"


def server_machine_code() -> str:
    return machine_code_from_raw(raw_machine_id())
