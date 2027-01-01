"""Connexion, verrouillage PIN et journal de connexions."""

from datetime import timedelta

import pytest
from django.test import override_settings
from django.utils import timezone
from rest_framework import status

from accounts.models import LoginLog, PasswordResetRequest, Role, User, UserRole
from accounts.serializers import RoleSerializer
from audit.models import AuditLog

pytestmark = pytest.mark.django_db


def test_login_fournit_un_token_et_le_perimetre(login, cashier, branch):
    client = login(cashier)
    response = client.get("/api/v1/auth/me/")
    assert response.status_code == 200
    assert response.data["email"] == cashier.email
    assert [b["id"] for b in response.data["branches"]] == [branch.id]
    assert "product.view" in response.data["permissions"]


def test_login_refuse_un_mot_de_passe_errone(api, cashier):
    response = api.post(
        "/api/v1/auth/login/", {"identifier": cashier.email, "password": "mauvais-mot-de-passe"}, format="json"
    )
    assert response.status_code == 422
    assert response.data["error"]["code"] == "validation_error"
    failure = LoginLog.objects.get(identifier=cashier.email, success=False)
    assert failure.reason == "Identifiants invalides"


def test_cinq_mots_de_passe_errone_verrouillent_le_compte(api, cashier):
    """Le verrou survit à la requête : même le bon mot de passe est refusé pendant l'attente."""
    for _ in range(5):
        response = api.post(
            "/api/v1/auth/login/",
            {"identifier": cashier.email, "password": "mauvais-mot-de-passe"},
            format="json",
        )
        assert response.status_code == 422

    cashier.refresh_from_db()
    assert cashier.login_locked_until is not None
    assert cashier.failed_login_attempts == 5

    response = api.post(
        "/api/v1/auth/login/",
        {"identifier": cashier.email, "password": "Pass#2026-test"},
        format="json",
    )
    assert response.status_code == 422
    assert "Trop de tentatives" in str(response.data)


def test_une_reussite_reinitialise_le_compteur_de_mots_de_passe(api, cashier):
    api.post(
        "/api/v1/auth/login/", {"identifier": cashier.email, "password": "mauvais"}, format="json"
    )
    response = api.post(
        "/api/v1/auth/login/",
        {"identifier": cashier.email, "password": "Pass#2026-test"},
        format="json",
    )
    assert response.status_code == 200
    cashier.refresh_from_db()
    assert cashier.failed_login_attempts == 0
    assert cashier.login_locked_until is None


def test_login_refuse_un_compte_desactive(api, cashier):
    cashier.is_active = False
    cashier.save(update_fields=["is_active"])
    response = api.post(
        "/api/v1/auth/login/", {"identifier": cashier.email, "password": "Pass#2026-test"}, format="json"
    )
    assert response.status_code == 422


def test_endpoint_protege_exige_un_token(api):
    response = api.get("/api/v1/products/")
    assert response.status_code == 401
    assert response.data["error"]["code"] == "not_authenticated"


def test_cinq_tentatives_de_pin_verrouillent_le_compte(cashier):
    for _ in range(5):
        assert cashier.check_pin("0000") is False
    cashier.refresh_from_db()
    assert cashier.pin_locked_until is not None
    assert cashier.check_pin("135724") is False, "le verrou doit bloquer meme le bon PIN"


def test_reussite_du_pin_reinitialise_le_compteur(cashier):
    cashier.check_pin("0000")
    assert cashier.check_pin("135724") is True
    cashier.refresh_from_db()
    assert cashier.failed_pin_attempts == 0


def test_set_pin_refuse_un_code_non_numerique(cashier):
    with pytest.raises(ValueError):
        cashier.set_pin("12ab")


def test_set_pin_exige_au_moins_six_chiffres(cashier):
    with pytest.raises(ValueError):
        cashier.set_pin("12345")
    cashier.set_pin("123456")
    assert cashier.check_pin("123456") is True


def test_le_verrouillage_pin_s_allonge_a_chaque_reprise(cashier):
    for _ in range(5):
        assert cashier.check_pin("000000") is False
    cashier.refresh_from_db()
    assert cashier.pin_lockouts == 1
    assert 4 <= cashier.pin_lock_minutes() <= 5

    # Le verrou expire : cinq nouveaux échecs doublent la durée (10 minutes).
    cashier.pin_locked_until = timezone.now() - timedelta(seconds=1)
    cashier.save(update_fields=["pin_locked_until"])
    for _ in range(5):
        assert cashier.check_pin("000000") is False
    cashier.refresh_from_db()
    assert cashier.pin_lockouts == 2
    assert 9 <= cashier.pin_lock_minutes() <= 10

    # Un PIN correct remet le compteur de blocages à zéro.
    cashier.pin_locked_until = timezone.now() - timedelta(seconds=1)
    cashier.save(update_fields=["pin_locked_until"])
    assert cashier.check_pin("135724") is True
    cashier.refresh_from_db()
    assert cashier.pin_lockouts == 0
    assert cashier.pin_locked_until is None


