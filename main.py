from __future__ import annotations

import os
import uuid
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import httpx
from fastapi import FastAPI, File, Form, Header, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

import db
import rules

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
UPLOADS_DIR = BASE_DIR / "uploads"

STATIC_DIR.mkdir(exist_ok=True)
UPLOADS_DIR.mkdir(exist_ok=True)


def get_admin_key() -> str:
    return os.environ.get("ADMIN_KEY", "patchgoose-demo")


def get_gemini_api_key() -> str:
    key = os.environ.get("GEMINI_API_KEY", "").strip()
    if key:
        return key
    env_file = BASE_DIR / ".env"
    if env_file.exists():
        for line in env_file.read_text(encoding="utf-8").splitlines():
            stripped = line.strip()
            if stripped.startswith("GEMINI_API_KEY="):
                return stripped.split("=", 1)[1].strip().strip('"').strip("'")
    return ""


LANGUAGE_NAMES: dict[str, str] = {
    "en": "English",
    "hi": "Hindi",
    "mr": "Marathi",
    "ta": "Tamil",
    "te": "Telugu",
    "kn": "Kannada",
    "bn": "Bengali",
}


def ok_response(data: Any, status_code: int = 200) -> JSONResponse:
    return JSONResponse(status_code=status_code, content={"ok": True, "data": data})


def error_response(message: str, status_code: int = 400) -> JSONResponse:
    return JSONResponse(status_code=status_code, content={"ok": False, "error": message})


def verify_admin_header(x_admin_key: str | None) -> JSONResponse | None:
    if not x_admin_key or x_admin_key != get_admin_key():
        return error_response("Invalid or missing admin key.", status_code=401)
    return None


async def save_upload_photo(photo: UploadFile) -> str:
    content = await photo.read()
    ext = rules.validate_photo(photo.content_type, len(content))
    filename = f"{uuid.uuid4().hex}{ext}"
    dest = UPLOADS_DIR / filename
    dest.write_bytes(content)
    return f"/uploads/{filename}"


@asynccontextmanager
async def lifespan(_app: FastAPI):
    db.init_db()
    db.seed_sample_data()
    yield


app = FastAPI(title="Patchgoose", lifespan=lifespan)

app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")
app.mount("/uploads", StaticFiles(directory=str(UPLOADS_DIR)), name="uploads")


class SupportBody(BaseModel):
    browser_id: str


class VerifyBody(BaseModel):
    verdict: str
    lat: float
    lng: float


class DescribeBody(BaseModel):
    category: str
    custom_category: str | None = None
    severity: int = 3
    notes: str = ""
    language: str = "en"


@app.get("/")
def serve_home() -> FileResponse:
    return FileResponse(str(STATIC_DIR / "index.html"))


@app.get("/admin")
def serve_admin() -> FileResponse:
    return FileResponse(str(STATIC_DIR / "admin.html"))


@app.get("/api/complaints")
def api_list_complaints(
    status: str | None = None, sort: str | None = None
) -> JSONResponse:
    if status and status not in rules.ALLOWED_STATUSES:
        return error_response("Invalid status filter.", status_code=400)
    items = db.list_complaints(status=status, sort_by_honk=(sort == "honk"))
    return ok_response(items)


@app.get("/api/complaints/nearby-duplicate")
def api_check_duplicate(
    category: str,
    lat: float,
    lng: float,
    custom_category: str | None = None,
) -> JSONResponse:
    try:
        valid_cat = rules.validate_category(category, custom_category)
        v_lat, v_lng = rules.validate_coordinates(lat, lng)
    except ValueError as exc:
        return error_response(str(exc), status_code=400)

    existing = db.list_complaints()
    match = rules.find_nearby_duplicate(existing, valid_cat, v_lat, v_lng)
    return ok_response({"duplicate": match})


@app.get("/api/complaints/{complaint_id}")
def api_get_complaint(complaint_id: int) -> JSONResponse:
    item = db.get_complaint(complaint_id)
    if item is None:
        return error_response("Complaint not found.", status_code=404)
    return ok_response(item)


@app.post("/api/complaints")
async def api_create_complaint(
    category: str = Form(...),
    custom_category: str | None = Form(None),
    severity: int = Form(...),
    description: str = Form(...),
    lat: float = Form(...),
    lng: float = Form(...),
    photo: UploadFile | None = File(None),
) -> JSONResponse:
    try:
        valid_cat = rules.validate_category(category, custom_category)
        valid_sev = rules.validate_severity(severity)
        v_lat, v_lng = rules.validate_coordinates(lat, lng)
        clean_desc = description.strip()
        if not clean_desc:
            raise ValueError("Description is required.")
        before_path = await save_upload_photo(photo) if photo and photo.filename else None
    except ValueError as exc:
        return error_response(str(exc), status_code=400)

    created = db.create_complaint(
        category=valid_cat,
        severity=valid_sev,
        description=clean_desc,
        lat=v_lat,
        lng=v_lng,
        before_photo=before_path,
    )
    return ok_response(created, status_code=201)


