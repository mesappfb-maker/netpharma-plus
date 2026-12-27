"""Périmètre branche/entreprise, enveloppe d'erreur et catalogue de modules."""

import sqlite3
import zipfile

import pytest
from django.test import override_settings
from rest_framework import status

from core import permission_codes as pc
from core.branch_scope import get_allowed_branch_ids, get_allowed_company_ids, resolve_active_branch
from core.models import quantize_money

pytestmark = pytest.mark.django_db


def test_quantize_money_arrondi_au_centime_superieur():
    assert quantize_money("10.005") == quantize_money("10.01")
    assert quantize_money("10.004") == quantize_money("10.00")
    assert quantize_money("1000", 0) == quantize_money("1000.00", 0)


def test_le_perimetre_d_un_caissier_limite_sa_lecture(cashier, branch, branch2):
    assert get_allowed_branch_ids(cashier) == {branch.id}
    assert get_allowed_company_ids(cashier) == {branch.company_id}


def test_un_super_admin_voit_toutes_les_branches(super_admin, branch, branch2):
    assert get_allowed_branch_ids(super_admin) == {branch.id, branch2.id}


def test_un_caissier_ne_peut_pas_creer_d_autre_entreprise(login, cashier, branch, currency):
    client = login(cashier, branch)
    response = client.post(
        "/api/v1/companies/",
        {"name": "Entreprise parallèle", "base_currency": currency.id, "business_type": "general"},
        format="json",
    )
    assert response.status_code == status.HTTP_403_FORBIDDEN


def test_une_branche_inactive_refuse_le_en_tete_x_branch_id(login, manager, company, currency):
    from branches.models import Branch

    closed = Branch.objects.create(company=company, name="Fermée", code="FER99", currency=currency, is_active=False)
    manager.branches.add(closed)
    client = login(manager, closed)
    response = client.get("/api/v1/variants/")
    assert response.status_code == status.HTTP_403_FORBIDDEN


def test_en_tete_de_branche_non_numerique_est_refuse(login, manager):
    api = login(manager, HTTP_X_BRANCH_ID="toto")
    assert api.get("/api/v1/variants/").status_code == status.HTTP_403_FORBIDDEN


def test_l_enveloppe_d_erreur_est_homogene(client, login, manager):
    api = login(manager)
    response = api.get("/api/v1/products/999999/")
    assert response.status_code == 404
    assert set(response.data["error"]) == {"code", "message", "details"}


def test_le_catalogue_de_permissions_est_complet():
    assert pc.PRODUCT_VIEW in pc.ALL_PERMISSIONS
    assert pc.CASH_CLOSE in pc.ALL_PERMISSIONS
    assert all(code == label or isinstance(label, str) for code, label in pc.ALL_PERMISSIONS.items())


def test_role_permission_est_ferme_par_defaut():
    """Une vue qui déclare RolePermission sans borne explicite ne doit jamais tout ouvrir."""
    from types import SimpleNamespace

    from core.permissions import RolePermission

    user = SimpleNamespace(is_authenticated=True, is_super_admin=False, has_permission_code=lambda code: code == "ok")
    permission = RolePermission()

    def allowed(view, method="GET"):
        return permission.has_permission(SimpleNamespace(method=method, user=user), view)

    assert allowed(SimpleNamespace()) is False
    assert allowed(SimpleNamespace(required_permissions=None)) is True
    assert allowed(SimpleNamespace(required_permissions={})) is True
    assert allowed(SimpleNamespace(required_permissions={"GET": None}), "GET") is True
    assert allowed(SimpleNamespace(required_permissions={"GET": "ok"}), "GET") is True
    assert allowed(SimpleNamespace(required_permissions={"GET": "refus"}), "GET") is False
    assert allowed(SimpleNamespace(required_permissions={"GET": "ok"}), "DELETE") is False
    assert allowed(SimpleNamespace(required_permissions={"GET": []}), "GET") is True
    assert allowed(SimpleNamespace(required_permissions={"GET": ["refus", "ok"]}), "GET") is True
    assert allowed(SimpleNamespace(required_permissions={"GET": ["refus"]}), "GET") is False
    assert allowed(SimpleNamespace(required_permissions={"*": "ok"}), "PATCH") is True


def test_la_sante_du_service_est_publique(client):
    response = client.get("/api/v1/health/")
    assert response.status_code == 200
    assert response.data["status"] == "ok"


def test_une_action_api_exige_la_permission_quelle_declare(login, company, branch):
    """``customer.manage`` ne suffit pas pour un remboursement : l'action declare ``credit.manage``."""
    from decimal import Decimal

    from accounts.models import Role, User, UserRole
    from customers.models import Customer

    role = Role.objects.create(
        company=company,
        name="Comptabilite client",
        slug="comptabilite-client",
        permissions=[pc.CUSTOMER_VIEW, pc.CUSTOMER_MANAGE],
    )
    clerk = User.objects.create_user(
        email="compta@soleil.ci", password="Pass#2026-test", full_name="Compta", default_branch=branch
    )
    clerk.branches.set([branch])
    UserRole.objects.create(user=clerk, role=role)
    customer = Customer.objects.create(
        company=company, name="Awa Doumbia", phone="0700112299", credit_limit=Decimal("10000")
    )

    api = login(clerk, branch)
    assert api.get("/api/v1/customers/").status_code == status.HTTP_200_OK
    denied = api.post(f"/api/v1/customers/{customer.id}/repay/", {"amount": "1000.00"}, format="json")
    assert denied.status_code == status.HTTP_403_FORBIDDEN
    assert denied.data["error"]["code"] == "permission_denied"

    role.permissions = sorted({*role.permissions, pc.CREDIT_MANAGE})
    role.save(update_fields=["permissions"])
    assert api.post(f"/api/v1/customers/{customer.id}/repay/", {"amount": "1000.00"}, format="json").status_code != (
        status.HTTP_403_FORBIDDEN
    )


