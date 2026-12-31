"""Attaches a correlation id to each request so audit rows can be grouped."""

from audit.services import new_request_id


class AuditContextMiddleware:
    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        request.audit_id = new_request_id()
        response = self.get_response(request)
        response["X-Request-Id"] = str(request.audit_id)
        return response
