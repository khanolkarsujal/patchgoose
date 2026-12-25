from __future__ import annotations

import hashlib
import os
import secrets
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from fastapi import FastAPI, File, Form, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

import audit
import auth
import backup
import config
import db
import rules
import security

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
_RAILWAY_VOL = os.environ.get("RAILWAY_VOLUME_MOUNT_PATH", "").strip()
UPLOADS_DIR = Path(
    os.environ.get("UPLOAD_DIR", "").strip()
    or (Path(_RAILWAY_VOL) / "uploads" if _RAILWAY_VOL else BASE_DIR / "uploads")
)
BACKUPS_DIR = Path(_RAILWAY_VOL) / "backups" if _RAILWAY_VOL else BASE_DIR / "backups"

STATIC_DIR.mkdir(exist_ok=True)
UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
BACKUPS_DIR.mkdir(parents=True, exist_ok=True)


def ok_response(data: Any, status_code: int = 200) -> JSONResponse:
    return JSONResponse(status_code=status_code, content={"ok": True, "data": data})


def error_response(
    message: str,
    status_code: int = 400,
    error_code: str = "bad_request",
    headers: dict[str, str] | None = None,
) -> JSONResponse:
    return JSONResponse(
        status_code=status_code,
        content={"ok": False, "error": message, "error_code": error_code},
        headers=headers,
    )


def _client_ip(request: Request) -> str:
    return request.client.host if request.client and request.client.host else "unknown"


def _rate_limit_check(
    request: Request,
    scope: str,
    limit: int,
    window_sec: int,
    extra_key: str = "",
) -> JSONResponse | None:
    ip = _client_ip(request)
    key = f"{ip}:{extra_key}" if extra_key else ip
    allowed, retry_after = security.rate_limiter.check(scope, key, limit, window_sec)
    if not allowed:
        return error_response(
            "Too many requests. Please wait before trying again.",
            status_code=429,
            error_code="rate_limited",
            headers={"Retry-After": str(retry_after)},
        )
    return None


def _require_role(
    request: Request, allowed_roles: tuple[str, ...]
) -> tuple[dict[str, Any] | None, JSONResponse | None]:
    user = auth.get_current_user(request)
    if user is None:
        return None, error_response(
            "Authentication required.",
            status_code=401,
            error_code="auth_required",
        )
    if not auth.has_role(user, allowed_roles):
        return None, error_response(
            "You do not have permission to perform this action.",
            status_code=403,
            error_code="forbidden",
        )
    return user, None


_XSS_TOKENS = ("<script", "</script", "javascript:", "onerror=", "onload=")


def _check_safe_text(value: str, field_name: str) -> str:
    lowered = value.lower()
    for token in _XSS_TOKENS:
        if token in lowered:
            raise ValueError(f"Security alert: disallowed script content detected in {field_name}.")
    return value


async def _process_and_save_photo(
    photo: UploadFile, capture_source: str | None = None
) -> tuple[str, str]:
    settings = config.get_settings()
    content = await photo.read()
    processed = security.sanitize_and_validate_image(
        raw_bytes=content,
        declared_content_type=photo.content_type,
        max_bytes=settings.max_photo_bytes,
        max_dimension_px=settings.max_photo_dimension_px,
        require_camera=settings.require_camera_only,
        capture_source=capture_source,
    )
    rel_path = security.save_safe_image(UPLOADS_DIR, processed)
    return rel_path, processed.dhash


async def _process_and_save_video(
    video: UploadFile, capture_source: str | None = None
) -> str:
    settings = config.get_settings()
    content = await video.read()
    processed = security.sanitize_and_validate_video(
        raw_bytes=content,
        declared_content_type=video.content_type,
        max_bytes=settings.max_video_bytes,
        require_camera=settings.require_camera_only,
        capture_source=capture_source,
    )
    return security.save_safe_video(UPLOADS_DIR, processed)


def _set_session_cookie(response: JSONResponse, raw_token: str) -> None:
    settings = config.get_settings()
    response.set_cookie(
        key=settings.cookie_name,
        value=raw_token,
        httponly=True,
        secure=settings.cookie_secure,
        samesite=settings.cookie_samesite,
        max_age=settings.session_ttl_minutes * 60,
        path="/",
    )


@asynccontextmanager
async def lifespan(_app: FastAPI):
    db.init_db()
    db.seed_sample_data()
    auth.bootstrap_admin_from_env()
    yield


app = FastAPI(title="Patchgoose", lifespan=lifespan)

app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")
app.mount("/uploads", StaticFiles(directory=str(UPLOADS_DIR)), name="uploads")


@app.middleware("http")
async def security_headers_and_general_rate_limit(request: Request, call_next):
    path = request.url.path
    if path.startswith("/api/") and not path.startswith("/api/config/"):
        settings = config.get_settings()
        limited = _rate_limit_check(
            request,
            scope="general",
            limit=settings.rate_limit_general_max,
            window_sec=settings.rate_limit_general_window_sec,
        )
        if limited is not None:
            return limited

    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    if (
        path in ("/", "/admin", "/map")
        or path.startswith("/api/auth/")
        or path.startswith("/api/admin/")
        or (path.startswith("/static/") and not path.startswith("/static/images/"))
    ):
        response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate"
    return response


# --- Request Models ---


class RegisterBody(BaseModel):
    username: str = Field(..., min_length=3, max_length=64)
    password: str = Field(..., min_length=8, max_length=256)
    full_name: str = Field(default="", max_length=100)
    email: str = Field(default="", max_length=120)


class LoginBody(BaseModel):
    username: str = Field(..., min_length=1, max_length=64)
    password: str = Field(..., min_length=1, max_length=256)
    expected_role: str | None = None


class ResetPasswordBody(BaseModel):
    current_password: str = Field(..., min_length=1, max_length=256)
    new_password: str = Field(..., min_length=8, max_length=256)


class AdminResetPasswordBody(BaseModel):
    new_password: str = Field(..., min_length=8, max_length=256)


class SupportBody(BaseModel):
    browser_id: str = Field(..., min_length=1, max_length=128)


class CommentBody(BaseModel):
    author_name: str = Field(default="", max_length=60)
    body: str = Field(..., min_length=1, max_length=600)


class CreateUserBody(BaseModel):
    username: str = Field(..., min_length=3, max_length=64)
    password: str = Field(..., min_length=8, max_length=256)
    role: str
    full_name: str = Field(default="", max_length=100)
    email: str = Field(default="", max_length=120)
    department_id: int | None = None


class UpdateUserBody(BaseModel):
    role: str | None = None
    department_id: int | None = None
    is_active: bool | None = None


class CreateDepartmentBody(BaseModel):
    name: str = Field(..., min_length=2, max_length=80)
    description: str = Field(default="", max_length=240)


class DemoLoginBody(BaseModel):
    role: str = Field(default="admin", max_length=64)


