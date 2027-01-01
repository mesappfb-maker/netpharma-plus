#!/usr/bin/env python
"""Générateur de clés de licence NetPharma+ (outil éditeur, à garder chez vous).

Émet une clé signée Ed25519 liée à un code machine (`NPHA-M-XXXX-XXXX-XXXX`). La clé privée
reste sur votre machine, hors dépôt : ~/.netpharma/license-signing-key.pem. Sans cette clé,
impossible de fabriquer ou de prolonger une licence.

Exemples PowerShell (depuis la racine du dépôt) :

    python packaging/emettre-licence.py --init
    python packaging/emettre-licence.py --public-key

    # licence à vie pour la machine du client
    python packaging/emettre-licence.py --client "Pharmacie du Centre" --machine "NPHA-M-1A2B-3C4D-5E6F-7A8B" --type lifetime --seats 2

    # abonnement 12 mois
    python packaging/emettre-licence.py --client "Pharmacie du Centre" --machine "NPHA-M-..." --type subscription --months 12 --seats 2

    # essai 14 jours
    python packaging/emettre-licence.py --client "Pharmacie Test" --machine "NPHA-M-..." --type trial --days 14

    # clé pour la machine locale (utile pour votre propre installation)
    python packaging/emettre-licence.py --client "PHARMAFRICA" --current-machine --type lifetime --seats 4

    # vérifier une clé
    python packaging/emettre-licence.py --verify "NPHA1...."

Les licences émises sont journalisées dans ~/.netpharma/licences-emises.jsonl (pour votre suivi
avant la console Cloudflare). Les commandes --list et --verify n'exigent pas la clé privée.
"""

from __future__ import annotations

import argparse
import json
import os
import secrets
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BACKEND = ROOT / "backend"
if str(BACKEND) not in sys.path:
    sys.path.insert(0, str(BACKEND))

from licensing.machine import server_machine_code  # noqa: E402
from licensing.signing import (  # noqa: E402
    LicenseKeyError,
    PUBLIC_KEY_B64,
    build_license_payload,
    generate_keypair,
    license_expires_at,
    parse_license_key,
    private_key_from_pem,
    sign_license,
)


def netpharma_dir() -> Path:
    base = Path(os.environ.get("USERPROFILE") or Path.home())
    folder = base / ".netpharma"
    folder.mkdir(parents=True, exist_ok=True)
    return folder


def default_key_file() -> Path:
    return netpharma_dir() / "license-signing-key.pem"


def registry_file() -> Path:
    return netpharma_dir() / "licences-emises.jsonl"


def read_private_key(path: Path):
    if not path.is_file():
        raise SystemExit(
            f"Clé privée introuvable : {path}\n"
            "Créez-la une fois avec : python packaging/emettre-licence.py --init"
        )
    return private_key_from_pem(path.read_bytes())


def command_init(key_file: Path) -> None:
    if key_file.exists():
        print(f"Clé privée déjà présente : {key_file}")
        print(f"Clé publique embarquée dans l'application : {PUBLIC_KEY_B64}")
        return
    pem, public_b64 = generate_keypair()
    key_file.parent.mkdir(parents=True, exist_ok=True)
    key_file.write_bytes(pem)
    try:
        os.chmod(key_file, 0o600)
    except OSError:
        pass
    print(f"Clé privée créée : {key_file}")
    print(f"Clé publique (à embarquer dans backend/licensing/signing.py) : {public_b64}")
    print(
        "IMPORTANT : sauvegardez ce fichier chiffré hors du PC. Sans lui, impossible d'émettre "
        "de nouvelles licences ou de prolonger une licence existante."
    )


def new_license_id() -> str:
    return f"LIC-{datetime.now(timezone.utc):%Y%m%d}-{secrets.token_hex(3).upper()}"