def test_le_taux_de_change_se_modifie_en_patch_partiel(login, super_admin, branch, currency):
    """Un PATCH qui ne porte que sur le taux ne doit pas être refusé : les devises viennent de l'instance."""
    from decimal import Decimal

    from django.utils import timezone

    from core.models import Currency, ExchangeRate

    usd = Currency.objects.create(code="USD", name="Dollar américain", symbol="$", decimal_places=2)
    rate = ExchangeRate.objects.create(
        from_currency=usd, to_currency=currency, rate=Decimal("2800"), effective_at=timezone.localdate()
    )
    client = login(super_admin, branch)
    response = client.patch(f"/api/v1/exchange-rates/{rate.id}/", {"rate": "2300"}, format="json")
    assert response.status_code == status.HTTP_200_OK, response.content
    rate.refresh_from_db()
    assert rate.rate == Decimal("2300")


def test_un_taux_ne_peut_pas_relier_une_devise_a_elle_meme(login, super_admin, branch, currency):
    client = login(super_admin, branch)
    response = client.post(
        "/api/v1/exchange-rates/",
        {"from_currency": currency.id, "to_currency": currency.id, "rate": "1", "effective_at": "2026-10-15"},
        format="json",
    )
    assert response.status_code == status.HTTP_422_UNPROCESSABLE_ENTITY
    assert response.data["error"]["code"] == "validation_error"


def test_la_permission_d_action_est_verifiee_meme_sur_une_action_lecture(login, company, branch):
    """Une action ``methods=['get']`` herite de la carte de la vue, jamais d'un blanc-seing."""
    from accounts.models import Role, User, UserRole
    from customers.models import Customer

    role = Role.objects.create(
        company=company, name="Caissier sans credit", slug="caissier-sans-credit", permissions=[pc.CASH_VIEW]
    )
    clerk = User.objects.create_user(
        email="caisse2@soleil.ci", password="Pass#2026-test", full_name="Caisse 2", default_branch=branch
    )
    clerk.branches.set([branch])
    UserRole.objects.create(user=clerk, role=role)
    Customer.objects.create(company=company, name="Voisine", phone="0700445599")

    api = login(clerk, branch)
    assert api.get("/api/v1/customers/debtors/").status_code == status.HTTP_403_FORBIDDEN


def test_le_serveur_local_n_ecoute_que_sa_machine_par_defaut(monkeypatch, tmp_path):
    """Un bind ouvert déclenche le Pare-feu Windows et expose la base : il doit être demandé."""
    from core import local_paths, netshare

    monkeypatch.setattr(local_paths, "data_root", lambda: tmp_path)
    assert netshare.bind_host() == "127.0.0.1"
    netshare.set_enabled(True)
    assert netshare.bind_host() == "0.0.0.0"
    netshare.set_enabled(False)
    assert netshare.bind_host() == "127.0.0.1"


def test_le_partage_reseau_exige_la_permission_parametres(login, manager, super_admin, branch, settings, monkeypatch, tmp_path):
    from core import local_paths

    settings.EDITION = "local"
    monkeypatch.setattr(local_paths, "data_root", lambda: tmp_path)
    assert (
        login(manager, branch).post("/api/v1/local-server/network/", {"lan": True}, format="json").status_code
        == status.HTTP_403_FORBIDDEN
    )
    client = login(super_admin, branch)
    response = client.post("/api/v1/local-server/network/", {"lan": True}, format="json")
    assert response.status_code == status.HTTP_200_OK, response.content
    assert response.data["lan"] is True
    assert client.get("/api/v1/local-server/network/").data["lan"] is True


def test_le_partage_reseau_n_existe_que_dans_le_serveur_local(login, super_admin, branch):
    assert login(super_admin, branch).get("/api/v1/local-server/network/").status_code == status.HTTP_404_NOT_FOUND


# -- accès téléphone : même Wi-Fi et Tailscale Serve -------------------------------------------


def _tailscale_connecte(hostname: str = "pharmacie.tailnet-abc.ts.net") -> dict:
    return {
        "installed": True,
        "running": True,
        "needs_login": False,
        "backend_state": "Running",
        "dns_name": hostname,
        "ipv4": "100.64.0.10",
        "tailnet": "tailnet-abc.ts.net",
        "version": "1.90.0",
        "error": None,
    }


def _serve_actif(port: int = 8123) -> dict:
    return {
        "available": True,
        "enabled": True,
        "url": "https://pharmacie.tailnet-abc.ts.net",
        "target": f"http://127.0.0.1:{port}",
        "port": port,
        "error": None,
    }