class RejectBody(BaseModel):
    reason: str = Field(default="False Report", max_length=500)


class CityNoticeBody(BaseModel):
    title: str = Field(default="City Notice", max_length=140)
    message: str = Field(default="", max_length=1000)
    is_active: bool = Field(default=True)


# --- Page Routes ---


@app.get("/")
def serve_home() -> FileResponse:
    return FileResponse(str(STATIC_DIR / "index.html"))


@app.get("/admin")
def serve_admin() -> FileResponse:
    return FileResponse(str(STATIC_DIR / "admin.html"))


@app.get("/map")
def serve_live_map() -> FileResponse:
    return FileResponse(str(STATIC_DIR / "map.html"))


# --- Public Configuration ---


@app.get("/api/config/public")
def api_public_config() -> JSONResponse:
    settings = config.get_settings()
    return ok_response(
        {
            "google_maps_api_key": settings.google_maps_api_key,
            "default_lat": settings.default_lat,
            "default_lng": settings.default_lng,
            "duplicate_radius_m": rules.DUPLICATE_RADIUS_M,
            "verify_radius_m": rules.VERIFY_RADIUS_M,
            "report_radius_m": rules.REPORT_RADIUS_M,
            "max_photo_bytes": settings.max_photo_bytes,
            "max_video_bytes": settings.max_video_bytes,
            "require_camera_only": settings.require_camera_only,
            "categories": list(rules.ALLOWED_CATEGORIES),
            "statuses": list(rules.ALLOWED_STATUSES),
        }
    )


@app.get("/api/departments")
def api_list_departments() -> JSONResponse:
    return ok_response(db.list_departments(active_only=True))


# --- Authentication Endpoints ---


@app.post("/api/auth/register")
def api_register_citizen(request: Request, body: RegisterBody) -> JSONResponse:
    settings = config.get_settings()
    ip = _client_ip(request)
    limited = _rate_limit_check(
        request,
        scope="register",
        limit=settings.rate_limit_login_max,
        window_sec=settings.rate_limit_login_window_sec,
    )
    if limited is not None:
        return limited

    try:
        user = auth.register_citizen(
            username=body.username,
            password=body.password,
            full_name=body.full_name,
            email=body.email,
        )
    except ValueError as exc:
        msg = str(exc)
        code = "username_exists" if "already exists" in msg else "validation_error"
        status = 409 if code == "username_exists" else 400
        return error_response(msg, status_code=status, error_code=code)

    raw_token, _expires = auth.create_user_session(int(user["id"]), client_ip=ip)
    audit.record_audit(
        action="citizen_registered",
        actor=user,
        detail=f"Registered citizen '{user['username']}'",
        ip_address=ip,
    )
    response = ok_response({"user": user}, status_code=201)
    _set_session_cookie(response, raw_token)
    return response


@app.post("/api/auth/login")
def api_login(request: Request, body: LoginBody) -> JSONResponse:
    settings = config.get_settings()
    ip = _client_ip(request)
    limited = _rate_limit_check(
        request,
        scope="login",
        limit=settings.rate_limit_login_max,
        window_sec=settings.rate_limit_login_window_sec,
        extra_key=body.username.strip().lower(),
    )
    if limited is not None:
        audit.record_audit(
            action="login_rate_limited",
            detail=f"Rate-limited login attempt for username '{body.username.strip()}'",
            ip_address=ip,
        )
        return limited

    user, err = auth.authenticate_user(
        body.username,
        body.password,
        client_ip=ip,
        expected_role=body.expected_role,
    )
    if user is None:
        audit.record_audit(
            action="login_failed",
            detail=f"Failed login for username '{body.username.strip()}' ({err})",
            ip_address=ip,
        )
        if err == "account_locked":
            return error_response(
                "Account temporarily locked due to repeated failed attempts.",
                status_code=429,
                error_code="account_locked",
            )
        if err == "account_disabled":
            return error_response(
                "Account is disabled.",
                status_code=403,
                error_code="account_disabled",
            )
        if err == "role_mismatch":
            return error_response(
                "Your account does not belong to the selected role.",
                status_code=403,
                error_code="role_mismatch",
            )
        return error_response(
            "Invalid username or password.",
            status_code=401,
            error_code="invalid_credentials",
        )

    raw_token, _expires_at = auth.create_user_session(int(user["id"]), client_ip=ip)
    audit.record_audit(
        action="login_success",
        actor=user,
        detail="Authenticated session started",
        ip_address=ip,
    )

    response = ok_response({"user": user})
    _set_session_cookie(response, raw_token)
    return response


@app.post("/api/auth/demo-login")
def api_demo_login(request: Request, body: DemoLoginBody | None = None) -> JSONResponse:
    ip = _client_ip(request)
    requested = (body.role if body else "admin").strip().lower()
    if requested in ("admin", "municipal corporation admin", "super admin"):
        demo_username = "demo_admin"
        target_role = "Municipal Corporation Admin"
        full_name = "Municipal Admin (Demo)"
        dept_id: int | None = None
    elif requested in ("officer", "department officer", "road crew officer"):
        demo_username = "demo_officer"
        target_role = "Department Officer"
        full_name = "Road Crew Officer (Demo)"
        depts = db.list_departments(active_only=True)
        dept_id = int(depts[0]["id"]) if depts else None
    else:
        return error_response(
            "Invalid demo role. Use 'admin' or 'officer'.",
            status_code=400,
            error_code="validation_error",
        )

    existing = db.get_user_by_username(demo_username)
    if existing is None:
        safe_user = db.create_user(
            username=demo_username,
            full_name=full_name,
            email=f"{demo_username}@patchgoose.local",
            password_hash=auth.hash_password(secrets.token_urlsafe(24)),
            role=target_role,
            department_id=dept_id,
        )
    else:
        if not existing.get("is_active"):
            db.update_user_role_or_status(int(existing["id"]), is_active=True)
        safe_user = db.get_user_by_id(int(existing["id"]))

    assert safe_user is not None
    safe_user["role"] = auth.canonical_role(str(safe_user["role"]))
    raw_token, _expires_at = auth.create_user_session(int(safe_user["id"]), client_ip=ip)
    audit.record_audit(
        action="demo_login_success",
        actor=safe_user,
        detail=f"1-click demo login as {safe_user['role']}",
        ip_address=ip,
    )
    response = ok_response({"user": safe_user})
    _set_session_cookie(response, raw_token)
    return response


@app.post("/api/auth/logout")
def api_logout(request: Request) -> JSONResponse:
    settings = config.get_settings()
    user = auth.get_current_user(request)
    auth.logout_session(request)
    if user is not None:
        audit.record_audit(
            action="logout",
            actor=user,
            detail="Session ended",
            ip_address=_client_ip(request),
        )
    response = ok_response({"logged_out": True})
    response.delete_cookie(key=settings.cookie_name, path="/")
    return response


