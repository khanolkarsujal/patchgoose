from __future__ import annotations

import argparse
import base64
import hashlib
import io
import json
import os
import shutil
import sqlite3
import tarfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from cryptography.fernet import Fernet, InvalidToken
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC

MAGIC_HEADER = b"PGBAK1"
SALT_BYTES = 16


def _derive_fernet_key(secret: str, salt: bytes) -> bytes:
    kdf = PBKDF2HMAC(
        algorithm=hashes.SHA256(),
        length=32,
        salt=salt,
        iterations=200_000,
    )
    return base64.urlsafe_b64encode(kdf.derive(secret.encode("utf-8")))


def _sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _snapshot_sqlite_bytes(db_path: Path) -> bytes:
    if not db_path.exists():
        raise FileNotFoundError(f"Database not found: {db_path}")
    tmp_path = db_path.with_suffix(".snapshot.tmp")
    try:
        src = sqlite3.connect(str(db_path))
        dst = sqlite3.connect(str(tmp_path))
        try:
            src.backup(dst)
        finally:
            dst.close()
            src.close()
        return tmp_path.read_bytes()
    finally:
        if tmp_path.exists():
            tmp_path.unlink()


def create_backup(
    *,
    db_path: Path,
    uploads_dir: Path,
    backups_dir: Path,
    encryption_key: str,
    label: str = "manual",
) -> Path:
    if not encryption_key or len(encryption_key) < 12:
        raise ValueError("BACKUP_ENCRYPTION_KEY must be at least 12 characters long.")

    backups_dir.mkdir(parents=True, exist_ok=True)
    db_bytes = _snapshot_sqlite_bytes(db_path)

    upload_files: dict[str, bytes] = {}
    upload_hashes: dict[str, str] = {}
    if uploads_dir.exists():
        for file_path in sorted(uploads_dir.iterdir()):
            if file_path.is_file():
                data = file_path.read_bytes()
                upload_files[file_path.name] = data
                upload_hashes[file_path.name] = _sha256_bytes(data)

    now = datetime.now(timezone.utc)
    manifest = {
        "version": 1,
        "label": label,
        "created_at": now.isoformat(),
        "db_sha256": _sha256_bytes(db_bytes),
        "upload_count": len(upload_files),
        "upload_sha256": upload_hashes,
    }
    manifest_bytes = json.dumps(manifest, indent=2).encode("utf-8")

    tar_buf = io.BytesIO()
    with tarfile.open(fileobj=tar_buf, mode="w:gz") as tf:
        for name, payload in [
            ("manifest.json", manifest_bytes),
            ("patchgoose.db", db_bytes),
            *[(f"uploads/{fname}", fbytes) for fname, fbytes in upload_files.items()],
        ]:
            info = tarfile.TarInfo(name=name)
            info.size = len(payload)
            info.mtime = int(now.timestamp())
            tf.addfile(info, io.BytesIO(payload))

    salt = os.urandom(SALT_BYTES)
    fernet = Fernet(_derive_fernet_key(encryption_key, salt))
    encrypted = fernet.encrypt(tar_buf.getvalue())

    stamp = now.strftime("%Y%m%dT%H%M%SZ")
    safe_label = "".join(ch for ch in label if ch.isalnum() or ch in ("-", "_")) or "backup"
    out_path = backups_dir / f"patchgoose_{safe_label}_{stamp}.pgbak"
    out_path.write_bytes(MAGIC_HEADER + salt + encrypted)
    return out_path


def _decrypt_archive(backup_path: Path, encryption_key: str) -> bytes:
    raw = backup_path.read_bytes()
    if len(raw) <= len(MAGIC_HEADER) + SALT_BYTES or not raw.startswith(MAGIC_HEADER):
        raise ValueError("Invalid backup file header.")
    salt = raw[len(MAGIC_HEADER) : len(MAGIC_HEADER) + SALT_BYTES]
    token = raw[len(MAGIC_HEADER) + SALT_BYTES :]
    fernet = Fernet(_derive_fernet_key(encryption_key, salt))
    try:
        return fernet.decrypt(token)
    except InvalidToken as exc:
        raise ValueError("Backup decryption failed: invalid key or tampered archive.") from exc