def _ecrire_serveur_json(tmp_path, port: int = 8123) -> None:
    import json

    (tmp_path / "server.json").write_text(
        json.dumps(
            {
                "product": "netpharma",
                "host": "127.0.0.1",
                "port": port,
                "lan_url": None,
                "web_url": f"http://127.0.0.1:{port}",
                "web_available": True,
            }
        ),
        encoding="utf-8",
    )


def test_l_acces_distant_exige_la_permission_et_le_profil_local(
    login, manager, super_admin, branch, settings, monkeypatch, tmp_path
):
    from core import local_paths, remote_access

    monkeypatch.setattr(local_paths, "data_root", lambda: tmp_path)
    # Le poste de test ne doit pas dépendre de la présence réelle de Tailscale sur la machine.
    monkeypatch.setattr(
        remote_access,
        "status",
        lambda force=False: {
            "installed": False,
            "running": False,
            "needs_login": False,
            "backend_state": "Absent",
            "dns_name": None,
            "ipv4": None,
            "tailnet": None,
            "version": None,
            "error": None,
        },
    )
    assert login(super_admin, branch).get("/api/v1/local-server/remote-access/").status_code == 404

    settings.EDITION = "local"
    assert (
        login(manager, branch).get("/api/v1/local-server/remote-access/").status_code
        == status.HTTP_403_FORBIDDEN
    )
    response = login(super_admin, branch).get("/api/v1/local-server/remote-access/")
    assert response.status_code == 200, response.content
    assert response.data["tailscale"]["installed"] is False
    assert response.data["remote_ready"] is False
    assert "commands" in response.data


def test_activer_l_acces_distant_ajoute_le_nom_magicdns_et_journalise(
    login, super_admin, branch, settings, monkeypatch, tmp_path, django_capture_on_commit_callbacks
):
    from audit.models import AuditLog
    from core import local_paths, remote_access

    settings.EDITION = "local"
    monkeypatch.setattr(local_paths, "data_root", lambda: tmp_path)
    _ecrire_serveur_json(tmp_path)
    monkeypatch.setattr(remote_access, "status", lambda force=False: _tailscale_connecte())
    monkeypatch.setattr(remote_access, "serve_status", lambda port=None: _serve_actif())
    activated: list[int] = []

    def _enable(port: int):
        activated.append(port)
        return {"ok": True, "message": "Accès distant activé."}

    monkeypatch.setattr(remote_access, "enable", _enable)

    with django_capture_on_commit_callbacks(execute=True):
        response = login(super_admin, branch).post(
            "/api/v1/local-server/remote-access/", {"action": "enable"}, format="json"
        )
    assert response.status_code == 200, response.content
    assert activated == [8123]
    assert "pharmacie.tailnet-abc.ts.net" in settings.ALLOWED_HOSTS
    assert "https://pharmacie.tailnet-abc.ts.net" in settings.CSRF_TRUSTED_ORIGINS
    assert AuditLog.objects.filter(
        model_name="Accès distant", reason="Accès distant Tailscale activé"
    ).exists()


def test_activer_l_acces_distant_refuse_un_tailscale_deconnecte(
    login, super_admin, branch, settings, monkeypatch, tmp_path
):
    from core import local_paths, remote_access

    settings.EDITION = "local"
    monkeypatch.setattr(local_paths, "data_root", lambda: tmp_path)
    _ecrire_serveur_json(tmp_path)
    deconnecte = {**_tailscale_connecte(), "running": False, "backend_state": "Stopped", "dns_name": None}
    monkeypatch.setattr(remote_access, "status", lambda force=False: deconnecte)

    response = login(super_admin, branch).post(
        "/api/v1/local-server/remote-access/", {"action": "enable"}, format="json"
    )
    assert response.status_code == 400
    assert "connecté" in response.data["detail"]


def test_la_commande_serve_ne_passe_jamais_par_un_shell(monkeypatch):
    import subprocess

    from core import remote_access

    calls: list[list[str]] = []

    def _fake_run(args, timeout=8.0):
        calls.append(list(args))
        return subprocess.CompletedProcess(args=args, returncode=0, stdout="", stderr="")

    monkeypatch.setattr(remote_access, "tailscale_exe", lambda: r"C:\Program Files\Tailscale\tailscale.exe")
    monkeypatch.setattr(remote_access, "status", lambda force=False: _tailscale_connecte())
    monkeypatch.setattr(remote_access, "serve_status", lambda port=None: _serve_actif(port or 8123))
    monkeypatch.setattr(remote_access, "_run", _fake_run)

    result = remote_access.enable(8123)
    assert result["ok"] is True
    assert calls == [["serve", "--bg", "--https=443", "http://127.0.0.1:8123"]]

    calls.clear()
    assert remote_access.disable()["ok"] is True
    assert calls == [["serve", "--https=443", "off"]]


def test_serve_status_ne_considere_actif_que_le_port_du_serveur():
    from core import remote_access

    payload = {
        "TCP": {"443": {"HTTPS": True}},
        "Web": {
            "pharmacie.tailnet-abc.ts.net:443": {
                "Handlers": {"/": {"Proxy": "http://127.0.0.1:8123"}}
            }
        },
    }
    assert remote_access._serve_from_json(payload, 8123)["enabled"] is True
    assert remote_access._serve_from_json(payload, 8000)["enabled"] is False
    assert remote_access._serve_from_json({"Web": {}}, 8123)["enabled"] is False