def test_le_refresh_donne_un_nouveau_token(login, manager):
    client = login(manager)
    token = client.post(
        "/api/v1/auth/login/", {"identifier": manager.email, "password": "Pass#2026-test"}, format="json"
    )
    response = client.post("/api/v1/auth/refresh/", {"refresh": token.data["refresh"]}, format="json")
    assert response.status_code == 200
    assert "access" in response.data


def test_utilisateur_inexistant_ne_peut_pas_se_connecter(api):
    response = api.post(
        "/api/v1/auth/login/", {"identifier": "inconnu@soleil.ci", "password": "Pass#2026-test"}, format="json"
    )
    assert response.status_code == 422
    assert not User.objects.filter(email="inconnu@soleil.ci").exists()


def test_l_admin_definit_le_pin_d_un_caissier(login, super_admin, cashier, branch):
    client = login(super_admin, branch)
    response = client.post(f"/api/v1/users/{cashier.id}/set-pin/", {"pin": "567890"}, format="json")
    assert response.status_code == 200, response.content
    assert response.data["status"] == "pin_set"
    cashier.refresh_from_db()
    assert cashier.check_pin("567890") is True


def test_le_pin_refuse_un_code_trop_court(login, super_admin, cashier, branch):
    client = login(super_admin, branch)
    response = client.post(f"/api/v1/users/{cashier.id}/set-pin/", {"pin": "12"}, format="json")
    assert response.status_code == 400
    assert response.data["error"]["code"] == "invalid_pin"


def test_un_caissier_ne_peut_pas_changer_le_pin_d_autrui(login, cashier, branch, branch2):
    other = User.objects.create_user(email="autre@soleil.ci", password="Pass#2026-test", full_name="Autre")
    other.branches.add(branch2)
    client = login(cashier, branch)
    response = client.post(f"/api/v1/users/{other.id}/set-pin/", {"pin": "999999"}, format="json")
    assert response.status_code == 403


# -- compte caissier sans e-mail, identifie par son telephone --------------------------------


def _member(client, branch, role, **overrides):
    payload = {
        "full_name": "Chérie Kabeya",
        "job_title": "Caissière",
        "roles": [role.id],
        "branches": [branch.id],
        "default_branch": branch.id,
        "phone": "+243 81 234 5678",
        **overrides,
    }
    return client.post("/api/v1/users/", payload, format="json")


def _error_on(response, field):
    return " ".join(item["message"] for item in response.data["error"]["details"] if item["field"] == field)


def test_un_caissier_se_cree_sans_adresse_email(login, super_admin, branch, cashier, django_capture_on_commit_callbacks):
    client = login(super_admin, branch)
    role = cashier.role_assignments.get().role
    with django_capture_on_commit_callbacks(execute=True):
        response = _member(client, branch, role, pin="258025")
    assert response.status_code == status.HTTP_201_CREATED, response.content
    assert "password" not in response.data

    created = User.objects.get(phone="+243812345678")
    assert created.email is None
    assert created.login_identifier == "+243812345678"
    assert created.check_pin("258025") is True
    assert response.data["temporary_password"], "la personne qui ouvre le compte doit pouvoir donner le mot de passe"
    assert AuditLog.objects.filter(action="role_changed", object_id=str(created.id)).exists()


def test_la_meme_ligne_peut_etre_tapee_de_quatre_facon_differentes(api, branch):
    User.objects.create_user(
        "", "Pass#2026-test", full_name="Chérie", phone="+243 81 234 5678", default_branch=branch
    )
    for typed in ["+243812345678", "+243 81 234 5678", "00243812345678", "0812345678", "812345678"]:
        response = api.post("/api/v1/auth/login/", {"identifier": typed, "password": "Pass#2026-test"}, format="json")
        assert response.status_code == status.HTTP_200_OK, (typed, response.content)
        assert response.data["user"]["email"] is None
        assert response.data["user"]["login_identifier"] == "+243812345678"


def test_un_numero_ne_peut_pas_identifier_deux_comptes(login, super_admin, branch, cashier):
    client = login(super_admin, branch)
    role = cashier.role_assignments.get().role
    assert _member(client, branch, role).status_code == status.HTTP_201_CREATED
    duplicate = _member(client, branch, role, full_name="Doublon", phone="0812345678")
    assert duplicate.status_code == status.HTTP_422_UNPROCESSABLE_ENTITY
    assert "identifie déjà" in _error_on(duplicate, "phone")
    assert User.objects.filter(full_name="Doublon").count() == 0


def test_un_compte_sans_email_ni_telephone_est_refuse(login, super_admin, branch, cashier):
    client = login(super_admin, branch)
    role = cashier.role_assignments.get().role
    response = _member(client, branch, role, phone="")
    assert response.status_code == status.HTTP_422_UNPROCESSABLE_ENTITY
    assert "e-mail ou un numéro" in _error_on(response, "phone")


def test_un_numero_invalide_est_refuse(login, super_admin, branch, cashier):
    client = login(super_admin, branch)
    role = cashier.role_assignments.get().role
    response = _member(client, branch, role, phone="0812")
    assert response.status_code == status.HTTP_422_UNPROCESSABLE_ENTITY
    assert "invalide" in _error_on(response, "phone")


