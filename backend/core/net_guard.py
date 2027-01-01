"""Garde-fous réseau pour tous les appels sortants (mises à jour, webhooks).

Deux règles simples : le trafic sortant passe en HTTPS (HTTP toléré uniquement vers la boucle
locale pour les tests et un service installé sur le même poste), et une adresse qui pointe vers
le réseau interne ou les métadonnées cloud est refusée. Les redirections sont revalidées une à
une pour empêcher un serveur de renvoyer la requête vers une cible interdite.

La résolution DNS qui a été validée est celle réellement utilisée pour la connexion TCP : la
connexion est épinglée sur l'adresse IP vérifiée (en gardant le nom d'hôte pour l'en-tête Host
et le SNI TLS). Un attaquant qui change l'enregistrement DNS entre la vérification et la
connexion (DNS rebinding) retombe donc sur l'adresse refusée, jamais sur 127.0.0.1 ou
169.254.169.254.
"""

from __future__ import annotations

import http.client
import ipaddress
import socket
import ssl
import urllib.parse
import urllib.request

LOOPBACK_HOSTS = {"localhost", "127.0.0.1", "::1"}
# GitHub Releases redirige chaque téléchargement vers une URL signée d'environ 1 000 caractères.
MAX_URL_LENGTH = 4096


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
    if len(clean) > MAX_URL_LENGTH:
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


def _validated_target(
    url: str, *, label: str = "L'adresse", allow_loopback_http: bool = True
) -> tuple[str, urllib.parse.SplitResult, int, str]:
    """Valide l'URL, résout une seule fois et renvoie l'adresse IP à utiliser pour la connexion."""
    cleaned = validate_outbound_url(url, label=label, allow_loopback_http=allow_loopback_http)
    parsed = urllib.parse.urlsplit(cleaned)
    hostname = parsed.hostname or ""
    port = parsed.port or (443 if parsed.scheme == "https" else 80)
    loopback = is_loopback_host(hostname)
    addresses = _resolve(hostname, port)
    for address in addresses:
        ip = ipaddress.ip_address(address)
        if loopback:
            if not ip.is_loopback:
                raise UnsafeUrl(f"{label} ne pointe pas vers la boucle locale.")
        elif not ip.is_global:
            raise UnsafeUrl(f"{label} pointe vers une adresse interne non autorisée.")
    return cleaned, parsed, port, addresses[0]


def ensure_safe_destination(url: str, *, label: str = "L'adresse") -> str:
    """Vérifie que l'hôte résolu est public (ou la boucle locale explicitement demandée)."""
    cleaned, _parsed, _port, _address = _validated_target(url, label=label)
    return cleaned


def _pinned_factory(connection_class, address: str):
    """Fabrique de connexion HTTP(S) dont le socket TCP vise l'IP validée, pas une re-résolution."""

    def factory(host, **kwargs):
        conn = connection_class(host, **kwargs)
        create = conn._create_connection

        def pinned(target, timeout=socket._GLOBAL_DEFAULT_TIMEOUT, source_address=None):
            return create((address, target[1]), timeout, source_address)

        conn._create_connection = pinned
        return conn

    return factory


class _PinnedHTTPHandler(urllib.request.HTTPHandler):
    def __init__(self, *, label: str, allow_loopback_http: bool = True):
        super().__init__()
        self.label = label
        self.allow_loopback_http = allow_loopback_http

    def http_open(self, req):
        _cleaned, _parsed, _port, address = _validated_target(
            req.full_url, label=self.label, allow_loopback_http=self.allow_loopback_http
        )
        return self.do_open(_pinned_factory(http.client.HTTPConnection, address), req)


class _PinnedHTTPSHandler(urllib.request.HTTPSHandler):
    def __init__(self, *, label: str, allow_loopback_http: bool = True, context=None):
        super().__init__(context=context)
        self.label = label
        self.allow_loopback_http = allow_loopback_http

    def https_open(self, req):
        _cleaned, _parsed, _port, address = _validated_target(
            req.full_url, label=self.label, allow_loopback_http=self.allow_loopback_http
        )
        context = self._context if self._context is not None else ssl.create_default_context()
        return self.do_open(_pinned_factory(http.client.HTTPSConnection, address), req, context=context)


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
    """Ouvre une requête sortante après contrôle de la destination et des redirections.

    Les gestionnaires épinglés remplacent ceux d'urllib : aucun mandataire d'environnement
    (HTTP_PROXY) ne peut détourner l'appel, et chaque connexion (y compris après redirection)
    vise l'adresse IP issue de la résolution qui vient d'être validée.
    """
    ensure_safe_destination(request.full_url, label=label)
    opener = urllib.request.build_opener(
        urllib.request.ProxyHandler({}),
        _PinnedHTTPHandler(label=label),
        _PinnedHTTPSHandler(label=label),
        SafeRedirectHandler(label=label, follow_redirects=follow_redirects),
    )
    return opener.open(request, timeout=timeout)