def test_le_qr_est_un_svg_encode_et_jamais_du_html():
    import base64

    from core import remote_access

    assert remote_access.qr_data_uri(None) is None
    uri = remote_access.qr_data_uri("https://pharmacie.tailnet-abc.ts.net")
    assert uri and uri.startswith("data:image/svg+xml;base64,")
    svg = base64.b64decode(uri.split(",", 1)[1]).decode("utf-8")
    assert "<svg" in svg
    assert "<script" not in svg.lower()


def test_les_hotes_autorises_acceptent_le_nom_tailscale(monkeypatch):
    from core import remote_access
    from core.network import allowed_hosts

    monkeypatch.setattr(remote_access, "dns_name", lambda: "pharmacie.tailnet-abc.ts.net")
    assert "pharmacie.tailnet-abc.ts.net" in allowed_hosts()
    assert "*" not in allowed_hosts()


def test_le_tableau_de_bord_liste_les_lots_bientot_perimes(login, manager, branch, branch2, variant, company):
    from datetime import timedelta
    from decimal import Decimal

    from django.utils import timezone

    from inventory.models import Lot

    today = timezone.localdate()
    Lot.objects.create(
        company=company,
        branch=branch,
        variant=variant,
        code="LOT-PROCHE",
        expiry_date=today + timedelta(days=5),
        quantity=Decimal("12"),
    )
    Lot.objects.create(
        company=company,
        branch=branch2,
        variant=variant,
        code="LOT-AUTRE-BRANCHE",
        expiry_date=today + timedelta(days=3),
        quantity=Decimal("7"),
    )
    Lot.objects.create(
        company=company,
        branch=branch,
        variant=variant,
        code="LOT-LOIN",
        expiry_date=today + timedelta(days=365),
        quantity=Decimal("9"),
    )

    response = login(manager, branch).get("/api/v1/dashboard/summary/")
    assert response.status_code == 200, response.content
    rows = response.data["alerts"]["expiring_lots"]
    assert [row["code"] for row in rows] == ["LOT-PROCHE"]
    assert rows[0]["days_left"] == 5
    assert rows[0]["quantity"] == "12.000"


def test_un_port_deja_pris_ne_peut_pas_etre_revendique_libre():
    """Le 8000 d'un autre logiciel du poste ne doit jamais être écrasé par le serveur local."""
    import socket

    from desktop_server import _port_is_free

    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen(1)
        occupied = listener.getsockname()[1]
        assert _port_is_free("127.0.0.1", occupied) is False
    assert _port_is_free("127.0.0.1", occupied) is True


def _base_primaire(tmp_path):
    """Une base SQLite isolée : la sauvegarde ne manipule jamais la base de test de Django."""
    from core import local_paths

    db = local_paths.db_path()
    with sqlite3.connect(db) as connexion:
        connexion.execute("create table vente (montant real)")
        connexion.execute("insert into vente values (1200)")
    return db


def test_une_sauvegarde_restaure_la_base_sans_deplacer_le_fichier(tmp_path, monkeypatch):
    """Sur Windows le serveur tient `-wal` ouvert : écraser le fichier échouerait, d'où `backup()`."""
    from core import backup

    monkeypatch.setenv("NETPHARMA_DATA_DIR", str(tmp_path))
    db = _base_primaire(tmp_path)

    archive = backup.create("manuelle")
    assert backup.NAME_RE.match(archive["name"])

    with sqlite3.connect(db) as connexion:
        connexion.execute("insert into vente values (3400)")

    outcome = backup.restore(archive["name"])
    with sqlite3.connect(db) as connexion:
        assert [row[0] for row in connexion.execute("select montant from vente")] == [1200.0]

    temoin = tmp_path / "backups" / outcome["previous"]["name"]
    assert temoin.is_file()
    assert not list(tmp_path.glob("*.restore.db"))

    # La vente postérieure à l'archive choisie n'est pas perdue : elle reste dans le témoin.
    with zipfile.ZipFile(temoin) as archive:
        (tmp_path / "temoin.db").write_bytes(archive.read(db.name))
    with sqlite3.connect(tmp_path / "temoin.db") as connexion:
        assert [row[0] for row in connexion.execute("select montant from vente order by montant")] == [
            1200.0,
            3400.0,
        ]


def test_deux_sauvegardes_dans_la_meme_minute_gardent_chacune_leur_archive(tmp_path, monkeypatch):
    from core import backup

    monkeypatch.setenv("NETPHARMA_DATA_DIR", str(tmp_path))
    _base_primaire(tmp_path)

    noms = [backup.create("avant-restauration")["name"] for _ in range(2)]
    assert noms[0] != noms[1]
    assert all(backup.NAME_RE.match(nom) for nom in noms)
    assert all((tmp_path / "backups" / nom).is_file() for nom in noms)


def test_une_base_deja_a_jour_ne_merite_pas_une_archive_de_plus(db, monkeypatch, tmp_path):
    """Le lanceur tourne à chaque ouverture de caisse : sans ce garde-fou, le poste accumulerait
    une sauvegarde « avant mise à jour » tous les matins."""
    import desktop_server

    monkeypatch.setenv("NETPHARMA_DATA_DIR", str(tmp_path))
    assert desktop_server._upgrade_planned() is False
    assert desktop_server._snapshot_before_upgrade() is None
    dossier = tmp_path / "backups"
    assert not (dossier.is_dir() and list(dossier.glob("*avant-mise-a-jour*")))


