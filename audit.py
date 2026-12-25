from __future__ import annotations

from typing import Any

import db
import security

# Never persist secrets in audit logs.
_REDACTED_KEYS = ("password", "token", "secret", "api_key", "authorization", "cookie")


def sanitize_detail(detail: str) -> str:
    lowered = detail.lower()
    for word in _REDACTED_KEYS:
        if word in lowered:
            return "[redacted sensitive detail]"
    return detail[:500]


def record_audit(
    *,
    action: str,
    actor: dict[str, Any] | None = None,
    complaint_id: int | None = None,
    old_status: str | None = None,
    new_status: str | None = None,
    detail: str = "",
    ip_address: str = "",
    db_path: str | None = None,
) -> int:
    actor_id = int(actor["id"]) if actor and actor.get("id") is not None else None
    actor_username = str(actor.get("username", "anonymous")) if actor else "anonymous"
    actor_role = str(actor.get("role", "Citizen")) if actor else "Citizen"

    return db.insert_audit_log(
        actor_id=actor_id,
        actor_username=actor_username,
        actor_role=actor_role,
        action=action,
        complaint_id=complaint_id,
        old_status=old_status,
        new_status=new_status,
        detail=sanitize_detail(detail),
        ip_address=security.mask_ip_address(ip_address),
        db_path=db_path,
    )