@app.get("/api/auth/me")
def api_auth_me(request: Request) -> JSONResponse:
    user = auth.get_current_user(request)
    return ok_response({"user": user})


@app.post("/api/auth/reset-password")
def api_reset_own_password(request: Request, body: ResetPasswordBody) -> JSONResponse:
    user = auth.get_current_user(request)
    if user is None:
        return error_response(
            "Authentication required.",
            status_code=401,
            error_code="auth_required",
        )
    try:
        auth.change_user_password(
            user_id=int(user["id"]),
            current_password=body.current_password,
            new_password=body.new_password,
        )
    except ValueError as exc:
        return error_response(str(exc), status_code=400, error_code="validation_error")

    audit.record_audit(
        action="password_changed",
        actor=user,
        detail="User updated their password",
        ip_address=_client_ip(request),
    )
    return ok_response({"password_updated": True})


# --- Notifications ---


@app.get("/api/notifications")
def api_list_notifications(request: Request) -> JSONResponse:
    user = auth.get_current_user(request)
    if user is None:
        return error_response("Authentication required.", status_code=401, error_code="auth_required")
    return ok_response(db.list_user_notifications(int(user["id"])))


@app.post("/api/notifications/read")
def api_mark_notifications_read(request: Request) -> JSONResponse:
    user = auth.get_current_user(request)
    if user is None:
        return error_response("Authentication required.", status_code=401, error_code="auth_required")
    db.mark_notifications_read(int(user["id"]))
    return ok_response({"marked_read": True})


# --- Citizen / Public Complaint Endpoints ---


@app.get("/api/complaints")
def api_list_complaints(
    request: Request,
    status: str | None = None,
    category: str | None = None,
    severity: int | None = None,
    sort: str = "newest",
    seed: int | None = None,
    mine: bool = False,
) -> JSONResponse:
    if status and status not in rules.ALLOWED_STATUSES:
        return error_response("Invalid status filter.", status_code=400, error_code="invalid_status")
    if category:
        try:
            category = rules.validate_category(category)
        except ValueError as exc:
            return error_response(str(exc), status_code=400, error_code="invalid_category")
    if severity is not None:
        try:
            severity = rules.validate_severity(severity)
        except ValueError as exc:
            return error_response(str(exc), status_code=400, error_code="validation_error")
    if sort not in ("newest", "oldest", "severity", "honk", "feed"):
        return error_response("Invalid sort parameter.", status_code=400, error_code="invalid_sort")

    owner_id: int | None = None
    if mine:
        user = auth.get_current_user(request)
        if user is None:
            return error_response("Authentication required.", status_code=401, error_code="auth_required")
        owner_id = int(user["id"])

    items = db.list_complaints(
        status=status,
        category=category,
        severity=severity,
        sort_by="newest" if sort == "feed" else sort,
        sort_by_honk=(sort == "honk"),
        created_by_user_id=owner_id,
        include_private=False,
    )
    if sort == "feed":
        items = rules.rank_feed_complaints(items, seed=seed)
    return ok_response(items)


@app.get("/api/map/complaints")
def api_map_complaints(
    request: Request,
    status: str | None = None,
    category: str | None = None,
    severity: int | None = None,
    q: str | None = None,
) -> JSONResponse:
    """Role-adapted map feed: never leaks citizen PII or internal admin flags publicly."""
    if status and status not in rules.ALLOWED_STATUSES:
        return error_response("Invalid status filter.", status_code=400, error_code="invalid_status")
    if category:
        try:
            category = rules.validate_category(category)
        except ValueError as exc:
            return error_response(str(exc), status_code=400, error_code="invalid_category")
    if severity is not None:
        try:
            severity = rules.validate_severity(severity)
        except ValueError as exc:
            return error_response(str(exc), status_code=400, error_code="validation_error")

    user = auth.get_current_user(request)
    role = auth.canonical_role(user.get("role")) if user else "Citizen"

    eff_status = status
    dept_id: int | None = None
    include_priv = False

    if role == "Department Officer" and user and user.get("department_id") is not None:
        dept_id = int(user["department_id"])
    elif role == "Field Verifier":
        eff_status = "Awaiting verification"
    elif role in ("Municipal Corporation Admin", "Super Admin"):
        include_priv = True

    items = db.list_complaints(
        status=eff_status,
        category=category,
        severity=severity,
        department_id=dept_id,
        sort_by="newest",
        include_private=include_priv,
    )

    if q and q.strip():
        needle = q.strip().lower()
        items = [
            c
            for c in items
            if needle in str(c.get("title", "")).lower()
            or needle in str(c.get("description", "")).lower()
            or needle in str(c.get("address_text") or "").lower()
            or needle in f"#{c['id']}"
        ]

    return ok_response({"role": role, "items": items})


@app.get("/api/complaints/nearby-duplicate")
def api_check_duplicate(
    category: str, lat: float, lng: float
) -> JSONResponse:
    try:
        valid_cat = rules.validate_category(category)
        v_lat, v_lng = rules.validate_coordinates(lat, lng)
    except ValueError as exc:
        return error_response(str(exc), status_code=400, error_code="validation_error")

    existing = db.list_complaints(include_private=False)
    match = rules.find_nearby_duplicate(existing, valid_cat, v_lat, v_lng)
    return ok_response({"duplicate": match})


@app.get("/api/complaints/{complaint_id}")
def api_get_complaint(complaint_id: int) -> JSONResponse:
    item = db.get_complaint(complaint_id, include_private=False)
    if item is None:
        return error_response("Complaint not found.", status_code=404, error_code="not_found")
    return ok_response(item)