def test_une_mise_a_jour_archive_d_abord_la_base_du_client(monkeypatch, tmp_path):
    """Une migration qui tourne mal sur un poste ne doit jamais coûter les ventes du client."""
    import desktop_server

    monkeypatch.setenv("NETPHARMA_DATA_DIR", str(tmp_path))
    _base_primaire(tmp_path)
    monkeypatch.setattr(desktop_server, "_upgrade_planned", lambda: True)

    archive = desktop_server._snapshot_before_upgrade()

    assert archive and archive["name"].endswith("-avant-mise-a-jour.zip")
    assert (tmp_path / "backups" / archive["name"]).is_file()


def test_un_echec_d_archivage_n_empeche_jamais_le_demarrage(monkeypatch, tmp_path, capsys):
    import desktop_server
    from core import backup

    monkeypatch.setenv("NETPHARMA_DATA_DIR", str(tmp_path))
    monkeypatch.setattr(desktop_server, "_upgrade_planned", lambda: True)
    monkeypatch.setattr(backup, "create", lambda kind="auto": (_ for _ in ()).throw(OSError("disque plein")))

    assert desktop_server._snapshot_before_upgrade() is None
    assert "Sauvegarde avant mise à jour impossible" in capsys.readouterr().out


@override_settings(EDITION="local")
def test_l_assistant_cree_une_pharmacie_avec_son_profil_de_modules(client):
    """Le type d'activité choisi à la première configuration pilote la société, la branche
    et les modules : une pharmacie doit recevoir les lots et la péremption, pas le profil
    « supermarché » codé en dur."""
    response = client.post(
        "/api/v1/setup/",
        data={
            "company": "Pharmacie du Centre",
            "business_type": "pharmacy",
            "email": "gerant@pharmacie.test",
            "password": "Pass#2026-test",
            "pin": "432198",
            "devices": 1,
            "months": 12,
        },
        content_type="application/json",
    )

    assert response.status_code == 201, response.content
    from branches.models import Branch

    from companies.models import Company
    from core.module_catalog import PROFILE_MODULES

    company = Company.objects.get(name="Pharmacie du Centre")
    branch = Branch.objects.get(company=company, is_main=True)
    assert company.business_type == "pharmacy"
    assert branch.business_type == "pharmacy"
    assert branch.enabled_modules == PROFILE_MODULES["pharmacy"]
    assert "lots" in branch.enabled_modules


def test_une_installation_de_l_ancienne_marque_est_reprise_au_premier_demarrage(tmp_path, monkeypatch):
    """Le client qui met à jour ne doit pas voir une caisse vide : base, photos et clé suivent."""
    from core import local_paths

    monkeypatch.delenv("NETPHARMA_DATA_DIR", raising=False)
    monkeypatch.setattr(local_paths, "_base_dir", lambda: tmp_path)
    ancien = tmp_path / "MultiCommercePOS"
    (ancien / "media").mkdir(parents=True)
    (ancien / "multicommerce.db").write_bytes(b"sqlite-ancien")
    (ancien / "multicommerce.db-wal").write_bytes(b"journal")
    (ancien / "media" / "logo.png").write_bytes(b"png")
    (ancien / "secret.key").write_text("cle-du-poste", encoding="utf-8")
    (ancien / "server.json").write_text('{"port": 8001}', encoding="utf-8")
    (ancien / "static").mkdir()
    (ancien / "static" / "ancien.css").write_text("périmé", encoding="utf-8")

    repris = local_paths.migrate_legacy_data()

    nouveau = tmp_path / "NetPharmaPlus"
    assert repris == nouveau
    assert (nouveau / "netpharma.db").read_bytes() == b"sqlite-ancien"
    assert (nouveau / "netpharma.db-wal").read_bytes() == b"journal"
    assert (nouveau / "media" / "logo.png").read_bytes() == b"png"
    assert (nouveau / "secret.key").read_text(encoding="utf-8") == "cle-du-poste"
    # L'ancien port ne doit pas être republié, et les statiques seront regénérés.
    assert not (nouveau / "server.json").exists()
    assert not (nouveau / "static").exists()
    # L'ancien dossier reste intact : le gérant peut y revenir.
    assert (ancien / "multicommerce.db").is_file()


def test_une_base_netpharma_existante_n_est_jamais_ecrasee_par_l_ancienne(tmp_path, monkeypatch):
    from core import local_paths

    monkeypatch.delenv("NETPHARMA_DATA_DIR", raising=False)
    monkeypatch.setattr(local_paths, "_base_dir", lambda: tmp_path)
    ancien = tmp_path / "MultiCommercePOS"
    ancien.mkdir()
    (ancien / "multicommerce.db").write_bytes(b"ancienne")
    nouveau = tmp_path / "NetPharmaPlus"
    nouveau.mkdir()
    (nouveau / "netpharma.db").write_bytes(b"courante")

    assert local_paths.migrate_legacy_data() is None
    assert (nouveau / "netpharma.db").read_bytes() == b"courante"


