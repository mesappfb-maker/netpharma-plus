"""Garde-fous réseau pour tous les appels sortants (mises à jour, webhooks).

Deux règles simples : le trafic sortant passe en HTTPS (HTTP toléré uniquement vers la boucle
locale pour les tests et un service installé sur le même poste), et une adresse qui pointe vers
le réseau interne ou les métadonnées cloud est refusée. Les redirections sont revalidées une à
une pour empêcher un serveur de renvoyer la requête vers une cible interdite.
"""

from __future__ import annotations

import ipaddress
import socket
import urllib.parse
import urllib.request

LOOPBACK_HOSTS = {"localhost", "127.0.0.1", "::1"}


class UnsafeUrl(ValueError):
    """Adresse sortante refusée (schéma, identifiants, hôte interne ou introuvable)."""


def is_loopback_host(hostname: str) -> bool:
    host = (hostname or "").strip().strip("[]").lower()
    if host in LOOPBACK_HOSTS:
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def validate_outbound_url(value: str, *, label: str = "L'adresse", allow_loopback_http: bool = True) -> str:
    """Valide la forme d'une URL sortante sans toucher au réseau (convient à l'enregistrement)."""
    clean = str(value or "").strip()
    if not clean:
        raise UnsafeUrl(f"{label} est vide.")
    if len(clean) > 500:
        raise UnsafeUrl(f"{label} est trop longue.")
    if any(ch in clean for ch in ("\r", "\n", "\t", " ")):
        raise UnsafeUrl(f"{label} contient un caractère interdit.")
    try:
        parsed = urllib.parse.urlsplit(clean)
        hostname = parsed.hostname
    except ValueError as exc:
        raise UnsafeUrl(f"{label} n'est pas une adresse valide.") from exc
    if parsed.scheme not in {"http", "https"} or not hostname:
        raise UnsafeUrl(f"{label} doit commencer par https://.")
    if parsed.username is not None or parsed.password is not None:
        raise UnsafeUrl(f"{label} ne doit pas contenir d'identifiants de connexion.")
    if parsed.scheme == "http" and not (allow_loopback_http and is_loopback_host(hostname)):
        raise UnsafeUrl(f"{label} doit utiliser https://.")
    return clean


def _resolve(hostname: str, port: int) -> list[str]:
    try:
        infos = socket.getaddrinfo(hostname, port, type=socket.SOCK_STREAM)
    except (socket.gaierror, OSError, UnicodeError) as exc:
        raise UnsafeUrl("Impossible de résoudre l'hôte de l'adresse distante.") from exc
    addresses = []
    for info in infos:
        raw = str(info[4][0]).split("%", 1)[0]
        try:
            addresses.append(str(ipaddress.ip_address(raw)))
        except ValueError:
            continue
    if not addresses:
        raise UnsafeUrl("Impossible de résoudre l'hôte de l'adresse distante.")
    return list(dict.fromkeys(addresses))


def ensure_safe_destination(url: str, *, label: str = "L'adresse") -> str:
    """Vérifie que l'hôte résolu est public (ou la boucle locale explicitement demandée)."""
    cleaned = validate_outbound_url(url, label=label)
    parsed = urllib.parse.urlsplit(cleaned)
    hostname = parsed.hostname or ""
    port = parsed.port or (443 if parsed.scheme == "https" else 80)
    loopback = is_loopback_host(hostname)
    for address in _resolve(hostname, port):
        ip = ipaddress.ip_address(address)
        if loopback:
            if not ip.is_loopback:
                raise UnsafeUrl(f"{label} ne pointe pas vers la boucle locale.")
        elif not ip.is_global:
            raise UnsafeUrl(f"{label} pointe vers une adresse interne non autorisée.")
    return cleaned


class SafeRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Revalide chaque redirection ; ``follow_redirects=False`` refuse toute redirection."""

    def __init__(self, *, label: str, allow_loopback_http: bool = True, follow_redirects: bool = True):
        super().__init__()
        self.label = label
        self.allow_loopback_http = allow_loopback_http
        self.follow_redirects = follow_redirects

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not self.follow_redirects:
            return None
        target = urllib.parse.urljoin(req.full_url, newurl)
        try:
            validate_outbound_url(target, label=self.label, allow_loopback_http=self.allow_loopback_http)
            ensure_safe_destination(target, label=self.label)
        except UnsafeUrl:
            return None
        return super().redirect_request(req, fp, code, msg, headers, target)


def open_outbound(
    request: urllib.request.Request,
    *,
    timeout: float,
    label: str = "L'adresse",
    follow_redirects: bool = True,
):
    """Ouvre une requête sortante après contrôle de la destination et des redirections."""
    ensure_safe_destination(request.full_url, label=label)
    opener = urllib.request.build_opener(
        SafeRedirectHandler(label=label, follow_redirects=follow_redirects)
    )
    return opener.open(request, timeout=timeout)