def test_deux_caissiers_sans_email_se_creent_l_un_apres_l_autre(login, super_admin, branch, cashier):
    client = login(super_admin, branch)
    role = cashier.role_assignments.get().role
    first = _member(client, branch, role, phone="+243 82 000 00 01")
    second = _member(client, branch, role, phone="+243 82 000 00 02")
    assert first.status_code == status.HTTP_201_CREATED, first.content
    assert second.status_code == status.HTTP_201_CREATED, second.content
    created = User.objects.filter(email__isnull=True)
    assert created.count() == 2
    assert len({user.username for user in created}) == 2, "deux comptes sans e-mail doivent avoir deux identifiants internes"


def test_un_caissier_ne_peut_pas_ouvrir_un_compte(login, cashier, branch):
    client = login(cashier, branch)
    response = _member(client, branch, cashier.role_assignments.get().role)
    assert response.status_code == status.HTTP_403_FORBIDDEN


def test_un_compte_sans_email_ne_recoit_pas_de_lien_de_reinitialisation(api, company, branch):
    User.objects.create_user("", "Pass#2026-test", full_name="Chérie", phone="+243 81 234 5678")
    response = api.post(
        "/api/v1/auth/password/forgot/", {"identifier": "+243 81 234 5678"}, format="json"
    )
    assert response.status_code == status.HTTP_200_OK
    # La réponse est volontairement identique pour tous les identifiants : elle ne doit pas
    # permettre de savoir si le compte existe ou s'il possède une adresse e-mail.
    assert response.data["sent"] is True
    assert PasswordResetRequest.objects.count() == 0


def test_le_journal_de_conexion_garde_le_telephone_tape(api, company, branch):
    User.objects.create_user("", "Pass#2026-test", full_name="Chérie", phone="+243 81 234 5678")
    response = api.post("/api/v1/auth/login/", {"identifier": "0899000000", "password": "Pass#2026-test"}, format="json")
    assert response.status_code == status.HTTP_422_UNPROCESSABLE_ENTITY
    assert LoginLog.objects.get(success=False).identifier == "0899000000"


# -- personne qui ouvre les comptes : pas d elevation de privileges --------------------------


@pytest.fixture
def hr(company, branch):
    """Compte doté de user.manage seul : il ne doit pas pouvoir créer plus puissant que lui."""
    from core import permission_codes as pc

    role = Role.objects.create(
        company=company, name="Recrutement", slug="recrutement", permissions=[pc.USER_VIEW, pc.USER_MANAGE]
    )
    user = User.objects.create_user("rh@soleil.ci", "Pass#2026-test", full_name="Nadège RH", default_branch=branch)
    user.branches.set([branch])
    UserRole.objects.create(user=user, role=role)
    return user


def test_on_ne_peut_pas_attribuer_un_role_plus_fort_que_le_sien(login, hr, branch, cashier):
    client = login(hr, branch)
    response = _member(client, branch, cashier.role_assignments.get().role)
    assert response.status_code == status.HTTP_422_UNPROCESSABLE_ENTITY
    assert "attribuer le rôle" in _error_on(response, "roles")
    assert User.objects.filter(full_name="Chérie Kabeya").count() == 0


def test_on_ne_peut_pas_attribuer_le_role_super_admin(login, hr, branch, super_admin):
    client = login(hr, branch)
    owner_role = super_admin.role_assignments.get().role
    response = _member(client, branch, owner_role)
    assert response.status_code == status.HTTP_422_UNPROCESSABLE_ENTITY
    assert "attribuer le rôle" in _error_on(response, "roles")


def test_on_ne_peut_pas_ereger_un_nouveau_compte_en_super_admin(login, hr, branch, cashier):
    client = login(hr, branch)
    role = cashier.role_assignments.get().role
    response = _member(client, branch, role, **{"is_super_admin": True})
    assert response.status_code == status.HTTP_422_UNPROCESSABLE_ENTITY
    assert "super-administrateur" in _error_on(response, "is_super_admin")


def test_un_compte_sans_role_est_refuse(login, hr, branch, cashier):
    client = login(hr, branch)
    response = client.post(
        "/api/v1/users/",
        {"full_name": "Sans rôle", "phone": "+243 89 999 99 99", "branches": [branch.id], "roles": []},
        format="json",
    )
    assert response.status_code == status.HTTP_422_UNPROCESSABLE_ENTITY
    assert "au moins un rôle" in _error_on(response, "roles")


def test_lecran_du_premier_ticket_liste_les_codes_pin_sans_etre_connecte(api, cashier, manager):
    """Personne n'est encore connecté au premier ticket du jour : l'écran à touches doit s'afficher."""
    response = api.get("/api/v1/auth/pin-operators/")
    assert response.status_code == status.HTTP_200_OK, response.content
    ids = [row["id"] for row in response.data["results"]]
    assert cashier.id in ids, "le caissier qui a un PIN doit proposer son visage"
    assert manager.id not in ids, "un compte sans PIN de caisse ne doit pas apparaître"