# -- journal hors-ligne : chaque écriture reste dans sa branche --------------------------------


def _journal_entry(key: str, branch_id: int, path: str = "/sales/") -> dict:
    return {
        "dedupe_key": key,
        "method": "POST",
        "path": path,
        "label": "Vente test",
        "branch_id": branch_id,
        "queued_at": "2026-01-01T10:00:00",
        "body": {"idempotency_key": key, "total": "1000"},
    }


def test_le_journal_hors_ligne_ne_traverse_pas_les_branches(
    login, cashier, outsider, super_admin, branch, tmp_path, monkeypatch
):
    monkeypatch.setenv("NETPHARMA_DATA_DIR", str(tmp_path))
    client = login(cashier, branch)
    written = client.post("/api/v1/outbox/journal/", _journal_entry("vente-caissier-0001", branch.id), format="json")
    assert written.status_code == 201, written.content

    # Un utilisateur d'une autre entreprise ne voit pas la file de cette pharmacie.
    other = login(outsider)
    assert other.get("/api/v1/outbox/journal/").data["entries"] == []
    # Le caissier de la branche la voit, et l'administrateur global peut superviser.
    assert len(client.get("/api/v1/outbox/journal/").data["entries"]) == 1
    admin = login(super_admin, branch)
    assert len(admin.get("/api/v1/outbox/journal/").data["entries"]) == 1


def test_une_ecriture_ne_peut_pas_etre_rangee_dans_une_autre_branche(login, cashier, branch, branch2, tmp_path, monkeypatch):
    monkeypatch.setenv("NETPHARMA_DATA_DIR", str(tmp_path))
    client = login(cashier, branch)
    response = client.post("/api/v1/outbox/journal/", _journal_entry("vente-caissier-0002", branch2.id), format="json")
    assert response.status_code == 403


def test_un_caissier_ne_peut_pas_supprimer_l_ecriture_d_une_autre_branche(
    login, cashier, outsider, branch, tmp_path, monkeypatch
):
    monkeypatch.setenv("NETPHARMA_DATA_DIR", str(tmp_path))
    client = login(cashier, branch)
    created = client.post("/api/v1/outbox/journal/", _journal_entry("vente-caissier-0003", branch.id), format="json")
    assert created.status_code == 201
    other = login(outsider)
    assert other.delete("/api/v1/outbox/journal/vente-caissier-0003/").status_code == 404
    assert len(client.get("/api/v1/outbox/journal/").data["entries"]) == 1


def test_le_journal_refuse_une_adresse_absolue(login, cashier, branch, tmp_path, monkeypatch):
    monkeypatch.setenv("NETPHARMA_DATA_DIR", str(tmp_path))
    client = login(cashier, branch)
    bad = _journal_entry("vente-caissier-0004", branch.id, path="//evil.example/x")
    assert client.post("/api/v1/outbox/journal/", bad, format="json").status_code == 422


# -- archives de sauvegarde : ni évasion de chemin, ni base factice ----------------------------


def _archive_with_member(tmp_path, member: str, content: bytes, name: str = "sauvegarde-2026-01-01-10h00.zip"):
    dossier = tmp_path / "backups"
    dossier.mkdir(parents=True, exist_ok=True)
    path = dossier / name
    with zipfile.ZipFile(path, "w") as archive:
        archive.writestr("netpharma.db", content)
        archive.writestr(member, b"piege")
    return path


def test_restaurer_refuse_une_archive_qui_sort_du_dossier_media(tmp_path, monkeypatch):
    from core import backup

    monkeypatch.setenv("NETPHARMA_DATA_DIR", str(tmp_path))
    db = _base_primaire(tmp_path)
    avant = db.read_bytes()
    _archive_with_member(tmp_path, "media/../../evil.txt", b"piege")

    with pytest.raises(ValueError):
        backup.restore("sauvegarde-2026-01-01-10h00.zip")

    assert db.read_bytes() == avant
    assert not (tmp_path.parent / "evil.txt").exists()


def test_restaurer_refuse_une_base_qui_n_est_pas_sqlite(tmp_path, monkeypatch):
    from core import backup

    monkeypatch.setenv("NETPHARMA_DATA_DIR", str(tmp_path))
    db = _base_primaire(tmp_path)
    avant = db.read_bytes()
    dossier = tmp_path / "backups"
    dossier.mkdir(parents=True, exist_ok=True)
    path = dossier / "sauvegarde-2026-01-02-10h00.zip"
    with zipfile.ZipFile(path, "w") as archive:
        archive.writestr("netpharma.db", b"<html>pas une base</html>")

    with pytest.raises(ValueError):
        backup.restore("sauvegarde-2026-01-02-10h00.zip")

    assert db.read_bytes() == avant


# -- surfaces HTTP : en-têtes et routes fermées par défaut -------------------------------------


def test_les_reponses_portent_les_en_tetes_de_securite(client):
    response = client.get("/api/v1/health/")
    assert response.status_code == 200
    assert response["X-Content-Type-Options"] == "nosniff"
    assert response["X-Frame-Options"] == "DENY"
    assert response["Referrer-Policy"] == "no-referrer"
    assert "default-src 'none'" in response["Content-Security-Policy"]
    assert response["Cache-Control"] == "no-store"