@app.post("/api/complaints")
async def api_create_complaint(
    request: Request,
    category: str = Form(...),
    severity: int = Form(...),
    description: str = Form(...),
    lat: float = Form(...),
    lng: float = Form(...),
    reporter_lat: float | None = Form(None),
    reporter_lng: float | None = Form(None),
    title: str | None = Form(None),
    address_text: str | None = Form(None),
    browser_id: str | None = Form(None),
    capture_source: str | None = Form(None),
    video_capture_source: str | None = Form(None),
    photo: UploadFile | None = File(None),
    video: UploadFile | None = File(None),
) -> JSONResponse:
    settings = config.get_settings()
    ip = _client_ip(request)
    user = auth.get_current_user(request)
    limited = _rate_limit_check(
        request,
        scope="report",
        limit=settings.rate_limit_report_max,
        window_sec=settings.rate_limit_report_window_sec,
        extra_key=browser_id.strip() if browser_id else "",
    )
    if limited is not None:
        audit.record_audit(
            action="security_rate_limited",
            actor=user,
            detail="Rate limit hit on complaint submission",
            ip_address=ip,
        )
        return limited

    browser_seed = (browser_id or "").strip() or (
        f"user:{user['id']}" if user else f"ip:{ip}"
    )
    browser_hash = security.hash_identifier(browser_seed, settings.session_secret)
    cooldown = db.get_active_browser_cooldown(browser_hash)
    if cooldown is not None:
        audit.record_audit(
            action="complaint_blocked_cooldown",
            actor=user,
            detail=f"Blocked by 24h cooldown ({cooldown['reason']})",
            ip_address=ip,
        )
        return error_response(
            f"Reporting paused for 24 hours ({cooldown['reason']}). Try again after {cooldown['expires_at']}.",
            status_code=429,
            error_code="reporting_cooldown",
        )

    try:
        valid_cat = rules.validate_category(category)
        valid_sev = rules.validate_severity(severity)
        v_lat, v_lng = rules.validate_coordinates(lat, lng)
        if (reporter_lat is None) != (reporter_lng is None):
            raise ValueError("Both reporter_lat and reporter_lng must be provided together.")
        if reporter_lat is not None and reporter_lng is not None:
            rules.validate_report_proximity(
                v_lat,
                v_lng,
                reporter_lat,
                reporter_lng,
                rules.REPORT_RADIUS_M,
            )
        clean_desc = _check_safe_text(description.strip(), "description")
        if not clean_desc:
            raise ValueError("Description is required.")
        if len(clean_desc) > 2000:
            raise ValueError("Description must be 2000 characters or fewer.")
        clean_title = _check_safe_text((title or "").strip()[:140], "title")
        clean_addr = (
            _check_safe_text(address_text.strip()[:250], "address")
            if address_text
            else None
        )
        before_path: str | None = None
        before_phash: str | None = None
        if photo and photo.filename:
            before_path, before_phash = await _process_and_save_photo(
                photo, capture_source=capture_source
            )
        before_video_path: str | None = None
        if video and video.filename:
            before_video_path = await _process_and_save_video(
                video, capture_source=video_capture_source
            )
    except ValueError as exc:
        msg = str(exc)
        err_code = "validation_error"
        audit_action = "security_blocked_input"
        if "within 200 m" in msg:
            err_code = "proximity_error"
            audit_action = "complaint_blocked_proximity"
        elif "live camera captures or original camera" in msg:
            err_code = "camera_required"
            audit_action = "security_blocked_upload"
        elif "live camera video" in msg:
            err_code = "camera_video_required"
            audit_action = "security_blocked_upload"
        elif "video" in msg.lower():
            err_code = "invalid_video"
            audit_action = "security_blocked_upload"
        elif "photo" in msg.lower() or "image" in msg.lower() or "security scan" in msg.lower():
            err_code = "invalid_image"
            audit_action = "security_blocked_upload"
        elif "disallowed script" in msg.lower():
            err_code = "security_blocked_input"
        audit.record_audit(
            action=audit_action,
            actor=user,
            detail=msg,
            ip_address=ip,
        )
        return error_response(msg, status_code=400, error_code=err_code)

    one_hour_ago = (datetime.now(timezone.utc) - timedelta(hours=1)).isoformat()
    existing_rows, recent_count = db.list_recent_complaints_for_anomaly(
        browser_hash=browser_hash,
        since_iso=one_hour_ago,
    )
    flags = security.assess_suspicious_report(
        existing_complaints=existing_rows,
        category=valid_cat,
        description=clean_desc,
        lat=v_lat,
        lng=v_lng,
        photo_dhash=before_phash,
        recent_from_browser=recent_count,
    )

    created = db.create_complaint(
        title=clean_title,
        category=valid_cat,
        severity=valid_sev,
        description=clean_desc,
        lat=v_lat,
        lng=v_lng,
        before_photo=before_path,
        before_video=before_video_path,
        before_photo_phash=before_phash,
        address_text=clean_addr,
        suspicious_flags=flags,
        reporter_browser_hash=browser_hash,
        created_by_user_id=int(user["id"]) if user else None,
    )

    audit.record_audit(
        action="complaint_created",
        actor=user,
        complaint_id=int(created["id"]),
        new_status="Open",
        detail=f"Category={valid_cat}, Severity={valid_sev}, Flags={len(flags)}",
        ip_address=ip,
    )
    return ok_response(created, status_code=201)


@app.post("/api/complaints/{complaint_id}/support")
def api_support_complaint(
    request: Request, complaint_id: int, body: SupportBody
) -> JSONResponse:
    settings = config.get_settings()
    limited = _rate_limit_check(
        request,
        scope="support",
        limit=settings.rate_limit_support_max,
        window_sec=settings.rate_limit_support_window_sec,
    )
    if limited is not None:
        return limited

    browser_id = body.browser_id.strip()
    if not browser_id:
        return error_response("Browser ID is required.", status_code=400, error_code="validation_error")

    existing = db.get_complaint(complaint_id, include_private=False)
    if existing is None:
        return error_response("Complaint not found.", status_code=404, error_code="not_found")
    if existing["status"] == "Closed":
        return error_response(
            "Closed complaints cannot be supported.",
            status_code=400,
            error_code="complaint_closed",
        )

    browser_hash = security.hash_identifier(browser_id, settings.session_secret)
    added, updated = db.add_supporter(complaint_id, browser_hash)
    return ok_response({"added": added, "complaint": updated})


@app.get("/api/complaints/{complaint_id}/comments")
@app.get("/complaints/{complaint_id}/comments")
def api_list_complaint_comments(complaint_id: int) -> JSONResponse:
    existing = db.get_complaint(complaint_id, include_private=False)
    if existing is None:
        return error_response("Complaint not found.", status_code=404, error_code="not_found")
    comments = db.list_complaint_comments(complaint_id)
    return ok_response({"comments": comments, "comment_count": len(comments)})


@app.post("/api/complaints/{complaint_id}/comments")
@app.post("/complaints/{complaint_id}/comments")
def api_add_complaint_comment(
    request: Request, complaint_id: int, body: CommentBody
) -> JSONResponse:
    settings = config.get_settings()
    limited = _rate_limit_check(
        request,
        scope="comment",
        limit=settings.rate_limit_support_max,
        window_sec=settings.rate_limit_support_window_sec,
    )
    if limited is not None:
        return limited

    text = body.body.strip()
    if not text:
        return error_response("Comment text is required.", status_code=400, error_code="validation_error")

    existing = db.get_complaint(complaint_id, include_private=False)
    if existing is None:
        return error_response("Complaint not found.", status_code=404, error_code="not_found")

    user = auth.get_current_user(request)
    if user:
        author_role = str(user.get("role") or "Citizen")
        author_name = str(user.get("full_name") or user.get("username") or "Citizen")
    else:
        author_role = "Citizen"
        author_name = body.author_name.strip() or "Citizen"

    comment = db.add_complaint_comment(complaint_id, author_role, author_name[:60], text)
    updated = db.get_complaint(complaint_id, include_private=False)
    return ok_response(
        {
            "comment": comment,
            "comment_count": updated["comment_count"] if updated else 1,
        },
        status_code=201,
    )