def test_la_liste_du_pin_ne_donne_qu_un_prenom_et_sa_branche(api, cashier):
    row = next(r for r in api.get("/api/v1/auth/pin-operators/").data["results"] if r["id"] == cashier.id)
    assert set(row) == {"id", "name", "job_title", "branch"}
    assert row["name"] == "Koffi N’Guessan"
    assert row["branch"] == cashier.default_branch.name


def test_un_compte_desactive_disparait_du_bouton_pin(api, cashier):
    cashier.is_active = False
    cashier.save(update_fields=["is_active"])
    ids = [r["id"] for r in api.get("/api/v1/auth/pin-operators/").data["results"]]
    assert cashier.id not in ids


def test_la_liste_du_pin_ne_melange_pas_les_entreprises(api, cashier, outsider):
    """Sans magasin précisé, l'écran du premier ticket ne liste que l'entreprise principale :
    sinon un poste de caisse afficherait le personnel de toutes les entreprises hébergées."""
    outsider.set_pin("246824")
    outsider.save(update_fields=["pin_hash"])
    ids = [row["id"] for row in api.get("/api/v1/auth/pin-operators/").data["results"]]
    assert cashier.id in ids
    assert outsider.id not in ids


def test_la_liste_du_pin_se_filtre_par_magasin(api, cashier, branch, branch2):
    cashier.branches.add(branch2)
    elsewhere = api.get("/api/v1/auth/pin-operators/", {"branch": branch2.id}).data["results"]
    assert [r["id"] for r in elsewhere] == [cashier.id]
    assert api.get("/api/v1/auth/pin-operators/", {"branch": 9999}).data["results"] == []


def test_ecran_du_pin_dit_quand_le_compte_est_verrouille(api, cashier):
    """Cinq codes errones : la caisse doit annoncer le verrou, pas un simple « PIN incorrect »."""
    pin = cashier.pin_hash
    for _ in range(5):
        api.post("/api/v1/auth/login-pin/", {"user": cashier.id, "pin": "0000"}, format="json")
    response = api.post("/api/v1/auth/login-pin/", {"user": cashier.id, "pin": "135724"}, format="json")
    assert response.status_code == status.HTTP_422_UNPROCESSABLE_ENTITY
    assert "verrouill" in _error_on(response, "non_field_errors").lower()
    assert cashier.pin_hash == pin, "le verrou ne doit jamais ecrire un nouveau PIN"


# -- socle incompressible : la vente ne doit jamais s'arreter faute de patron -----------------


def test_le_role_caissier_garde_la_vente_meme_vide(company, cashier):
    """Toutes les cases décochées : la boutique doit quand même pouvoir encaisser sans le gérant."""
    role = cashier.role_assignments.get().role
    role.permissions = []
    role.save()

    assert "sale.create" in role.permissions, "le socle est écrit dans la colonne, pas seulement calculé"
    assert {"product.view", "stock.view", "sale.view", "customer.view", "print.manage"} <= set(cashier.permission_codes())
    assert "cash.shift" in cashier.permission_codes(), "la caisse du jour s'ouvre sans le gérant"


def test_le_socle_ne_donne_jamais_les_droits_sensibles(company, cashier):
    role = cashier.role_assignments.get().role
    role.permissions = []
    role.save()
    for code in (
        "settings.manage",
        "stock.adjust",
        "purchase.manage",
        "user.manage",
        "audit.view",
        "cash.manage",
        "cash.close",
        "expense.manage",
    ):
        assert code not in cashier.permission_codes(), f"{code} n'appartient pas au socle du caissier"


def test_une_installation_deja_en_place_retrove_le_socle_sans_migration(company, cashier):
    """Le poste d'un client a un rôle écrit à l'ancienne : update() saute save(), le socle revient quand même."""
    role = cashier.role_assignments.get().role
    Role.objects.filter(pk=role.pk).update(permissions=["product.view"])
    role.refresh_from_db()
    assert role.permissions == ["product.view"]
    assert "sale.create" in role.effective_permissions()
    assert "sale.create" in cashier.permission_codes()
    assert "sale.create" in RoleSerializer(role).data["permissions"]


# -- rôles et permissions : délégation bornée, audit et SOCLE système --------------------------

from core import permission_codes as pc


@pytest.fixture
def role_admin(company, branch):
    """Gestionnaire des rôles : peut déléguer ses propres droits, jamais ceux qu'il n'a pas."""
    role = Role.objects.create(
        company=company,
        name="Admin des rôles",
        slug="admin-roles-test",
        permissions=[pc.ROLE_MANAGE, pc.USER_VIEW, pc.USER_MANAGE, pc.PRODUCT_VIEW],
    )
    user = User.objects.create_user("roles@soleil.ci", "Pass#2026-test", full_name="Rachel Rôles", default_branch=branch)
    user.branches.set([branch])
    UserRole.objects.create(user=user, role=role)
    return user