def test_la_documentation_et_l_admin_sont_fermes_par_defaut(client):
    assert client.get("/api/docs/").status_code == 404
    assert client.get("/api/schema/").status_code == 404
    assert client.get("/admin/").status_code == 404


def test_l_interface_web_est_servie_seulement_si_activee(client, tmp_path, settings):
    web = tmp_path / "web"
    (web / "assets").mkdir(parents=True)
    (web / "index.html").write_text("<html>NetPharma+</html>", encoding="utf-8")
    (web / "assets" / "app.js").write_text("console.log('ok')", encoding="utf-8")

    assert client.get("/").status_code == 404
    settings.SERVE_WEB_APP = True
    settings.WEB_APP_DIR = str(web)
    page = client.get("/")
    assert page.status_code == 200
    assert "NetPharma+" in b"".join(page.streaming_content).decode()
    # La page de l'application interdit tout script en ligne (seuls les fichiers du site s'exécutent).
    csp = page["Content-Security-Policy"]
    assert "script-src 'self';" in csp
    assert "script-src 'self' 'unsafe-inline'" not in csp
    assert client.get("/caisse/ventes").status_code == 200
    assert client.get("/assets/app.js").status_code == 200
    # Une route inconnue de l'API reste un 404 JSON, jamais la page de l'application.
    assert client.get("/api/v1/inconnue/").status_code == 404


def test_les_hotes_autorises_ne_contiennent_jamais_de_joker():
    from core.network import allowed_hosts

    hosts = allowed_hosts()
    assert "localhost" in hosts
    assert "*" not in hosts


def _custom_role_user(company, branch, slug, permissions, email):
    from accounts.models import Role, User, UserRole
    from conftest import PASSWORD

    role = Role.objects.create(company=company, name=slug.title(), slug=slug, permissions=permissions)
    user = User.objects.create_user(email=email, password=PASSWORD, full_name=slug.title(), default_branch=branch)
    user.branches.set([branch])
    UserRole.objects.create(user=user, role=role)
    return user


def test_une_sauvegarde_se_telecharge_en_zip(login, company, branch, super_admin, tmp_path, monkeypatch):
    """Le téléchargement ouvre le flux lui-même : Django 6 ne sait plus ouvrir un Path."""
    from core import backup

    monkeypatch.setenv("NETPHARMA_DATA_DIR", str(tmp_path))
    _base_primaire(tmp_path)
    client = login(super_admin, branch)
    created = client.post("/api/v1/backups/", {"kind": "audit"}, format="json")
    assert created.status_code == 201, created.content
    name = created.data["name"]
    response = client.get(f"/api/v1/backups/{name}/")
    assert response.status_code == 200, response.content
    assert response["Content-Type"] == "application/zip"
    payload = b"".join(response.streaming_content) if response.streaming else response.content
    assert payload.startswith(b"PK")
    assert name in response["Content-Disposition"]
    assert backup.archive_path(name).is_file()


@override_settings(EDITION="local")
def test_l_initialisation_refuse_un_appel_distant_ou_un_formulaire_tiers(client):
    payload = {
        "company": "Pharmacie Pirate",
        "business_type": "pharmacy",
        "email": "pirate@pharmacie.test",
        "password": "Pass#2026-test",
        "pin": "432198",
    }
    # Depuis le réseau local ou à travers un relais : refusé, même sans compte existant.
    remote = client.post("/api/v1/setup/", data=payload, content_type="application/json", REMOTE_ADDR="192.168.1.50")
    assert remote.status_code == 403
    relayed = client.post(
        "/api/v1/setup/",
        data=payload,
        content_type="application/json",
        HTTP_X_FORWARDED_FOR="198.51.100.7",
    )
    assert relayed.status_code == 403
    # Un simple formulaire de site tiers (sans préflight CORS) : refusé.
    form = client.post(
        "/api/v1/setup/",
        data={**payload, "password": "Pass#2026-test"},
        HTTP_ORIGIN="https://evil.example",
        HTTP_SEC_FETCH_SITE="cross-site",
    )
    assert form.status_code in (403, 415)
    # Même en JSON, une origine tierce est refusée.
    cross = client.post(
        "/api/v1/setup/",
        data=payload,
        content_type="application/json",
        HTTP_ORIGIN="https://evil.example",
        HTTP_SEC_FETCH_SITE="cross-site",
    )
    assert cross.status_code == 403
    # Sans origine déclarée, un appel marqué cross-site reste refusé.
    sans_origine = client.post(
        "/api/v1/setup/",
        data=payload,
        content_type="application/json",
        HTTP_SEC_FETCH_SITE="cross-site",
    )
    assert sans_origine.status_code == 403
    from accounts.models import User

    assert not User.objects.filter(email="pirate@pharmacie.test").exists()


@override_settings(EDITION="local")
def test_l_assistant_accepte_le_webview_tauri_marque_cross_site(client):
    """Le WebView Tauri (http://tauri.localhost) appelle 127.0.0.1 en cross-site : l'origine
    étant déclarée, l'initialisation doit aboutir au lieu de rester bloquée en 403."""
    response = client.post(
        "/api/v1/setup/",
        data={
            "company": "Pharmacie Tauri",
            "business_type": "pharmacy",
            "email": "gerant@tauri.test",
            "password": "Pass#2026-test",
            "pin": "432198",
            "devices": 2,
            "months": 12,
        },
        content_type="application/json",
        HTTP_ORIGIN="http://tauri.localhost",
        HTTP_SEC_FETCH_SITE="cross-site",
    )

    assert response.status_code == 201, response.content
    assert response.data["company"] == "Pharmacie Tauri"
    assert response.data["devices"] == 2