@app.post("/api/complaints/{complaint_id}/verify")
async def api_verify_complaint(request: Request, complaint_id: int) -> JSONResponse:
    """Supports both application/json and multipart/form-data (with optional evidence photo)."""
    settings = config.get_settings()
    ip = _client_ip(request)
    limited = _rate_limit_check(
        request,
        scope="verify",
        limit=settings.rate_limit_verify_max,
        window_sec=settings.rate_limit_verify_window_sec,
    )
    if limited is not None:
        return limited

    user = auth.get_current_user(request)
    if user is not None and auth.has_role(
        user, ("Department Officer", "Municipal Corporation Admin", "Super Admin")
    ):
        return error_response(
            "Administrators and department officers cannot verify their own repairs.",
            status_code=403,
            error_code="admin_cannot_verify",
        )

    ctype = (request.headers.get("content-type") or "").lower()
    evidence_photo: UploadFile | None = None
    capture_source: str | None = None
    if "multipart/form-data" in ctype:
        form = await request.form()
        raw_verdict = str(form.get("verdict") or "")
        try:
            lat = float(form.get("lat"))  # type: ignore[arg-type]
            lng = float(form.get("lng"))  # type: ignore[arg-type]
        except (TypeError, ValueError):
            return error_response("Invalid coordinates.", status_code=400, error_code="validation_error")
        acc_raw = form.get("accuracy_m")
        accuracy_m = float(acc_raw) if acc_raw not in (None, "") else None
        client_timestamp = str(form.get("client_timestamp")) if form.get("client_timestamp") else None
        browser_id_val = str(form.get("browser_id")) if form.get("browser_id") else None
        qr_token = str(form.get("qr_token")) if form.get("qr_token") else None
        capture_source = str(form.get("capture_source")) if form.get("capture_source") else None
        maybe_file = form.get("evidence_photo")
        if hasattr(maybe_file, "read") and getattr(maybe_file, "filename", None):
            evidence_photo = maybe_file  # type: ignore[assignment]
    else:
        try:
            payload_json = await request.json()
        except Exception:
            return error_response("Invalid request body.", status_code=400, error_code="validation_error")
        raw_verdict = str(payload_json.get("verdict") or "")
        try:
            lat = float(payload_json["lat"])
            lng = float(payload_json["lng"])
        except (KeyError, TypeError, ValueError):
            return error_response("Invalid coordinates.", status_code=400, error_code="validation_error")
        acc_raw = payload_json.get("accuracy_m")
        accuracy_m = float(acc_raw) if acc_raw is not None else None
        client_timestamp = payload_json.get("client_timestamp")
        browser_id_val = payload_json.get("browser_id")
        qr_token = payload_json.get("qr_token")

    verdict = raw_verdict.strip().lower()
    if verdict not in ("fixed", "still_broken"):
        return error_response(
            "Verdict must be 'fixed' or 'still_broken'.",
            status_code=400,
            error_code="invalid_verdict",
        )

    existing = db.get_complaint(complaint_id, include_private=False)
    if existing is None:
        return error_response("Complaint not found.", status_code=404, error_code="not_found")

    browser_hash = security.hash_identifier(
        (browser_id_val or "").strip() or (f"user:{user['id']}" if user else f"ip:{ip}"),
        settings.session_secret,
    )
    actor_id = int(user["id"]) if user else None

    try:
        evidence_path: str | None = None
        if evidence_photo is not None:
            evidence_path, _ev_hash = await _process_and_save_photo(
                evidence_photo, capture_source=capture_source
            )

        v_lat, v_lng, gps_flags = security.validate_gps_metadata(
            lat=lat,
            lng=lng,
            accuracy_m=accuracy_m,
            client_timestamp=client_timestamp,
            max_accuracy_m=settings.verify_max_accuracy_m,
            max_age_sec=settings.verify_max_timestamp_age_sec,
        )
        recent = db.get_recent_verification_attempts(complaint_id, browser_hash)
        anomaly_flags = gps_flags + security.detect_gps_velocity_anomaly(recent, v_lat, v_lng)

        qr_valid = False
        if qr_token:
            token_hash = hashlib.sha256(qr_token.strip().encode("utf-8")).hexdigest()
            qr_valid = db.verify_qr_token(complaint_id, token_hash)
            if not qr_valid:
                raise ValueError("Invalid or expired on-site QR verification token.")

        distance_m = rules.validate_verification_eligibility(
            status=existing["status"],
            complaint_lat=float(existing["lat"]),
            complaint_lng=float(existing["lng"]),
            user_lat=v_lat,
            user_lng=v_lng,
        )
    except ValueError as exc:
        dist_for_log: float | None = None
        try:
            u_lat, u_lng = rules.validate_coordinates(lat, lng)
            dist_for_log = round(
                rules.haversine_meters(
                    float(existing["lat"]), float(existing["lng"]), u_lat, u_lng
                ),
                1,
            )
        except ValueError:
            pass

        db.log_verification_attempt(
            complaint_id=complaint_id,
            actor_id=actor_id,
            browser_id_hash=browser_hash,
            verdict=verdict,
            lat=lat if -90 <= lat <= 90 else 0.0,
            lng=lng if -180 <= lng <= 180 else 0.0,
            accuracy_m=accuracy_m,
            distance_m=dist_for_log,
            client_timestamp=client_timestamp,
            accepted=False,
            flag_reason=str(exc),
        )
        audit.record_audit(
            action="verification_rejected",
            actor=user,
            complaint_id=complaint_id,
            old_status=existing["status"],
            new_status=existing["status"],
            detail=str(exc),
            ip_address=ip,
        )
        return error_response(str(exc), status_code=400, error_code="verification_rejected")

    flag_str = ",".join(dict.fromkeys(anomaly_flags))
    if qr_valid:
        flag_str = f"{flag_str},qr_verified".strip(",")

    db.log_verification_attempt(
        complaint_id=complaint_id,
        actor_id=actor_id,
        browser_id_hash=browser_hash,
        verdict=verdict,
        lat=v_lat,
        lng=v_lng,
        accuracy_m=accuracy_m,
        distance_m=distance_m,
        client_timestamp=client_timestamp,
        accepted=True,
        flag_reason=flag_str,
    )

    verifier_label = (
        f"Field Verifier {user['username']}"
        if user and auth.has_role(user, ("Field Verifier",))
        else ("QR on-site" if qr_valid else "on-site")
    )
    updated = db.record_verification(
        complaint_id,
        verdict,
        distance_m,
        verifier_label=verifier_label,
        evidence_photo=evidence_path,
    )
    assert updated is not None
    audit.record_audit(
        action="complaint_closed" if verdict == "fixed" else "complaint_reopened",
        actor=user,
        complaint_id=complaint_id,
        old_status=existing["status"],
        new_status=updated["status"],
        detail=f"Distance={distance_m}m; Flags={flag_str or 'none'}",
        ip_address=ip,
    )
    return ok_response(updated)