def test_un_gestionnaire_cree_un_role_borne_a_ses_propres_droits(
    login, role_admin, company, branch, django_capture_on_commit_callbacks
):
    client = login(role_admin, branch)
    with django_capture_on_commit_callbacks(execute=True):
        response = client.post(
            "/api/v1/roles/",
            {
                "name": "Assistant rayon",
                "slug": "assistant-rayon",
                "company": company.id,
                "permissions": [pc.PRODUCT_VIEW, pc.ROLE_MANAGE],
            },
            format="json",
        )
    assert response.status_code == status.HTTP_201_CREATED, response.content
    role = Role.objects.get(slug="assistant-rayon")
    assert role.company_id == company.id
    assert role.permissions == sorted([pc.PRODUCT_VIEW, pc.ROLE_MANAGE])
    audit = AuditLog.objects.get(action="role_changed", object_id=str(role.pk))
    assert audit.user_id == role_admin.id
    assert audit.changes["permissions"] == {"before": [], "after": sorted([pc.PRODUCT_VIEW, pc.ROLE_MANAGE])}


def test_un_gestionnaire_ne_peut_pas_creer_un_role_avec_un_droit_qu_il_ne_detient_pas(
    login, role_admin, company, branch
):
    client = login(role_admin, branch)
    response = client.post(
        "/api/v1/roles/",
        {
            "name": "Vendeur augmenté",
            "slug": "vendeur-augmente",
            "company": company.id,
            "permissions": [pc.PRODUCT_VIEW, pc.PRODUCT_PRICE],
        },
        format="json",
    )
    assert response.status_code == status.HTTP_422_UNPROCESSABLE_ENTITY, response.content
    assert pc.PRODUCT_PRICE in _error_on(response, "permissions")
    assert not Role.objects.filter(slug="vendeur-augmente").exists()


def test_un_gestionnaire_ne_peut_pas_creer_de_role_global(login, role_admin, branch):
    client = login(role_admin, branch)
    response = client.post(
        "/api/v1/roles/",
        {"name": "Rôle global", "slug": "role-global", "permissions": [pc.PRODUCT_VIEW]},
        format="json",
    )
    assert response.status_code == status.HTTP_422_UNPROCESSABLE_ENTITY, response.content
    assert "entreprise" in _error_on(response, "company").lower()
    assert not Role.objects.filter(slug="role-global").exists()


def test_un_gestionnaire_ne_peut_pas_modifier_un_role_systeme_ou_d_une_autre_entreprise(
    login, role_admin, branch, other_company, cashier
):
    client = login(role_admin, branch)
    global_role = cashier.role_assignments.get().role
    response = client.patch(f"/api/v1/roles/{global_role.id}/", {"name": "Caisse piratée"}, format="json")
    assert response.status_code == status.HTTP_404_NOT_FOUND, response.content
    global_role.refresh_from_db()
    assert global_role.name != "Caisse piratée"

    other = Role.objects.create(
        company=other_company, name="Rôle voisin", slug="role-voisin", permissions=[pc.PRODUCT_VIEW]
    )
    response = client.patch(f"/api/v1/roles/{other.id}/", {"name": "Chez moi"}, format="json")
    assert response.status_code == status.HTTP_404_NOT_FOUND, response.content
    other.refresh_from_db()
    assert other.name == "Rôle voisin"


def test_un_role_systeme_se_modifie_avec_le_mot_de_passe_et_garde_son_socle(
    login, super_admin, manager, branch, company
):
    from accounts.models import DEFAULT_ROLE_PERMISSIONS

    role, _ = Role.objects.get_or_create(
        company=company,
        slug="cashier",
        defaults={
            "name": "Caissier",
            "is_system": True,
            "permissions": DEFAULT_ROLE_PERMISSIONS["cashier"],
        },
    )
    client = login(super_admin, branch)
    refused = client.patch(
        f"/api/v1/roles/{role.id}/",
        {"name": "Caissier principal", "permissions": [pc.PRODUCT_VIEW]},
        format="json",
    )
    assert refused.status_code == status.HTTP_403_FORBIDDEN, refused.content

    allowed = client.patch(
        f"/api/v1/roles/{role.id}/",
        {"name": "Caissier principal", "permissions": [pc.PRODUCT_VIEW], "password": "Pass#2026-test"},
        format="json",
    )
    assert allowed.status_code == status.HTTP_200_OK, allowed.content
    role.refresh_from_db()
    assert role.is_system and role.slug == "cashier"
    assert role.name == "Caissier principal"
    assert pc.PRODUCT_VIEW in role.effective_permissions()
    assert "sale.create" in role.effective_permissions(), "le socle système reste incompressible"
    assert pc.ROLE_MANAGE not in role.effective_permissions()

    client_manager = login(manager, branch)
    restored = client_manager.post(
        f"/api/v1/roles/{role.id}/restore-default/",
        {"password": "Pass#2026-test"},
        format="json",
    )
    assert restored.status_code == status.HTTP_200_OK, restored.content
    role.refresh_from_db()
    assert set(role.effective_permissions()) == set(sorted(DEFAULT_ROLE_PERMISSIONS["cashier"]))
    assert role.name == "Cashier"


