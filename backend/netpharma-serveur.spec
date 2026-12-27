# -*- mode: python ; coding: utf-8 -*-
"""Congèle le serveur local NetPharma+ en programme Windows autonome.

PyInstaller embarque l'interpréteur Python, Django et les modules de l'API : le client
n'installe rien et n'ouvre jamais de terminal. Le mode `onedir` est choisi plutôt que
`onefile` parce qu'un seul fichier se décompresse à chaque démarrage (lenteur au réveil
du poste) et qu'il déclenche l'antivirus plus volontiers.

Build :  python -m PyInstaller --noconfirm netpharma-serveur.spec
"""

import os

from PyInstaller.utils.hooks import collect_data_files, collect_submodules

APPS = [
    "core",
    "audit",
    "companies",
    "branches",
    "accounts",
    "products",
    "inventory",
    "customers",
    "sales",
    "cash",
    "transfers",
    "purchases",
    "reports",
    "licensing",
]
THIRD_PARTY = [
    "config",
    "rest_framework",
    "rest_framework_simplejwt",
    "django_filters",
    "corsheaders",
    "drf_spectacular",
    "environ",
    "whitenoise",
    "argon2",
    "PIL",
    "waitress",
    # Le rapport mensuel s'imprime sur le poste : ces deux bibliothèques sont importées au moment
    # de l'export, pas au démarrage, donc PyInstaller ne les verrait pas sans collect_submodules.
    "reportlab",
    "openpyxl",
    "et_xmlfile",
    # QR codes de l'accès téléphone, importés à la demande par core.remote_access.
    "segno",
]

hiddenimports = []
for package in APPS + THIRD_PARTY:
    hiddenimports += collect_submodules(package)

datas = []
for package in ("django", "rest_framework", "drf_spectacular", "argon2", "tzdata"):
    datas += collect_data_files(package)

# reportlab charge ses polices et sa feuille de style par fichier, à l'export et jamais au
# démarrage : sans ces données embarquées, le PDF du rapport mensuel planterait sur le poste client.
datas += collect_data_files("reportlab")

# Catalogue de référence pharmaceutique 1.0.7 : lu côté serveur, jamais téléversé par le navigateur.
datas.append(("products/data/catalogue_reference.json.gz", "products/data"))

# La file de celery/redis et le pilote PostgreSQL n'ont rien à faire sur un poste local :
# les exclure réduit le bundle et évite que le serveur tente de joindre un broker absent.
# `unittest` reste dans le bundle : simplejwt passe par django.test pour charger ses réglages.
excludes = ["celery", "redis", "psycopg", "psycopg2", "tkinter"]

a = Analysis(
    ["desktop_server.py"],
    pathex=["."],
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    excludes=excludes,
    noarchive=False,
)

# Le crochet officiel `hook-django.py` ajoute automatiquement tous les `*.db` et `db.*` voisins du
# paquet Django (`backend/netpharma.db` en développement). Un poste client doit démarrer avec une
# base vide créée localement : jamais de base, clé privée ou secret embarqués dans l'installeur.
_FORBIDDEN_SUFFIXES = (".db", ".sqlite", ".sqlite3", ".pem", ".key")
_FORBIDDEN_NAMES = {"secret.key", "netpharma.db", ".env"}


def _is_safe_payload(entry):
    dest, src = str(entry[0]).lower(), str(entry[1]).lower()
    return (
        not dest.endswith(_FORBIDDEN_SUFFIXES)
        and not src.endswith(_FORBIDDEN_SUFFIXES)
        and os.path.basename(dest) not in _FORBIDDEN_NAMES
        and os.path.basename(src) not in _FORBIDDEN_NAMES
    )


a.datas = [entry for entry in a.datas if _is_safe_payload(entry)]
a.binaries = [entry for entry in a.binaries if _is_safe_payload(entry)]

pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="netpharma-serveur",
    debug=False,
    strip=False,
    upx=False,
    console=True,
    uac_admin=False,
)

coll = COLLECT(exe, a.binaries, a.datas, strip=False, upx=False, name="netpharma-serveur")