# --- Staff & Admin RBAC Endpoints ---


@app.get("/api/admin/complaints")
def api_admin_list(request: Request) -> JSONResponse:
    user, auth_err = _require_role(request, db.STAFF_ROLES)
    if auth_err is not None:
        return auth_err
    assert user is not None

    role = user["role"]
    if role == "Department Officer":
        if user.get("department_id") is not None:
            items = db.list_complaints(
                department_id=int(user["department_id"]),
                sort_by_honk=True,
                include_private=True,
            )
        else:
            items = db.list_complaints(sort_by_honk=True, include_private=True)
    elif role == "Field Verifier":
        items = db.list_complaints(
            status="Awaiting verification",
            sort_by_honk=True,
            include_private=True,
        )
    else:
        items = db.list_complaints(sort_by_honk=True, include_private=True)
    return ok_response(items)


@app.get("/api/admin/stats")
def api_admin_stats(request: Request) -> JSONResponse:
    user, auth_err = _require_role(request, db.STAFF_ROLES)
    if auth_err is not None:
        return auth_err
    assert user is not None
    dept_id = (
        int(user["department_id"])
        if user["role"] == "Department Officer" and user.get("department_id") is not None
        else None
    )
    return ok_response(db.get_admin_stats(department_id=dept_id))


@app.post("/api/admin/complaints/{complaint_id}/assign")
async def api_admin_assign(
    request: Request,
    complaint_id: int,
    assignee: str = Form(...),
    department_id: int | None = Form(None),
    progress_note: str = Form(""),
    gov_note: str = Form(""),
    capture_source: str | None = Form(None),
    after_photo: UploadFile | None = File(None),
) -> JSONResponse:
    user, auth_err = _require_role(
        request,
        ("Department Officer", "Municipal Corporation Admin", "Super Admin"),
    )
    if auth_err is not None:
        return auth_err
    assert user is not None

    clean_assignee = assignee.strip()
    if not clean_assignee:
        return error_response("Assignee is required.", status_code=400, error_code="validation_error")

    existing = db.get_complaint(complaint_id, include_private=True)
    if existing is None:
        return error_response("Complaint not found.", status_code=404, error_code="not_found")
    if existing["status"] == "Closed":
        return error_response(
            "Closed complaints cannot be reassigned.",
            status_code=400,
            error_code="complaint_closed",
        )

    if user["role"] == "Department Officer" and user.get("department_id") is not None:
        if existing.get("department_id") not in (None, int(user["department_id"])):
            return error_response(
                "You can only update complaints assigned to your department.",
                status_code=403,
                error_code="forbidden",
            )
        department_id = int(user["department_id"])

    if department_id is not None and db.get_department(department_id) is None:
        return error_response("Department not found.", status_code=404, error_code="not_found")

    has_after_photo = bool(after_photo and after_photo.filename)
    if not has_after_photo and existing["status"] == "Awaiting verification":
        return error_response(
            f"Cannot transition from '{existing['status']}' to 'Assigned'.",
            status_code=400,
            error_code="invalid_transition",
        )

    try:
        after_path: str | None = None
        after_phash: str | None = None
        if has_after_photo and after_photo is not None:
            after_path, after_phash = await _process_and_save_photo(
                after_photo, capture_source=capture_source
            )
    except ValueError as exc:
        msg = str(exc)
        err_code = "camera_required" if "live camera" in msg else "invalid_image"
        audit.record_audit(action="security_blocked_upload", actor=user, complaint_id=complaint_id, detail=msg, ip_address=_client_ip(request))
        return error_response(msg, status_code=400, error_code=err_code)

    updated = db.assign_complaint(
        complaint_id,
        assignee=clean_assignee,
        department_id=department_id,
        progress_note=progress_note,
        gov_note=gov_note,
        after_photo=after_path,
        after_photo_phash=after_phash,
    )
    assert updated is not None
    audit.record_audit(
        action="complaint_assigned",
        actor=user,
        complaint_id=complaint_id,
        old_status=existing["status"],
        new_status=updated["status"],
        detail=f"Assignee={clean_assignee}; Dept={department_id}; AfterPhoto={'yes' if after_path else 'no'}",
        ip_address=_client_ip(request),
    )
    return ok_response(updated)


@app.post("/api/admin/complaints/{complaint_id}/reject")
def api_admin_reject(
    request: Request,
    complaint_id: int,
    body: RejectBody | None = None,
) -> JSONResponse:
    user, auth_err = _require_role(
        request,
        ("Department Officer", "Municipal Corporation Admin", "Super Admin"),
    )
    if auth_err is not None:
        return auth_err
    assert user is not None

    existing = db.get_complaint(complaint_id, include_private=True)
    if existing is None:
        return error_response("Complaint not found.", status_code=404, error_code="not_found")
    if not rules.can_transition(existing["status"], "Rejected"):
        return error_response(
            f"Cannot reject complaint in '{existing['status']}' status.",
            status_code=400,
            error_code="invalid_transition",
        )
    if user["role"] == "Department Officer" and user.get("department_id") is not None:
        if existing.get("department_id") not in (None, int(user["department_id"])):
            return error_response(
                "You can only reject complaints assigned to your department.",
                status_code=403,
                error_code="forbidden",
            )

    raw_reason = body.reason if body else "False Report"
    try:
        clean_reason = _check_safe_text(raw_reason.strip() or "False Report", "reason")
    except ValueError as exc:
        return error_response(str(exc), status_code=400, error_code="security_blocked_input")

    updated = db.reject_complaint(
        complaint_id,
        reason=clean_reason,
        actor_name=f"{user['role']} ({user['username']})",
        cooldown_hours=24,
        created_by=int(user["id"]),
    )
    assert updated is not None
    audit.record_audit(
        action="complaint_rejected",
        actor=user,
        complaint_id=complaint_id,
        old_status=existing["status"],
        new_status="Rejected",
        detail=f"Dismissed as {clean_reason} (24h browser cooldown applied)",
        ip_address=_client_ip(request),
    )
    return ok_response(updated)


@app.get("/api/city-notice")
def api_get_city_notice() -> JSONResponse:
    return ok_response(db.get_active_city_notice())


@app.post("/api/city-notice")
def api_post_city_notice(request: Request, body: CityNoticeBody) -> JSONResponse:
    user, auth_err = _require_role(
        request,
        ("Department Officer", "Municipal Corporation Admin", "Super Admin"),
    )
    if auth_err is not None:
        return auth_err
    assert user is not None

    try:
        clean_title = _check_safe_text(body.title.strip() or "City Notice", "title")
        clean_msg = _check_safe_text(body.message.strip(), "message")
    except ValueError as exc:
        return error_response(str(exc), status_code=400, error_code="security_blocked_input")

    if body.is_active and not clean_msg:
        return error_response("Notice message is required.", status_code=400, error_code="validation_error")

    notice = db.set_city_notice(
        title=clean_title,
        message=clean_msg,
        is_active=body.is_active,
        created_by=int(user["id"]),
    )
    audit.record_audit(
        action="city_notice_updated",
        actor=user,
        detail=f"Active={body.is_active}; Title={clean_title}",
        ip_address=_client_ip(request),
    )
    return ok_response(notice)