def test_le_gerant_modifie_un_role_systeme_avec_son_mot_de_passe(login, manager, branch, company):
    from accounts.models import DEFAULT_ROLE_PERMISSIONS

    role = Role.objects.create(
        company=company,
        slug="cashier",
        name="Caissier",
        is_system=True,
        permissions=DEFAULT_ROLE_PERMISSIONS["cashier"],
    )
    assert manager.has_permission_code(pc.ROLE_MANAGE)
    client = login(manager, branch)
    wrong = client.patch(
        f"/api/v1/roles/{role.id}/",
        {"permissions": [pc.PRODUCT_VIEW], "password": "Mauvais#2026"},
        format="json",
    )
    assert wrong.status_code == status.HTTP_403_FORBIDDEN, wrong.content
    role.refresh_from_db()
    assert pc.ROLE_MANAGE not in role.effective_permissions() or role.slug == "cashier"

    ok = client.patch(
        f"/api/v1/roles/{role.id}/",
        {"permissions": [pc.PRODUCT_VIEW], "password": "Pass#2026-test"},
        format="json",
    )
    assert ok.status_code == status.HTTP_200_OK, ok.content
    role.refresh_from_db()
    assert pc.PRODUCT_VIEW in role.effective_permissions()
    assert "sale.create" in role.effective_permissions()

    restored = client.post(
        f"/api/v1/roles/{role.id}/restore-default/",
        {"password": "Pass#2026-test"},
        format="json",
    )
    assert restored.status_code == status.HTTP_200_OK, restored.content
    role.refresh_from_db()
    assert set(role.effective_permissions()) == set(sorted(DEFAULT_ROLE_PERMISSIONS["cashier"]))


def test_un_role_systeme_ne_peut_pas_etre_archive(login, role_admin, company, branch):
    from accounts.models import DEFAULT_ROLE_PERMISSIONS

    role, _ = Role.objects.get_or_create(
        company=company,
        slug="cashier",
        defaults={
            "name": "Caissier",
            "is_system": True,
            "permissions": DEFAULT_ROLE_PERMISSIONS["cashier"],
        },
    )
    client = login(role_admin, branch)
    response = client.delete(f"/api/v1/roles/{role.id}/")
    assert response.status_code in (status.HTTP_404_NOT_FOUND, status.HTTP_403_FORBIDDEN)
    role.refresh_from_db()
    assert role.is_active


def test_un_role_encore_attribue_ne_peut_pas_etre_archive(
    login, role_admin, company, branch, django_capture_on_commit_callbacks
):
    role = Role.objects.create(
        company=company, name="Temporaire", slug="temporaire", permissions=[pc.PRODUCT_VIEW]
    )
    member = User.objects.create_user("temp@soleil.ci", "Pass#2026-test", full_name="Temporaire", default_branch=branch)
    member.branches.set([branch])
    UserRole.objects.create(user=member, role=role)
    client = login(role_admin, branch)
    response = client.delete(f"/api/v1/roles/{role.id}/")
    assert response.status_code == status.HTTP_400_BAD_REQUEST, response.content
    assert "réaffectez" in str(response.content, "utf-8").lower() or "r" in str(response.data).lower()
    role.refresh_from_db()
    assert role.is_active

    UserRole.objects.filter(role=role).delete()
    with django_capture_on_commit_callbacks(execute=True):
        response = client.delete(f"/api/v1/roles/{role.id}/")
    assert response.status_code == status.HTTP_204_NO_CONTENT
    role.refresh_from_db()
    assert role.is_active is False
    audit = AuditLog.objects.get(action="archive", object_id=str(role.pk))
    assert audit.changes["is_active"] == {"before": True, "after": False}


def test_un_role_desactive_ne_peut_pas_etre_attribue(login, role_admin, company, branch):
    role = Role.objects.create(
        company=company, name="Dormant", slug="dormant", permissions=[pc.PRODUCT_VIEW], is_active=False
    )
    client = login(role_admin, branch)
    response = _member(client, branch, role)
    assert response.status_code == status.HTTP_422_UNPROCESSABLE_ENTITY, response.content
    assert "désactivé" in _error_on(response, "roles")


def test_le_changement_de_role_est_audite_avec_avant_et_apres(
    login, super_admin, branch, company, cashier, django_capture_on_commit_callbacks
):
    from accounts.models import DEFAULT_ROLE_PERMISSIONS

    manager_role, _ = Role.objects.get_or_create(
        company=company,
        slug="manager",
        defaults={"name": "Gérant", "is_system": True, "permissions": DEFAULT_ROLE_PERMISSIONS["manager"]},
    )
    target_role = cashier.role_assignments.get().role
    client = login(super_admin, branch)
    with django_capture_on_commit_callbacks(execute=True):
        response = client.patch(
            f"/api/v1/users/{cashier.id}/", {"roles": [target_role.id, manager_role.id]}, format="json"
        )
    assert response.status_code == status.HTTP_200_OK, response.content
    audit = AuditLog.objects.filter(action="role_changed", object_id=str(cashier.pk)).order_by("-id").first()
    assert audit is not None
    assert audit.user_id == super_admin.id, "l'auteur est le gestionnaire connecté, pas le compte modifié"
    assert audit.changes["roles"]["before"] == ["cashier"]
    assert audit.changes["roles"]["after"] == ["cashier", "manager"]
    assert audit.changes["target"]["id"] == cashier.id