def command_issue(args: argparse.Namespace, key_file: Path) -> None:
    private_key = read_private_key(key_file)
    license_type = args.type
    now = datetime.now(timezone.utc).replace(microsecond=0)
    expires_at: datetime | None = None
    if license_type == "lifetime":
        if args.days or args.months:
            raise SystemExit("Une licence à vie n'accepte pas --days ni --months.")
    else:
        days = args.days or (args.months * 30 if args.months else None)
        if days is None:
            if license_type == "trial":
                days = 14
            else:
                raise SystemExit("Pour un abonnement, indiquez --months (ou --days).")
        if days < 1:
            raise SystemExit("La durée doit être strictement positive.")
        expires_at = now + timedelta(days=days)

    machine = server_machine_code() if args.current_machine else (args.machine or "").strip()
    if not machine:
        raise SystemExit("Indiquez --machine \"NPHA-M-XXXX-XXXX-XXXX\" (ou --current-machine).")
    license_id = args.license_id or new_license_id()
    try:
        payload = build_license_payload(
            license_id=license_id,
            client=args.client,
            machine=machine,
            license_type=license_type,
            seats=args.seats,
            issued_at=now,
            expires_at=expires_at,
        )
        key = sign_license(payload, private_key)
    except (LicenseKeyError, ValueError) as exc:
        raise SystemExit(f"Licence non émise : {exc}")

    record = {
        "key": key,
        "payload": payload,
        "notes": (args.notes or "").strip(),
        "issued_at_local": now.isoformat(),
    }
    with registry_file().open("a", encoding="utf-8") as handle:
        handle.write(json.dumps(record, ensure_ascii=False) + "\n")
    if args.output:
        Path(args.output).write_text(key + "\n", encoding="utf-8")

    print("Licence émise")
    print(f"  Client    : {payload['client']}")
    print(f"  Machine   : {payload['machine']}")
    print(f"  Type      : {payload['type']}")
    print(f"  Postes    : {payload['seats']}")
    if payload["exp"] is None:
        print("  Expiration: À VIE")
    else:
        print(f"  Expiration: {license_expires_at(payload).astimezone().strftime('%d/%m/%Y %H:%M')} (locale)")
    print(f"  Identifiant: {payload['lid']}")
    print(f"  Suivi     : {registry_file()}")
    print("\nClé de licence à remettre au client :\n")
    print(key)
    if args.output:
        print(f"\nEnregistrée aussi dans : {args.output}")


def command_verify(key: str) -> None:
    try:
        payload = parse_license_key(key.strip())
    except LicenseKeyError as exc:
        raise SystemExit(f"Clé invalide : {exc}")
    print(json.dumps(payload, ensure_ascii=False, indent=2))
    print(f"Machine locale : {server_machine_code()}")
    if payload["machine"] == server_machine_code():
        print("=> Cette clé est valable pour CETTE machine.")
    else:
        print("=> Cette clé est liée à une autre machine.")


def command_list() -> None:
    file = registry_file()
    if not file.is_file():
        print("Aucune licence émise pour le moment.")
        return
    lines = [line for line in file.read_text(encoding="utf-8").splitlines() if line.strip()]
    for index, line in enumerate(lines, start=1):
        try:
            record = json.loads(line)
        except json.JSONDecodeError:
            continue
        payload = record.get("payload", {})
        print(
            f"{index:3} | {payload.get('lid', '?')} | {payload.get('client', '?')} | "
            f"{payload.get('type', '?')} | {payload.get('machine', '?')} | "
            f"exp={payload.get('exp') or 'À VIE'} | postes={payload.get('seats', '?')}"
        )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Émission des clés de licence NetPharma+ (outil éditeur)")
    parser.add_argument("--key-file", default=str(default_key_file()), help="clé privée Ed25519 PEM")
    parser.add_argument("--init", action="store_true", help="créer la paire de clés de l'éditeur si absente")
    parser.add_argument("--public-key", action="store_true", help="afficher la clé publique embarquée")
    parser.add_argument("--verify", metavar="CLE", help="vérifier la signature d'une clé et afficher son payload")
    parser.add_argument("--list", action="store_true", help="lister les licences émises sur ce poste")
    parser.add_argument("--client", help="nom du client / de l'établissement")
    parser.add_argument("--machine", help="code machine affiché par NetPharma+ (NPHA-M-XXXX-XXXX-XXXX)")
    parser.add_argument("--current-machine", action="store_true", help="utiliser le code machine de ce poste")
    parser.add_argument("--type", choices=["lifetime", "trial", "subscription"], default="lifetime")
    parser.add_argument("--days", type=int, default=0, help="durée en jours (essai/abonnement)")
    parser.add_argument("--months", type=int, default=0, help="durée en mois (essai/abonnement ; 1 mois = 30 jours)")
    parser.add_argument("--seats", type=int, default=1, help="nombre de postes de caisse autorisés (défaut 1)")
    parser.add_argument("--license-id", help="identifiant de licence (défaut : généré)")
    parser.add_argument("--notes", default="", help="note interne")
    parser.add_argument("--output", help="écrire la clé dans un fichier texte")
    args = parser.parse_args(argv)

    key_file = Path(args.key_file)
    if args.init:
        command_init(key_file)
        return 0
    if args.public_key:
        print(PUBLIC_KEY_B64)
        return 0
    if args.verify:
        command_verify(args.verify)
        return 0
    if args.list:
        command_list()
        return 0
    if not args.client:
        parser.error("--client est obligatoire (ou utilisez --init / --public-key / --verify / --list).")
    if not args.current_machine and not args.machine:
        parser.error("--machine ou --current-machine est obligatoire.")
    command_issue(args, key_file)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