@app.post("/api/admin/complaints/{complaint_id}/progress")
async def api_officer_progress(
    request: Request,
    complaint_id: int,
    progress_note: str = Form(""),
    capture_source: str | None = Form(None),
    after_photo: UploadFile | None = File(None),
) -> JSONResponse:
    user, auth_err = _require_role(
        request,
        ("Department Officer", "Municipal Corporation Admin", "Super Admin"),
    )
    if auth_err is not None:
        return auth_err
    assert user is not None

    existing = db.get_complaint(complaint_id, include_private=True)
    if existing is None:
        return error_response("Complaint not found.", status_code=404, error_code="not_found")
    if existing["status"] == "Closed":
        return error_response("Closed complaints cannot be modified.", status_code=400, error_code="complaint_closed")

    if user["role"] == "Department Officer" and user.get("department_id") is not None:
        if existing.get("department_id") != int(user["department_id"]):
            return error_response(
                "Complaint belongs to another department.",
                status_code=403,
                error_code="forbidden",
            )

    has_after_photo = bool(after_photo and after_photo.filename)
    if has_after_photo and not rules.can_transition(existing["status"], "Awaiting verification"):
        return error_response(
            f"Cannot upload repair evidence when status is '{existing['status']}'. Assign the complaint first.",
            status_code=400,
            error_code="invalid_transition",
        )
    if not has_after_photo and not progress_note.strip():
        return error_response("Provide a progress note or repair photo.", status_code=400, error_code="validation_error")

    try:
        after_path: str | None = None
        after_phash: str | None = None
        if has_after_photo and after_photo is not None:
            after_path, after_phash = await _process_and_save_photo(
                after_photo, capture_source=capture_source
            )
    except ValueError as exc:
        msg = str(exc)
        err_code = "camera_required" if "live camera" in msg else "invalid_image"
        audit.record_audit(action="security_blocked_upload", actor=user, complaint_id=complaint_id, detail=msg, ip_address=_client_ip(request))
        return error_response(msg, status_code=400, error_code=err_code)

    updated = db.update_officer_progress(
        complaint_id,
        progress_note=progress_note,
        after_photo=after_path,
        after_photo_phash=after_phash,
        actor_name=f"{user['role']} ({user['username']})",
    )
    assert updated is not None
    audit.record_audit(
        action="officer_progress_updated",
        actor=user,
        complaint_id=complaint_id,
        old_status=existing["status"],
        new_status=updated["status"],
        detail=f"AfterPhoto={'yes' if after_path else 'no'}; Note={progress_note.strip()[:100]}",
        ip_address=_client_ip(request),
    )
    return ok_response(updated)


@app.post("/api/admin/complaints/{complaint_id}/after-photo")
async def api_admin_after_photo(
    request: Request,
    complaint_id: int,
    capture_source: str | None = Form(None),
    after_photo: UploadFile = File(...),
) -> JSONResponse:
    user, auth_err = _require_role(
        request,
        ("Department Officer", "Municipal Corporation Admin", "Super Admin"),
    )
    if auth_err is not None:
        return auth_err
    assert user is not None

    existing = db.get_complaint(complaint_id, include_private=True)
    if existing is None:
        return error_response("Complaint not found.", status_code=404, error_code="not_found")

    if user["role"] == "Department Officer" and user.get("department_id") is not None:
        if existing.get("department_id") != int(user["department_id"]):
            return error_response("Complaint belongs to another department.", status_code=403, error_code="forbidden")

    if not rules.can_transition(existing["status"], "Awaiting verification"):
        return error_response(
            f"Cannot upload after photo when status is '{existing['status']}'. Assign the complaint first.",
            status_code=400,
            error_code="invalid_transition",
        )

    try:
        after_path, after_phash = await _process_and_save_photo(
            after_photo, capture_source=capture_source
        )
    except ValueError as exc:
        msg = str(exc)
        err_code = "camera_required" if "live camera" in msg else "invalid_image"
        audit.record_audit(action="security_blocked_upload", actor=user, complaint_id=complaint_id, detail=msg, ip_address=_client_ip(request))
        return error_response(msg, status_code=400, error_code=err_code)

    updated = db.upload_after_photo(
        complaint_id, after_path, after_photo_phash=after_phash
    )
    assert updated is not None
    audit.record_audit(
        action="after_photo_uploaded",
        actor=user,
        complaint_id=complaint_id,
        old_status=existing["status"],
        new_status=updated["status"],
        detail=f"Uploaded {after_path}",
        ip_address=_client_ip(request),
    )
    return ok_response(updated)


@app.post("/api/admin/complaints/{complaint_id}/qr-token")
def api_create_qr_token(request: Request, complaint_id: int) -> JSONResponse:
    user, auth_err = _require_role(
        request,
        ("Department Officer", "Municipal Corporation Admin", "Super Admin"),
    )
    if auth_err is not None:
        return auth_err
    assert user is not None

    existing = db.get_complaint(complaint_id, include_private=False)
    if existing is None:
        return error_response("Complaint not found.", status_code=404, error_code="not_found")

    raw_token = secrets.token_urlsafe(16)
    token_hash = hashlib.sha256(raw_token.encode("utf-8")).hexdigest()
    expires_at = (datetime.now(timezone.utc) + timedelta(hours=24)).isoformat()
    db.create_qr_token(complaint_id, token_hash, expires_at, int(user["id"]))

    audit.record_audit(
        action="qr_token_issued",
        actor=user,
        complaint_id=complaint_id,
        detail="On-site QR verification token issued (24h TTL)",
        ip_address=_client_ip(request),
    )
    return ok_response({"qr_token": raw_token, "expires_at": expires_at})


# --- Municipal Admin & Super Admin User / Department / Audit / Backup Routes ---


@app.get("/api/admin/users")
def api_list_users(request: Request) -> JSONResponse:
    _user, auth_err = _require_role(request, db.ADMIN_ROLES)
    if auth_err is not None:
        return auth_err
    users = db.list_users()
    for u in users:
        u["role"] = auth.canonical_role(u["role"])
    return ok_response(users)


