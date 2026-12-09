"""Pure desired-state projection from the existing personal-instance directory.

No database access, credentials, provisioning, registry writes or route grants.
An identity projection is not an authorization or evidence of live deployment.
"""
import re
from uuid import UUID

SERVICES_KEY = "personal_twin_services"
SERVICES_SCHEMA = "cogentia.personal-twin-services/v1"


def workspace_identity(instance, domain="browser.fractavolta.com"):
    instance_id = instance.get("id")
    slug = instance.get("canonical_slug")
    if not isinstance(instance_id, str) or str(UUID(instance_id)) != instance_id:
        raise ValueError("invalid instance UUID")
    # Keep one readable key across DNS and Unix. Linux usernames have a
    # 32-character limit; reject longer keys until a real case needs a mapping.
    if not isinstance(slug, str) or not re.fullmatch(r"[a-z][a-z0-9-]{1,23}[a-z0-9]", slug):
        raise ValueError("invalid hosted workspace slug")
    if not isinstance(domain, str) or not re.fullmatch(r"[a-z0-9]+(?:[.-][a-z0-9]+)+", domain):
        raise ValueError("invalid browser domain")
    return {
        "instance_id": instance_id,
        "canonical_slug": slug,
        "unix_user": "hosted-" + slug,
        "login": slug,
        "url": "https://" + slug + "." + domain + "/",
        "service": "hosted-browser@hosted-" + slug + ".service",
    }


def plan_workspace(instance, config, domain="browser.fractavolta.com"):
    desired = workspace_identity(instance, domain)
    if instance.get("status") == "archived":
        raise ValueError("archived instance")
    if (config.get("instance_id") != desired["instance_id"]
            or config.get("key") != SERVICES_KEY
            or config.get("is_public") is not False
            or config.get("is_secret") is not False):
        raise ValueError("invalid private instance config scope")
    document = config.get("value_json")
    if not isinstance(document, dict) or document.get("schema") != SERVICES_SCHEMA:
        raise ValueError("invalid personal twin services")
    services = document.get("services")
    if not isinstance(services, list) or not all(isinstance(s, dict) for s in services):
        raise ValueError("invalid services list")
    bindings = [s for s in services if s.get("kind") == "hosted_browser"]
    if len(bindings) != 1:
        raise ValueError("exactly one hosted browser binding required")
    binding = bindings[0]
    # Preserve the distinction between the recorded binding and desired names.
    # Do not infer identity or access from a Gmail service or an email address.
    observed = {k: binding[k] for k in (
        "host", "url", "login", "unix_user", "service", "kasm_port",
        "cdp_port", "status", "access"
    ) if k in binding}
    return {"desired": desired, "recorded_binding": observed,
            "changes": {k: v for k, v in desired.items()
                        if k in observed and observed[k] != v},
            "applied": False}


def plan_workspaces(pairs, domain="browser.fractavolta.com"):
    plans = [plan_workspace(instance, config, domain) for instance, config in pairs]
    for key in ("instance_id", "canonical_slug"):
        values = [p["desired"][key] for p in plans]
        if len(set(values)) != len(values):
            raise ValueError("duplicate " + key)
    return plans