def verify_backup(backup_path: Path, encryption_key: str) -> dict[str, Any]:
    tar_bytes = _decrypt_archive(backup_path, encryption_key)
    with tarfile.open(fileobj=io.BytesIO(tar_bytes), mode="r:gz") as tf:
        members = {m.name: m for m in tf.getmembers() if m.isfile()}
        if "manifest.json" not in members or "patchgoose.db" not in members:
            raise ValueError("Backup archive is missing required manifest or database.")
        manifest = json.loads(tf.extractfile(members["manifest.json"]).read().decode("utf-8"))
        db_bytes = tf.extractfile(members["patchgoose.db"]).read()
        if _sha256_bytes(db_bytes) != manifest.get("db_sha256"):
            raise ValueError("Database checksum mismatch in backup.")

        expected_uploads: dict[str, str] = manifest.get("upload_sha256", {})
        for fname, expected_hash in expected_uploads.items():
            member_name = f"uploads/{fname}"
            if member_name not in members:
                raise ValueError(f"Missing uploaded file in backup: {fname}")
            fbytes = tf.extractfile(members[member_name]).read()
            if _sha256_bytes(fbytes) != expected_hash:
                raise ValueError(f"Checksum mismatch for uploaded file: {fname}")

    return {
        "valid": True,
        "backup_file": backup_path.name,
        "created_at": manifest.get("created_at"),
        "label": manifest.get("label"),
        "upload_count": len(expected_uploads),
    }


def restore_backup(
    *,
    backup_path: Path,
    db_path: Path,
    uploads_dir: Path,
    encryption_key: str,
) -> dict[str, Any]:
    summary = verify_backup(backup_path, encryption_key)
    tar_bytes = _decrypt_archive(backup_path, encryption_key)

    db_path.parent.mkdir(parents=True, exist_ok=True)
    uploads_dir.mkdir(parents=True, exist_ok=True)

    staging_uploads = uploads_dir.parent / f".restore_uploads_{os.getpid()}"
    if staging_uploads.exists():
        shutil.rmtree(staging_uploads)
    staging_uploads.mkdir(parents=True, exist_ok=True)

    try:
        with tarfile.open(fileobj=io.BytesIO(tar_bytes), mode="r:gz") as tf:
            for member in tf.getmembers():
                if not member.isfile():
                    continue
                if member.name == "patchgoose.db":
                    tmp_db = db_path.with_suffix(".restore.tmp")
                    tmp_db.write_bytes(tf.extractfile(member).read())
                    os.replace(tmp_db, db_path)
                elif member.name.startswith("uploads/"):
                    fname = Path(member.name).name
                    if not fname or fname in (".", ".."):
                        continue
                    dest = (staging_uploads / fname).resolve()
                    if dest.parent != staging_uploads.resolve():
                        raise ValueError("Path traversal detected in backup archive.")
                    dest.write_bytes(tf.extractfile(member).read())

        for existing in uploads_dir.iterdir():
            if existing.is_file():
                existing.unlink()
        for restored_file in staging_uploads.iterdir():
            shutil.move(str(restored_file), str(uploads_dir / restored_file.name))
    finally:
        if staging_uploads.exists():
            shutil.rmtree(staging_uploads, ignore_errors=True)

    return {**summary, "restored": True}


def list_backups(backups_dir: Path) -> list[dict[str, Any]]:
    if not backups_dir.exists():
        return []
    items: list[dict[str, Any]] = []
    for path in sorted(backups_dir.glob("*.pgbak"), reverse=True):
        stat = path.stat()
        items.append(
            {
                "filename": path.name,
                "size_bytes": stat.st_size,
                "modified_at": datetime.fromtimestamp(stat.st_mtime, tz=timezone.utc).isoformat(),
            }
        )
    return items


def main_cli() -> None:
    import config

    parser = argparse.ArgumentParser(description="Patchgoose encrypted backup and recovery tool")
    parser.add_argument("--create", metavar="LABEL", nargs="?", const="scheduled", help="Create encrypted backup")
    parser.add_argument("--verify", metavar="FILENAME", help="Verify backup integrity")
    parser.add_argument("--restore", metavar="FILENAME", help="Restore database and uploads from backup")
    args = parser.parse_args()

    settings = config.get_settings()
    base_dir = Path(__file__).resolve().parent
    backups_dir = base_dir / "backups"
    uploads_dir = base_dir / "uploads"
    db_path = Path(settings.db_path)

    if args.create:
        out = create_backup(
            db_path=db_path,
            uploads_dir=uploads_dir,
            backups_dir=backups_dir,
            encryption_key=settings.backup_encryption_key,
            label=args.create,
        )
        print(f"Created backup: {out}")
    elif args.verify:
        result = verify_backup(backups_dir / Path(args.verify).name, settings.backup_encryption_key)
        print(json.dumps(result, indent=2))
    elif args.restore:
        result = restore_backup(
            backup_path=backups_dir / Path(args.restore).name,
            db_path=db_path,
            uploads_dir=uploads_dir,
            encryption_key=settings.backup_encryption_key,
        )
        print(json.dumps(result, indent=2))
    else:
        parser.print_help()


if __name__ == "__main__":
    main_cli()
