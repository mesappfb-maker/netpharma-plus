"""Bout au bout local : login JWT -> endpoints protégés. Usage: python manage.py smoke_api."""

import json

from django.core.management.base import BaseCommand
from django.test import Client


class Command(BaseCommand):
    help = "Vérifie le cycle API complet (login, branches, produits, stocks, ventes, clients, caisse)."

    def handle(self, *args, **options):
        c = Client()
        failures = []
        branch = {"HTTP_X_BRANCH_ID": "1"}

        def check(label, status, expected=(200, 201), payload=None):
            ok = status in expected
            print(f"{'OK  ' if ok else 'FAIL'} {label} -> {status}")
            if not ok:
                failures.append(label)
            return payload

        def first_id(response):
            try:
                data = json.loads(response.content)
            except (ValueError, TypeError):
                return None
            results = data.get("results") if isinstance(data, dict) else data
            if isinstance(results, list) and results:
                return results[0].get("id")
            return None

        login = c.post(
            "/api/v1/auth/login/",
            json.dumps({"identifier": "admin@soleil.ci", "password": "Soleil#2026"}),
            content_type="application/json",
        )
        body = json.loads(login.content)
        check("POST /api/v1/auth/login/", login.status_code, payload=body)
        if login.status_code != 200:
            print(json.dumps(body, indent=2, ensure_ascii=False)[:800])
            raise SystemExit(1)

        access = body.get("access") or body.get("tokens", {}).get("access")
        refresh = body.get("refresh") or body.get("tokens", {}).get("refresh")
        auth = {"HTTP_AUTHORIZATION": f"Bearer {access}", **branch}

        for label, url in [
            ("GET /api/v1/auth/me/", "/api/v1/auth/me/"),
            ("GET /api/v1/auth/branches/", "/api/v1/auth/branches/"),
            ("GET /api/v1/products/?branch=1", "/api/v1/products/?branch=1"),
            ("GET /api/v1/variants/", "/api/v1/variants/"),
            ("GET /api/v1/stocks/?branch=1", "/api/v1/stocks/?branch=1"),
            ("GET /api/v1/stock-movements/", "/api/v1/stock-movements/"),
            ("GET /api/v1/auth/permissions/", "/api/v1/auth/permissions/"),
            ("GET /api/v1/companies/", "/api/v1/companies/"),
            ("GET /api/v1/branches/", "/api/v1/branches/"),
            ("GET /api/v1/audit-logs/", "/api/v1/audit-logs/"),
            ("GET /api/v1/customers/", "/api/v1/customers/"),
            ("GET /api/v1/sales/", "/api/v1/sales/"),
            ("GET /api/v1/pending-baskets/", "/api/v1/pending-baskets/"),
            ("GET /api/v1/cash-sessions/", "/api/v1/cash-sessions/"),
            ("GET /api/v1/transfers/", "/api/v1/transfers/"),
            ("GET /api/v1/purchase-orders/", "/api/v1/purchase-orders/"),
            ("GET /api/v1/suppliers/", "/api/v1/suppliers/"),
            ("GET /api/v1/dashboard/summary/", "/api/v1/dashboard/summary/"),
        ]:
            r = c.get(url, **auth)
            check(label, r.status_code)

        customer_id = first_id(c.get("/api/v1/customers/", **auth))
        if customer_id:
            check(f"GET /api/v1/customers/{customer_id}/summary/", c.get(f"/api/v1/customers/{customer_id}/summary/", **auth).status_code)
        else:
            check("GET customer summary (aucun client)", 0, expected=())

        sale_id = first_id(c.get("/api/v1/sales/", **auth))
        if sale_id:
            check(f"GET /api/v1/sales/{sale_id}/ticket/", c.get(f"/api/v1/sales/{sale_id}/ticket/", **auth).status_code)
        else:
            check("GET sale ticket (aucune vente)", 0, expected=())

        scan = c.get("/api/v1/variants/scan/?barcode=6181006000004", **auth)
        check("GET scan code-barres TEX-0412-M", scan.status_code)

        anon = c.get("/api/v1/products/")
        check("GET produits sans jeton (attendu 401)", anon.status_code, expected=(401,))

        bad = c.post(
            "/api/v1/auth/login/",
            json.dumps({"identifier": "admin@soleil.ci", "password": "mauvais"}),
            content_type="application/json",
        )
        check("POST login mot de passe erroné (attendu 4xx)", bad.status_code, expected=(400, 401, 403, 422, 423, 429))

        if refresh:
            r = c.post(
                "/api/v1/auth/refresh/",
                json.dumps({"refresh": refresh}),
                content_type="application/json",
            )
            check("POST /api/v1/auth/refresh/", r.status_code)

        pin_user = None
        me = c.get("/api/v1/auth/me/", **auth)
        if me.status_code == 200:
            pin_user = json.loads(me.content).get("id")
        pin = c.post(
            "/api/v1/auth/login-pin/",
            json.dumps({"user": pin_user or 1, "pin": "246824", "branch": 1}),
            content_type="application/json",
        )
        check("POST /api/v1/auth/login-pin/ (PIN 246824)", pin.status_code)

        print("\n" + ("Tout est passé." if not failures else f"Échecs : {failures}"))
        if failures:
            raise SystemExit(1)