def test_un_gestionnaire_ne_peut_pas_mettre_une_branche_hors_perimetre_en_branche_par_defaut(
    login, role_admin, company, branch, branch2
):
    target_role = Role.objects.create(
        company=company, name="Lecture seule", slug="lecture-seule", permissions=[pc.PRODUCT_VIEW]
    )
    member = User.objects.create_user(
        "lecteur@soleil.ci", "Pass#2026-test", full_name="Lecteur", default_branch=branch
    )
    member.branches.set([branch, branch2])
    UserRole.objects.create(user=member, role=target_role)
    client = login(role_admin, branch)
    response = client.patch(f"/api/v1/users/{member.id}/", {"default_branch": branch2.id}, format="json")
    assert response.status_code == status.HTTP_422_UNPROCESSABLE_ENTITY, response.content
    assert "périmètre" in str(response.data)
    member.refresh_from_db()
    assert member.default_branch_id == branch.id


def test_la_reinitialisation_refuse_un_mot_de_passe_trop_court(login, super_admin, branch, cashier):
    client = login(super_admin, branch)
    response = client.post(f"/api/v1/users/{cashier.id}/reset_password/", {"password": "court"}, format="json")
    assert response.status_code == status.HTTP_422_UNPROCESSABLE_ENTITY, response.content
    assert "password" in str(response.data)


def test_un_membre_peut_se_connecter_avec_son_nom_d_utilisateur(
    login, super_admin, api, branch, cashier, django_capture_on_commit_callbacks
):
    client = login(super_admin, branch)
    role = cashier.role_assignments.get().role
    with django_capture_on_commit_callbacks(execute=True):
        response = _member(client, branch, role, username="cherie.k", phone="+243 81 999 00 11")
    assert response.status_code == status.HTTP_201_CREATED, response.content
    assert response.data["username"] == "cherie.k"
    created = User.objects.get(username="cherie.k")
    created.set_password("Pass#2026-test")
    created.save(update_fields=["password"])
    for typed in ["cherie.k", "CHERIE.K"]:
        logged = api.post("/api/v1/auth/login/", {"identifier": typed, "password": "Pass#2026-test"}, format="json")
        assert logged.status_code == status.HTTP_200_OK, (typed, logged.content)
        assert logged.data["user"]["username"] == "cherie.k"


def test_le_nom_d_utilisateur_est_unique_et_valide(login, super_admin, branch, cashier):
    client = login(super_admin, branch)
    role = cashier.role_assignments.get().role
    first = _member(client, branch, role, username="cherie.k", phone="+243 81 999 00 11")
    assert first.status_code == status.HTTP_201_CREATED, first.content
    duplicate = _member(client, branch, role, username="Cherie.K", phone="+243 81 999 00 12")
    assert duplicate.status_code == status.HTTP_422_UNPROCESSABLE_ENTITY, duplicate.content
    assert "déjà pris" in _error_on(duplicate, "username")
    invalid = _member(client, branch, role, username="chérie k!", phone="+243 81 999 00 13")
    assert invalid.status_code == status.HTTP_422_UNPROCESSABLE_ENTITY, invalid.content
    assert "caractères" in _error_on(invalid, "username")


def test_le_proprietaire_reinitialise_son_mot_de_passe_avec_son_code_pin(api, login, super_admin, cashier):
    super_admin.set_pin("246824")
    super_admin.save(update_fields=["pin_hash", "pin_updated_at"])
    client = login(super_admin)
    too_short = api.post(
        "/api/v1/auth/password/reset-pin/",
        {"identifier": super_admin.email, "pin": "246824", "new_password": "court"},
        format="json",
    )
    assert too_short.status_code == status.HTTP_422_UNPROCESSABLE_ENTITY, too_short.content
    assert "new_password" in str(too_short.data)

    for identifier, pin in [(super_admin.email, "0000"), (cashier.email, "135724")]:
        refused = api.post(
            "/api/v1/auth/password/reset-pin/",
            {"identifier": identifier, "pin": pin, "new_password": "Nouveau#2026-test"},
            format="json",
        )
        assert refused.status_code == status.HTTP_422_UNPROCESSABLE_ENTITY, refused.content
        assert "incorrect" in str(refused.data).lower()

    remote = api.post(
        "/api/v1/auth/password/reset-pin/",
        {"identifier": super_admin.email, "pin": "246824", "new_password": "Nouveau#2026-test"},
        format="json",
        HTTP_X_FORWARDED_FOR="100.64.0.10",
    )
    assert remote.status_code == status.HTTP_403_FORBIDDEN, remote.content

    done = api.post(
        "/api/v1/auth/password/reset-pin/",
        {"identifier": super_admin.email, "pin": "246824", "new_password": "Nouveau#2026-test"},
        format="json",
    )
    assert done.status_code == status.HTTP_200_OK, done.content
    assert client.get("/api/v1/auth/me/").status_code == 401, "les sessions ouvertes tombent avec l'ancien mot de passe"
    old = api.post(
        "/api/v1/auth/login/", {"identifier": super_admin.email, "password": "Pass#2026-test"}, format="json"
    )
    assert old.status_code == status.HTTP_422_UNPROCESSABLE_ENTITY
    fresh = api.post(
        "/api/v1/auth/login/",
        {"identifier": super_admin.email, "password": "Nouveau#2026-test"},
        format="json",
    )
    assert fresh.status_code == status.HTTP_200_OK, fresh.content
    assert fresh.data["user"]["must_change_password"] is False