def test_le_journal_refuse_un_role_sans_droit_de_caisse_ni_de_stock(
    login, company, branch, super_admin, tmp_path, monkeypatch
):
    monkeypatch.setenv("NETPHARMA_DATA_DIR", str(tmp_path))
    # Un lecteur catalogue et un rôle personnalisé sans caisse/stock ne lisent ni n'écrivent la file :
    # elle contient les ventes et mouvements hors-ligne de la pharmacie.
    reader = _custom_role_user(company, branch, "lecteur-catalogue", [pc.PRODUCT_VIEW], "lecteur@soleil.ci")
    client = login(reader, branch)
    assert client.get("/api/v1/outbox/journal/").status_code == status.HTTP_403_FORBIDDEN
    entry = _journal_entry("vente-lecteur-0001", branch.id)
    assert client.post("/api/v1/outbox/journal/", entry, format="json").status_code == status.HTTP_403_FORBIDDEN

    admin = login(super_admin, branch)
    created = admin.post("/api/v1/outbox/journal/", entry, format="json")
    assert created.status_code == 201, created.content
    assert client.delete("/api/v1/outbox/journal/vente-lecteur-0001/").status_code == status.HTTP_403_FORBIDDEN

    # Un caissier (SALE_CREATE + SALE_VIEW) lit, dépose et peut retirer une écriture de sa branche.
    cashier_user = _custom_role_user(
        company, branch, "caissier-journal", [pc.SALE_CREATE, pc.SALE_VIEW], "caisse-j@soleil.ci"
    )
    cashier = login(cashier_user, branch)
    assert cashier.get("/api/v1/outbox/journal/").status_code == status.HTTP_200_OK
    assert cashier.post(
        "/api/v1/outbox/journal/", _journal_entry("vente-caissier-0100", branch.id), format="json"
    ).status_code == 201
    assert cashier.delete("/api/v1/outbox/journal/vente-caissier-0100/").status_code == 204


def test_le_journal_plafonne_le_nombre_d_ecritures_et_les_octets(
    login, super_admin, branch, tmp_path, monkeypatch
):
    from core import journal

    monkeypatch.setenv("NETPHARMA_DATA_DIR", str(tmp_path))
    monkeypatch.setattr(journal, "MAX_ENTRIES", 2)
    client = login(super_admin, branch)

    first = _journal_entry("vente-quota-0001", branch.id)
    second = _journal_entry("vente-quota-0002", branch.id)
    assert client.post("/api/v1/outbox/journal/", first, format="json").status_code == 201
    assert client.post("/api/v1/outbox/journal/", second, format="json").status_code == 201
    full = client.post("/api/v1/outbox/journal/", _journal_entry("vente-quota-0003", branch.id), format="json")
    assert full.status_code == 400
    assert "plein" in full.data["detail"]
    # Réécrire une clé déjà connue (même branche) reste permis : c'est une mise à jour, pas une entrée.
    assert client.post("/api/v1/outbox/journal/", first, format="json").status_code == 201

    monkeypatch.setattr(journal, "MAX_TOTAL_BYTES", 10)
    oversized = client.post("/api/v1/outbox/journal/", _journal_entry("vente-quota-0004", branch.id), format="json")
    assert oversized.status_code == 400
    assert "plein" in oversized.data["detail"]
    assert journal.pending_count() == 2


def test_les_sauvegardes_exigent_la_permission_dediee(login, company, branch, super_admin, tmp_path, monkeypatch):
    monkeypatch.setenv("NETPHARMA_DATA_DIR", str(tmp_path))
    # Un compte qui gère les paramètres mais pas les sauvegardes ne peut ni lister ni télécharger
    # l'archive : elle contient toute la base (empreintes de mots de passe et de PIN comprises).
    settings_only = _custom_role_user(company, branch, "params-seuls", [pc.SETTINGS_MANAGE], "params@soleil.ci")
    client = login(settings_only, branch)
    assert client.get("/api/v1/backups/").status_code == 403
    assert client.post("/api/v1/backups/", {}, format="json").status_code == 403

    admin = login(super_admin, branch)
    listing = admin.get("/api/v1/backups/")
    assert listing.status_code == 200


def test_le_journal_refuse_une_branche_invalide_ou_inconnue_pour_le_super_admin(
    login, super_admin, branch, tmp_path, monkeypatch
):
    monkeypatch.setenv("NETPHARMA_DATA_DIR", str(tmp_path))
    admin = login(super_admin, branch)
    bad = client_post(admin, "vente-super-admin-01", "toto")
    assert bad.status_code in (400, 403, 422)
    unknown = client_post(admin, "vente-super-admin-02", 999999)
    assert unknown.status_code == 403
    assert admin.get("/api/v1/outbox/journal/").data["entries"] == []


def client_post(client, key, branch_id):
    entry = _journal_entry(key, branch_id)
    return client.post("/api/v1/outbox/journal/", entry, format="json")
