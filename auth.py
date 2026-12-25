from __future__ import annotations

import hashlib
import secrets
from datetime import datetime, timedelta, timezone
from typing import Any

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerifyMismatchError
from fastapi import Request

import config
import db
import security

_hasher = PasswordHasher(
    time_cost=2,
    memory_cost=65536,
    parallelism=2,
)

ROLE_ALIASES: dict[str, str] = {
    "Department Admin": "Department Officer",
    "Verifier": "Field Verifier",
}


def canonical_role(role: str | None) -> str:
    if not role:
        return ""
    return ROLE_ALIASES.get(role, role)


def hash_password(plain_password: str) -> str:
    if len(plain_password) < 8:
        raise ValueError("Password must be at least 8 characters long.")
    return _hasher.hash(plain_password)


def verify_password(plain_password: str, password_hash: str) -> bool:
    try:
        return _hasher.verify(password_hash, plain_password)
    except (VerifyMismatchError, InvalidHashError, ValueError):
        return False


def hash_session_token(raw_token: str, secret: str) -> str:
    return hashlib.sha256(f"{secret}:{raw_token}".encode("utf-8")).hexdigest()


def is_account_locked(user: dict[str, Any], now: datetime | None = None) -> bool:
    locked_until = user.get("locked_until")
    if not locked_until:
        return False
    try:
        until = datetime.fromisoformat(str(locked_until).replace("Z", "+00:00"))
    except ValueError:
        return False
    if until.tzinfo is None:
        until = until.replace(tzinfo=timezone.utc)
    current = now or datetime.now(timezone.utc)
    return current < until


def register_citizen(
    *,
    username: str,
    password: str,
    full_name: str = "",
    email: str = "",
    db_path: str | None = None,
) -> dict[str, Any]:
    """Create a Citizen account only. Administrative roles can never be self-assigned."""
    clean_username = username.strip()
    if len(clean_username) < 3:
        raise ValueError("Username must be at least 3 characters.")
    if db.get_user_by_username(clean_username, db_path=db_path) is not None:
        raise ValueError("Username already exists.")
    pw_hash = hash_password(password)
    return db.create_user(
        username=clean_username,
        full_name=full_name,
        email=email,
        password_hash=pw_hash,
        role="Citizen",
        department_id=None,
        db_path=db_path,
    )


def authenticate_user(
    username: str,
    password: str,
    client_ip: str = "",
    expected_role: str | None = None,
    db_path: str | None = None,
) -> tuple[dict[str, Any] | None, str | None]:
    """Verify credentials with Argon2id and enforce account lockout and role match."""
    user = db.get_user_by_username(username, db_path=db_path)
    if user is None:
        _dummy = "$argon2id$v=19$m=65536,t=2,p=2$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
        verify_password(password, _dummy)
        return None, "invalid_credentials"

    if not user.get("is_active"):
        return None, "account_disabled"

    if is_account_locked(user):
        return None, "account_locked"

    if not verify_password(password, str(user["password_hash"])):
        settings = config.get_settings()
        db.record_login_failure(
            int(user["id"]),
            max_attempts=settings.rate_limit_login_max,
            lockout_minutes=max(1, settings.rate_limit_login_window_sec // 60),
            db_path=db_path,
        )
        return None, "invalid_credentials"

    if expected_role:
        actual = canonical_role(str(user.get("role")))
        wanted = canonical_role(expected_role)
        if actual != wanted:
            return None, "role_mismatch"

    db.reset_login_failures(int(user["id"]), db_path=db_path)
    safe_user = db.get_user_by_id(int(user["id"]), db_path=db_path)
    if safe_user:
        safe_user["role"] = canonical_role(str(safe_user["role"]))
    return safe_user, None


def change_user_password(
    *,
    user_id: int,
    current_password: str,
    new_password: str,
    db_path: str | None = None,
) -> None:
    user = db.get_user_by_id(user_id, db_path=db_path)
    if user is None:
        raise ValueError("User not found.")
    full_user = db.get_user_by_username(str(user["username"]), db_path=db_path)
    if full_user is None or not verify_password(current_password, str(full_user["password_hash"])):
        raise ValueError("Current password is incorrect.")
    new_hash = hash_password(new_password)
    db.update_user_password(user_id, new_hash, db_path=db_path)


def create_user_session(
    user_id: int,
    client_ip: str = "",
    db_path: str | None = None,
) -> tuple[str, str]:
    settings = config.get_settings()
    raw_token = secrets.token_urlsafe(32)
    token_hash = hash_session_token(raw_token, settings.session_secret)
    expires_at = (
        datetime.now(timezone.utc) + timedelta(minutes=settings.session_ttl_minutes)
    ).isoformat()
    ip_hash = security.hash_identifier(client_ip or "unknown", settings.session_secret)
    db.create_session(
        token_hash=token_hash,
        user_id=user_id,
        expires_at=expires_at,
        ip_hash=ip_hash,
        db_path=db_path,
    )
    return raw_token, expires_at


def get_current_user(request: Request) -> dict[str, Any] | None:
    settings = config.get_settings()
    raw_token = request.cookies.get(settings.cookie_name)
    if not raw_token:
        return None
    token_hash = hash_session_token(raw_token, settings.session_secret)
    user = db.get_session_user(token_hash)
    if user:
        user["role"] = canonical_role(str(user["role"]))
    return user


def logout_session(request: Request) -> None:
    settings = config.get_settings()
    raw_token = request.cookies.get(settings.cookie_name)
    if raw_token:
        token_hash = hash_session_token(raw_token, settings.session_secret)
        db.delete_session(token_hash)


def has_role(user: dict[str, Any] | None, allowed_roles: tuple[str, ...]) -> bool:
    if not user or not user.get("is_active"):
        return False
    user_role = canonical_role(str(user.get("role")))
    allowed_canonical = {canonical_role(r) for r in allowed_roles}
    return user_role in allowed_canonical


def bootstrap_admin_from_env(db_path: str | None = None) -> None:
    """Create the initial Super Admin only when explicitly configured via env vars."""
    settings = config.get_settings()
    username = settings.bootstrap_admin_username
    password = settings.bootstrap_admin_password
    if not username or not password:
        return
    existing = db.get_user_by_username(username, db_path=db_path)
    if existing is not None:
        return
    pw_hash = hash_password(password)
    db.create_user(
        username=username,
        password_hash=pw_hash,
        role="Super Admin",
        department_id=None,
        db_path=db_path,
    )