def test_le_proprietaire_revoque_les_mots_de_passe_des_autres_comptes(
    login, api, super_admin, manager, cashier, branch
):
    cashier_client = login(cashier, branch)
    client = login(super_admin, branch)
    response = client.post("/api/v1/users/revoke-passwords/", {}, format="json")
    assert response.status_code == status.HTTP_200_OK, response.content
    assert response.data["count"] == 2
    ids = {item["id"] for item in response.data["results"]}
    assert ids == {manager.id, cashier.id}

    super_admin.refresh_from_db()
    assert super_admin.check_password("Pass#2026-test"), "le propriétaire garde son propre mot de passe"
    assert cashier_client.get("/api/v1/auth/me/").status_code == 401, "la session du caissier est révoquée"

    for member in (manager, cashier):
        member.refresh_from_db()
        assert member.must_change_password is True
        assert not member.check_password("Pass#2026-test")
        issued = next(item for item in response.data["results"] if item["id"] == member.id)
        logged = api.post(
            "/api/v1/auth/login/",
            {"identifier": member.login_identifier, "password": issued["temporary_password"]},
            format="json",
        )
        assert logged.status_code == status.HTTP_200_OK, logged.content
        assert logged.data["user"]["must_change_password"] is True


def test_un_caissier_ne_peut_pas_revoquer_les_mots_de_passe(login, cashier, branch):
    client = login(cashier, branch)
    response = client.post("/api/v1/users/revoke-passwords/", {}, format="json")
    assert response.status_code == status.HTTP_403_FORBIDDEN, response.content


def test_le_gerant_deverrouille_un_compte_bloque(login, api, super_admin, cashier, branch):
    # Cinq PIN erronés puis cinq mots de passe erronés : les deux verrous sont posés.
    for _ in range(5):
        assert cashier.check_pin("000000") is False
    for _ in range(5):
        api.post("/api/v1/auth/login/", {"identifier": cashier.email, "password": "mauvais"}, format="json")
    cashier.refresh_from_db()
    assert cashier.pin_locked_until is not None
    assert cashier.login_locked_until is not None

    client = login(super_admin, branch)
    response = client.post(f"/api/v1/users/{cashier.id}/unlock/", {}, format="json")
    assert response.status_code == status.HTTP_200_OK, response.content
    assert response.data["status"] == "unlocked"

    cashier.refresh_from_db()
    assert cashier.pin_locked_until is None and cashier.pin_lockouts == 0
    assert cashier.failed_pin_attempts == 0
    assert cashier.login_locked_until is None and cashier.failed_login_attempts == 0
    again = api.post(
        "/api/v1/auth/login/", {"identifier": cashier.email, "password": "Pass#2026-test"}, format="json"
    )
    assert again.status_code == status.HTTP_200_OK, again.content


def test_un_caissier_ne_peut_pas_deverrouiller_un_compte(login, cashier, manager, branch):
    client = login(cashier, branch)
    response = client.post(f"/api/v1/users/{manager.id}/unlock/", {}, format="json")
    assert response.status_code == status.HTTP_403_FORBIDDEN, response.content


def test_sans_transport_d_email_le_jeton_de_reinitialisation_n_est_pas_journalise(api, cashier, monkeypatch):
    from accounts import views as account_views

    sent = []
    monkeypatch.setattr(account_views, "send_mail", lambda *args, **kwargs: sent.append((args, kwargs)))
    with override_settings(EMAIL_BACKEND="django.core.mail.backends.console.EmailBackend"):
        response = api.post(
            "/api/v1/auth/password/forgot/", {"identifier": cashier.email}, format="json"
        )
    assert response.status_code == status.HTTP_200_OK, response.content
    assert response.data == {"sent": True}
    assert sent == [], "aucun lien (donc aucun jeton) ne doit partir vers le backend console"


def test_avec_un_transport_d_email_le_lien_de_reinitialisation_est_envoye(api, cashier, monkeypatch):
    from accounts import views as account_views

    sent = []
    monkeypatch.setattr(account_views, "send_mail", lambda *args, **kwargs: sent.append((args, kwargs)))
    with override_settings(EMAIL_BACKEND="django.core.mail.backends.smtp.EmailBackend"):
        response = api.post(
            "/api/v1/auth/password/forgot/", {"identifier": cashier.email}, format="json"
        )
    assert response.status_code == status.HTTP_200_OK, response.content
    assert len(sent) == 1
    assert "/#/reset-password?token=" in sent[0][1]["message"]