@app.post("/api/ai/describe")
async def api_ai_describe(body: DescribeBody) -> JSONResponse:
    api_key = get_gemini_api_key()
    if not api_key:
        return error_response(
            "GEMINI_API_KEY is not configured on the server. Set it in .env or environment variables.",
            status_code=400,
        )

    try:
        valid_cat = rules.validate_category(body.category, body.custom_category)
        valid_sev = rules.validate_severity(body.severity)
    except ValueError as exc:
        return error_response(str(exc), status_code=400)

    lang_name = LANGUAGE_NAMES.get(body.language.strip().lower(), "English")
    cat_display = (
        valid_cat.split(":", 1)[1].title()
        if valid_cat.startswith("other:")
        else rules.CATEGORY_LABELS.get(valid_cat, valid_cat)
    )
    notes = body.notes.strip() or "No extra notes provided."

    prompt = (
        f"Write a clear, concise 1-2 sentence civic complaint description in {lang_name} "
        f"for an issue reported to a municipal authority.\n"
        f"Category: {cat_display}\n"
        f"Severity: {valid_sev}/5\n"
        f"Citizen notes: {notes}\n"
        f"Return only the description text in {lang_name}, with no bullet points or quotes."
    )

    url = (
        "https://generativelanguage.googleapis.com/v1beta/models/"
        f"gemini-3.5-flash-lite:generateContent?key={api_key}"
    )
    try:
        async with httpx.AsyncClient(timeout=15.0) as client:
            resp = await client.post(
                url,
                json={"contents": [{"parts": [{"text": prompt}]}]},
            )
            data = resp.json()
            if resp.status_code != 200:
                msg = data.get("error", {}).get("message", "Gemini API request failed.")
                return error_response(msg, status_code=502)
            text = (
                data.get("candidates", [{}])[0]
                .get("content", {})
                .get("parts", [{}])[0]
                .get("text", "")
                .strip()
            )
            if not text:
                return error_response("AI returned an empty description.", status_code=502)
            return ok_response({"description": text})
    except Exception as exc:
        return error_response(f"Failed to reach Gemini API: {exc}", status_code=502)


@app.post("/api/complaints/{complaint_id}/support")
def api_support_complaint(complaint_id: int, body: SupportBody) -> JSONResponse:
    browser_id = body.browser_id.strip()
    if not browser_id:
        return error_response("Browser ID is required.", status_code=400)

    existing = db.get_complaint(complaint_id)
    if existing is None:
        return error_response("Complaint not found.", status_code=404)
    if existing["status"] == "Closed":
        return error_response("Closed complaints cannot be supported.", status_code=400)

    added, updated = db.add_supporter(complaint_id, browser_id)
    return ok_response({"added": added, "complaint": updated})


@app.post("/api/complaints/{complaint_id}/verify")
def api_verify_complaint(complaint_id: int, body: VerifyBody) -> JSONResponse:
    verdict = body.verdict.strip().lower()
    if verdict not in ("fixed", "still_broken"):
        return error_response("Verdict must be 'fixed' or 'still_broken'.", status_code=400)

    existing = db.get_complaint(complaint_id)
    if existing is None:
        return error_response("Complaint not found.", status_code=404)

    try:
        distance_m = rules.validate_verification_eligibility(
            status=existing["status"],
            complaint_lat=float(existing["lat"]),
            complaint_lng=float(existing["lng"]),
            user_lat=body.lat,
            user_lng=body.lng,
        )
    except ValueError as exc:
        return error_response(str(exc), status_code=400)

    updated = db.record_verification(complaint_id, verdict, distance_m)
    return ok_response(updated)


@app.get("/api/admin/complaints")
def api_admin_list(
    x_admin_key: str | None = Header(default=None),
) -> JSONResponse:
    auth_err = verify_admin_header(x_admin_key)
    if auth_err is not None:
        return auth_err
    items = db.list_complaints(sort_by_honk=True)
    return ok_response(items)


@app.post("/api/admin/complaints/{complaint_id}/assign")
async def api_admin_assign(
    complaint_id: int,
    assignee: str = Form(...),
    after_photo: UploadFile | None = File(None),
    x_admin_key: str | None = Header(default=None),
) -> JSONResponse:
    auth_err = verify_admin_header(x_admin_key)
    if auth_err is not None:
        return auth_err

    clean_assignee = assignee.strip()
    if not clean_assignee:
        return error_response("Assignee is required.", status_code=400)

    existing = db.get_complaint(complaint_id)
    if existing is None:
        return error_response("Complaint not found.", status_code=404)

    target_status = "Awaiting verification" if (after_photo and after_photo.filename) else "Assigned"
    if existing["status"] == "Closed":
        return error_response("Closed complaints cannot be reassigned.", status_code=400)
    if existing["status"] == "Open" and target_status == "Awaiting verification":
        pass
    elif not rules.can_transition(existing["status"], target_status) and existing["status"] != target_status:
        return error_response(
            f"Cannot transition from '{existing['status']}' to '{target_status}'.",
            status_code=400,
        )

    try:
        after_path = (
            await save_upload_photo(after_photo)
            if after_photo and after_photo.filename
            else None
        )
    except ValueError as exc:
        return error_response(str(exc), status_code=400)

    updated = db.assign_complaint(complaint_id, clean_assignee, after_path)
    return ok_response(updated)


@app.post("/api/admin/complaints/{complaint_id}/after-photo")
async def api_admin_after_photo(
    complaint_id: int,
    after_photo: UploadFile = File(...),
    x_admin_key: str | None = Header(default=None),
) -> JSONResponse:
    auth_err = verify_admin_header(x_admin_key)
    if auth_err is not None:
        return auth_err

    existing = db.get_complaint(complaint_id)
    if existing is None:
        return error_response("Complaint not found.", status_code=404)

    if not rules.can_transition(existing["status"], "Awaiting verification"):
        return error_response(
            f"Cannot upload after photo when status is '{existing['status']}'. Assign the complaint first.",
            status_code=400,
        )

    try:
        after_path = await save_upload_photo(after_photo)
    except ValueError as exc:
        return error_response(str(exc), status_code=400)

    updated = db.upload_after_photo(complaint_id, after_path)
    return ok_response(updated)


@app.exception_handler(Exception)
async def fallback_exception_handler(_request: Request, exc: Exception) -> JSONResponse:
    return error_response(f"Unexpected server error: {exc}", status_code=500)
