"""Adresses sous lesquelles le serveur local peut être joint.

Le serveur écoute la boucle locale par défaut, ou toutes les interfaces quand le partage réseau
est activé. `ALLOWED_HOSTS = ["*"]` acceptait alors n'importe quel en-tête `Host`, ce qui affaiblit
les liens absolus (réinitialisation de mot de passe) et la validation d'origine. On énumère les
adresses réelles du poste : boucle locale, nom Windows, IP de la carte réseau et IP Tailscale si
elle est présente.
"""

from __future__ import annotations

import socket

# Destinations sans paquet envoyé : `connect()` sur un socket UDP ne sert qu'à laisser le système
# choisir l'interface de sortie et révéler son adresse.
_PROBE_TARGETS = (("10.255.255.255", 1), ("8.8.8.8", 53))


def _local_addresses() -> set[str]:
    addresses: set[str] = set()
    try:
        hostname = socket.gethostname()
        addresses.add(hostname)
        for family in (socket.AF_INET, socket.AF_INET6):
            try:
                for info in socket.getaddrinfo(hostname, None, family):
                    address = info[4][0]
                    if address:
                        addresses.add(address)
            except OSError:
                continue
    except OSError:
        pass

    # Windows ne résout pas toujours les adresses secondaires (carte Wi-Fi, VPN, Tailscale)
    # depuis le nom du poste. psutil les énumère sans envoyer de paquet ; l'import reste
    # optionnel pour ne pas bloquer un poste où il manque.
    try:
        import psutil

        for entries in psutil.net_if_addrs().values():
            for entry in entries:
                if entry.family in (socket.AF_INET, socket.AF_INET6) and entry.address:
                    addresses.add(entry.address.split("%", 1)[0])
    except (ImportError, OSError):
        pass

    for family, target in ((socket.AF_INET, _PROBE_TARGETS[0]), (socket.AF_INET, _PROBE_TARGETS[1])):
        probe = socket.socket(family, socket.SOCK_DGRAM)
        try:
            probe.connect(target)
            addresses.add(probe.getsockname()[0])
        except OSError:
            continue
        finally:
            probe.close()
    return addresses


def allowed_hosts(extra: list[str] | tuple[str, ...] = ()) -> list[str]:
    """Hôtes acceptés par Django pour ce poste, sans joker.

    Tailscale Serve conserve l'en-tête `Host` du téléphone : le nom MagicDNS du poste doit donc
    être accepté en plus des IP. La détection est optionnelle et silencieuse quand Tailscale
    n'est pas installé.
    """
    try:
        from core import remote_access

        tailscale_host = remote_access.dns_name()
    except Exception:
        tailscale_host = None
    hosts = {
        "localhost",
        "localhost.localdomain",
        "127.0.0.1",
        "::1",
        "[::1]",
        *_local_addresses(),
        *extra,
    }
    if tailscale_host:
        hosts.add(tailscale_host)
    # Django compare le nom sans crochets pour l'IPv6, mais certaines configurations de proxy
    # transmettent la forme entre crochets : on garde les deux.
    return sorted(host for host in hosts if host and "*" not in host)