@app.post("/api/admin/users")
def api_create_user(request: Request, body: CreateUserBody) -> JSONResponse:
    actor, auth_err = _require_role(request, db.ADMIN_ROLES)
    if auth_err is not None:
        return auth_err
    assert actor is not None

    target_role = auth.canonical_role(body.role)
    if target_role not in db.ALLOWED_ROLES:
        return error_response("Invalid role.", status_code=400, error_code="invalid_role")

    # Municipal Corporation Admin can manage Department Officers & Field Verifiers, not Super Admins.
    if actor["role"] == "Municipal Corporation Admin" and target_role in ("Super Admin", "Municipal Corporation Admin"):
        return error_response(
            "Only Super Admin can create administrative accounts.",
            status_code=403,
            error_code="forbidden",
        )

    if body.department_id is not None and db.get_department(body.department_id) is None:
        return error_response("Department not found.", status_code=404, error_code="not_found")
    if db.get_user_by_username(body.username) is not None:
        return error_response("Username already exists.", status_code=409, error_code="username_exists")

    try:
        pw_hash = auth.hash_password(body.password)
        created = db.create_user(
            username=body.username,
            full_name=body.full_name,
            email=body.email,
            password_hash=pw_hash,
            role=target_role,
            department_id=body.department_id,
        )
    except ValueError as exc:
        return error_response(str(exc), status_code=400, error_code="validation_error")

    audit.record_audit(
        action="user_created",
        actor=actor,
        detail=f"Created user '{created['username']}' with role '{created['role']}'",
        ip_address=_client_ip(request),
    )
    return ok_response(created, status_code=201)


@app.patch("/api/admin/users/{user_id}")
def api_update_user(
    request: Request, user_id: int, body: UpdateUserBody
) -> JSONResponse:
    actor, auth_err = _require_role(request, db.ADMIN_ROLES)
    if auth_err is not None:
        return auth_err
    assert actor is not None

    existing_target = db.get_user_by_id(user_id)
    if existing_target is None:
        return error_response("User not found.", status_code=404, error_code="not_found")

    if actor["role"] == "Municipal Corporation Admin":
        if auth.canonical_role(existing_target["role"]) in ("Super Admin", "Municipal Corporation Admin"):
            return error_response("Forbidden.", status_code=403, error_code="forbidden")
        if body.role is not None and auth.canonical_role(body.role) in ("Super Admin", "Municipal Corporation Admin"):
            return error_response("Forbidden.", status_code=403, error_code="forbidden")

    target_role = auth.canonical_role(body.role) if body.role is not None else None
    if target_role is not None and target_role not in db.ALLOWED_ROLES:
        return error_response("Invalid role.", status_code=400, error_code="invalid_role")
    if body.department_id is not None and db.get_department(body.department_id) is None:
        return error_response("Department not found.", status_code=404, error_code="not_found")

    updated = db.update_user_role_or_status(
        user_id,
        role=target_role,
        department_id=body.department_id,
        is_active=body.is_active,
    )
    assert updated is not None
    audit.record_audit(
        action="permission_changed",
        actor=actor,
        detail=f"Updated user '{updated['username']}': role={updated['role']}, active={updated['is_active']}",
        ip_address=_client_ip(request),
    )
    return ok_response(updated)


@app.post("/api/admin/users/{user_id}/reset-password")
def api_admin_reset_user_password(
    request: Request, user_id: int, body: AdminResetPasswordBody
) -> JSONResponse:
    actor, auth_err = _require_role(request, db.ADMIN_ROLES)
    if auth_err is not None:
        return auth_err
    assert actor is not None

    target = db.get_user_by_id(user_id)
    if target is None:
        return error_response("User not found.", status_code=404, error_code="not_found")
    if actor["role"] == "Municipal Corporation Admin" and auth.canonical_role(target["role"]) in (
        "Super Admin",
        "Municipal Corporation Admin",
    ):
        return error_response("Forbidden.", status_code=403, error_code="forbidden")

    try:
        new_hash = auth.hash_password(body.new_password)
    except ValueError as exc:
        return error_response(str(exc), status_code=400, error_code="validation_error")

    db.update_user_password(user_id, new_hash)
    audit.record_audit(
        action="admin_password_reset",
        actor=actor,
        detail=f"Password reset for '{target['username']}'",
        ip_address=_client_ip(request),
    )
    return ok_response({"password_reset": True})


@app.post("/api/admin/departments")
def api_create_department(
    request: Request, body: CreateDepartmentBody
) -> JSONResponse:
    actor, auth_err = _require_role(request, ("Super Admin",))
    if auth_err is not None:
        return auth_err
    assert actor is not None

    try:
        created = db.create_department(body.name, body.description)
    except Exception:
        return error_response(
            "Department name already exists.",
            status_code=409,
            error_code="department_exists",
        )
    audit.record_audit(
        action="department_created",
        actor=actor,
        detail=f"Created department '{created['name']}'",
        ip_address=_client_ip(request),
    )
    return ok_response(created, status_code=201)


@app.get("/api/admin/audit-logs")
def api_audit_logs(
    request: Request, limit: int = 100, action: str | None = None
) -> JSONResponse:
    _actor, auth_err = _require_role(request, db.ADMIN_ROLES)
    if auth_err is not None:
        return auth_err
    return ok_response(db.list_audit_logs(limit=limit, action_filter=action))


@app.get("/api/admin/backups")
def api_list_backups(request: Request) -> JSONResponse:
    _actor, auth_err = _require_role(request, ("Super Admin",))
    if auth_err is not None:
        return auth_err
    return ok_response(backup.list_backups(BACKUPS_DIR))


@app.post("/api/admin/backups")
def api_create_backup(request: Request) -> JSONResponse:
    actor, auth_err = _require_role(request, ("Super Admin",))
    if auth_err is not None:
        return auth_err
    assert actor is not None

    settings = config.get_settings()
    try:
        out_path = backup.create_backup(
            db_path=Path(settings.db_path),
            uploads_dir=UPLOADS_DIR,
            backups_dir=BACKUPS_DIR,
            encryption_key=settings.backup_encryption_key,
            label="admin",
        )
    except ValueError as exc:
        return error_response(str(exc), status_code=400, error_code="backup_config_error")

    audit.record_audit(
        action="backup_created",
        actor=actor,
        detail=f"Created encrypted backup '{out_path.name}'",
        ip_address=_client_ip(request),
    )
    return ok_response({"filename": out_path.name, "size_bytes": out_path.stat().st_size}, status_code=201)


@app.post("/api/admin/maintenance/retention")
def api_run_retention(request: Request) -> JSONResponse:
    actor, auth_err = _require_role(request, ("Super Admin",))
    if auth_err is not None:
        return auth_err
    assert actor is not None

    settings = config.get_settings()
    result = db.apply_retention_policy(retention_days=settings.data_retention_days)
    audit.record_audit(
        action="retention_applied",
        actor=actor,
        detail=f"Anonymized={result['complaints_anonymized']}, Sessions={result['expired_sessions_deleted']}",
        ip_address=_client_ip(request),
    )
    return ok_response(result)


@app.exception_handler(Exception)
async def fallback_exception_handler(_request: Request, _exc: Exception) -> JSONResponse:
    return error_response(
        "Unexpected server error.",
        status_code=500,
        error_code="internal_error",
    )
