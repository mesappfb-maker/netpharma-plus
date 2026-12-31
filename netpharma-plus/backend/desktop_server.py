"""Lanceur du serveur local NetPharma+ — c'est ce que PyInstaller congèle.

Le client ne doit jamais ouvrir de terminal : ce programme crée le dossier de données,
génère la clé secrète, applique les migrations, choisit un port réellement libre puis le
publie dans `server.json` pour que la caisse se branche dessus sans recompiler.
"""

from __future__ import annotations

import argparse
import json
import os
import socket
import sys
import time
from pathlib import Path

from core import local_paths, netshare, product

DEFAULT_PORT = 8000
PORT_SCAN = 20


def _parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Serveur local NetPharma+")
    parser.add_argument("--port", type=int, default=0, help="port voulu (0 = repris de server.json, sinon libre)")
    parser.add_argument(
        "--host",
        default="",
        help="interface d'écoute (vide = boucle locale, ou 0.0.0.0 si le partage réseau est activé)",
    )
    parser.add_argument("--data-dir", default="", help="dossier de données (défaut : C:\\ProgramData\\NetPharmaPlus)")
    parser.add_argument("--prepare-only", action="store_true", help="migre et publie server.json sans servir")
    args = parser.parse_args(argv)
    return args


def _port_is_free(host: str, port: int) -> bool:
    probe = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
        # Windows : avec SO_REUSEADDR seul, le bind réussit même si une autre application
        # écoute déjà, et le lanceur croirait son port libre en pleine occupation.
        probe.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
    else:
        probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    try:
        probe.bind((host, port))
        return True
    except OSError:
        return False
    finally:
        probe.close()


def _recorded_port() -> int:
    try:
        return int(json.loads(Path(local_paths.server_file()).read_text(encoding="utf-8")).get("port", 0))
    except (OSError, ValueError, TypeError):
        return 0


def pick_port(requested: int, host: str) -> tuple[int, bool]:
    """Le port demandé (ou celui déjà publié, à défaut le 8000), sinon le premier libre.

    Le 8000 est souvent repris par une autre application du poste : écraser son écoute
    transformerait chaque requête de la caisse en réponse d'un logiciel tiers.
    """
    wanted = requested or _recorded_port() or DEFAULT_PORT
    if _port_is_free(host, wanted):
        return wanted, True
    for offset in range(1, PORT_SCAN):
        candidate = wanted + offset
        if _port_is_free(host, candidate):
            return candidate, False
    raise SystemExit(f"Aucun port libre entre {wanted} et {wanted + PORT_SCAN}.")


def publish(host: str, port: int, migrated: bool) -> dict:
    lan_url = netshare.lan_address(port) if host == "0.0.0.0" else None
    web_ready = (local_paths.web_dir() / "index.html").is_file()
    payload = {
        "product": product.PRODUCT,
        "version": product.VERSION,
        "host": host,
        "port": port,
        "url": f"http://127.0.0.1:{port}",
        "api_base": f"http://127.0.0.1:{port}/api/v1",
        "shared": host == "0.0.0.0",
        "lan_url": lan_url,
        # Adresse à ouvrir dans un navigateur (téléphone, ordinateur du gérant) : la même
        # application que la caisse, mais servie en HTTP pour consultation et rapports.
        "web_url": lan_url if (lan_url and web_ready) else (f"http://127.0.0.1:{port}" if web_ready else None),
        "web_available": web_ready,
        "pid": os.getpid(),
        "started_at": time.strftime("%Y-%m-%dT%H:%M:%S"),
        "database": str(local_paths.db_path()),
        "migrated": migrated,
    }
    Path(local_paths.server_file()).write_text(json.dumps(payload, indent=2), encoding="utf-8")
    return payload


def _upgrade_planned() -> bool:
    """Des migrations restent-elles à appliquer sur cette base ? Une base à jour ne doit pas
    ajouter une archive de plus dans le dossier sauvegardes du client."""
    from django.db import connections
    from django.db.migrations.loader import MigrationLoader

    connection = connections["default"]
    if not connection.introspection.table_names():
        # Première ouverture chez un client : la base est encore vide, il n'y a rien à protéger.
        return False
    loader = MigrationLoader(connection, ignore_no_migrations=True)
    planned = {(app, name) for app, name in loader.graph.nodes}
    return bool(planned - set(loader.applied_migrations))


def _snapshot_before_upgrade() -> dict | None:
    """Archiver la base du client juste avant de la transformer : si une migration tournait mal sur
    son poste, le gérant revient en arrière depuis Paramètres au lieu de perdre ses ventes."""
    from core import backup

    try:
        if not _upgrade_planned():
            return None
        return backup.create("avant-mise-a-jour")
    except Exception as failure:
        # Une archive qui échoue ne doit jamais empêcher la caisse de démarrer.
        print(f"Sauvegarde avant mise à jour impossible : {failure}", flush=True)
        return None


def main(argv: list[str] | None = None) -> int:
    # La console Windows est en CP1252 : sans cette ligne, les messages français du lanceur
    # arrivent illisibles dans le journal et chez le client qui regarde la fenêtre.
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8")
        except (AttributeError, OSError):
            pass

    args = _parse_args(argv if argv is not None else sys.argv[1:])
    if args.data_dir:
        os.environ["NETPHARMA_DATA_DIR"] = args.data_dir
    # Une mise à jour depuis l'ancienne marque reprend la base, les photos et la clé du poste
    # avant que Django n'ouvre quoi que ce soit. L'ancien dossier reste intact.
    migrated_from = local_paths.migrate_legacy_data()
    if migrated_from:
        print(f"Données de l'ancienne installation reprises dans {migrated_from}", flush=True)
    local_paths.ensure_dirs()

    os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings.local")
    import django

    django.setup()

    from django.conf import settings
    from django.core.management import call_command

    print("Préparation de la base de données...", flush=True)
    archived_before = _snapshot_before_upgrade()
    if archived_before:
        print(
            f"Sauvegarde avant mise à jour : {archived_before['name']} ({archived_before['size_kb']} Ko)",
            flush=True,
        )
    call_command("migrate", "--noinput", verbosity=0)

    from core import backup

    archived = backup.maintain()
    if archived:
        print(f"Sauvegarde du jour : {archived['name']} ({archived['size_kb']} Ko)", flush=True)

    static_dir = Path(settings.STATIC_ROOT)
    manifest = static_dir / "staticfiles.json"
    if not static_dir.exists() or not any(static_dir.iterdir()) or not manifest.exists():
        # L'admin et drf-spectacular ont besoin de leurs CSS : collecté une seule fois,
        # dans le dossier de données, car le bundle congelé est en lecture seule. Le manifeste
        # est exigé par CompressedManifestStaticFilesStorage (profil local).
        call_command("collectstatic", "--noinput", "--clear", verbosity=0)

    host = args.host or netshare.bind_host()
    port, exact = pick_port(args.port, host)
    info = publish(host, port, migrated=True)
    where = f"port {port}" if exact else f"port {port} — le {args.port or DEFAULT_PORT} était déjà pris sur ce poste"
    print(f"MOTEUR DÉMARRÉ — http://127.0.0.1:{port}/api/v1 · base : {info['database']} · {where}", flush=True)
    if info["lan_url"]:
        print(f"CAISSES DU RÉSEAU — {info['lan_url']}/api/v1", flush=True)

    if args.prepare_only:
        return 0

    from django.core.wsgi import get_wsgi_application

    from waitress import serve

    serve(get_wsgi_application(), host=host, port=port, threads=8)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
