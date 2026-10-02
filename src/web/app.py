"""
app.py - FastAPI web server for the Digital Image Forensics Studio.
Manages user image uploads, stores files and script outputs strictly in temporary
session folders (forensics_temp/<session_id>/), and executes analysis without pulling
from any sample directory.
"""

import json
import os
import shutil
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

try:
    from src.web.services.forensic_runner import runner_manager
    from src.web.services.inspector_service import inspect_file
except ImportError:
    from web.services.forensic_runner import runner_manager
    from web.services.inspector_service import inspect_file

HERE = Path(__file__).resolve().parent
PROJECT_ROOT = HERE.parents[1]
STATIC_DIR = HERE / "static"
TEMP_ROOT = PROJECT_ROOT / "forensics_temp"

TEMP_ROOT.mkdir(parents=True, exist_ok=True)

app = FastAPI(
    title="Digital Image Forensics Studio",
    description="Local web platform for comprehensive digital image forensics analysis.",
    version="1.0.0",
)

# Enable CORS for local development
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Mount static asset folders
app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")
app.mount("/temp_files", StaticFiles(directory=str(TEMP_ROOT)), name="temp_files")


# Security headers middleware
@app.middleware("http")
async def add_security_headers(request, call_next):
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "SAMEORIGIN"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    return response


# --------------------------------------------------------------------------- #
# Request Models
# --------------------------------------------------------------------------- #

class AnalyzeRequest(BaseModel):
    image_path: str
    session_id: Optional[str] = None
    module: str = "all"  # "all" or specific module key
    options: Optional[Dict[str, Any]] = None


# --------------------------------------------------------------------------- #
# UI & Endpoints
# --------------------------------------------------------------------------- #

@app.get("/")
async def index():
    """Serve the single-page forensic analyst dashboard."""
    index_html = STATIC_DIR / "index.html"
    if not index_html.is_file():
        raise HTTPException(status_code=404, detail="index.html not found")
    return FileResponse(str(index_html))


@app.post("/api/upload")
async def upload_image(
    file: Optional[UploadFile] = File(None),
    files: Optional[List[UploadFile]] = File(None),
    session_id: Optional[str] = Form(None),
    role: Optional[str] = Form("suspect"),
    compare_file: Optional[UploadFile] = File(None),
    ref_files: Optional[List[UploadFile]] = File(None),
):
    """
    Handle user image upload into session temporary directory: forensics_temp/<session_id>/
    Supports multiple roles: suspect (target), compare (secondary for homography), and prnu (reference frames).
    """
    # Sanitize or generate session_id
    if session_id:
        clean_sid = "".join(c for c in session_id if c.isalnum() or c in ("-", "_"))[:16]
        if clean_sid and (TEMP_ROOT / clean_sid).is_dir():
            session_id = clean_sid
        elif clean_sid:
            session_id = clean_sid
        else:
            session_id = str(uuid.uuid4())[:8]
    else:
        session_id = str(uuid.uuid4())[:8]

    session_dir = TEMP_ROOT / session_id
    upload_dir = session_dir / "upload"
    upload_dir.mkdir(parents=True, exist_ok=True)
    ref_dir = session_dir / "references"
    ref_dir.mkdir(parents=True, exist_ok=True)

    uploaded_items = []
    primary_item = None

    # Collect incoming files
    incoming = []
    if file and file.filename:
        incoming.append((file, role or "suspect"))
    if files:
        for f in files:
            if f and f.filename:
                incoming.append((f, role or "suspect"))

    for f_obj, f_role in incoming:
        safe_filename = Path(f_obj.filename).name or "upload.jpg"
        if f_role == "compare":
            dest_file = ref_dir / f"compare_{safe_filename}"
            rel_url = f"/temp_files/{session_id}/references/compare_{safe_filename}"
        elif f_role == "prnu":
            dest_file = ref_dir / safe_filename
            rel_url = f"/temp_files/{session_id}/references/{safe_filename}"
        else:
            dest_file = upload_dir / safe_filename
            rel_url = f"/temp_files/{session_id}/upload/{safe_filename}"

        with open(dest_file, "wb") as buffer:
            shutil.copyfileobj(f_obj.file, buffer)

        inspection = inspect_file(dest_file)
        item_data = {
            "session_id": session_id,
            "filename": safe_filename,
            "image_path": str(dest_file.resolve()),
            "image_url": rel_url,
            "role": f_role,
            "inspection": inspection,
        }
        uploaded_items.append(item_data)
        if primary_item is None:
            primary_item = item_data

    # Optional compare_file passed directly in single multi-part form
    compare_path = None
    if compare_file and compare_file.filename:
        safe_compare_name = Path(compare_file.filename).name
        compare_dest = ref_dir / f"compare_{safe_compare_name}"
        with open(compare_dest, "wb") as buffer:
            shutil.copyfileobj(compare_file.file, buffer)
        compare_path = str(compare_dest.resolve())
        compare_item = {
            "session_id": session_id,
            "filename": safe_compare_name,
            "image_path": compare_path,
            "image_url": f"/temp_files/{session_id}/references/compare_{safe_compare_name}",
            "role": "compare",
            "inspection": inspect_file(compare_dest),
        }
        uploaded_items.append(compare_item)

    # Optional ref_files passed directly in single multi-part form
    ref_paths = []
    if ref_files:
        for rf in ref_files:
            if rf and rf.filename:
                safe_rf_name = Path(rf.filename).name
                rf_dest = ref_dir / safe_rf_name
                with open(rf_dest, "wb") as buffer:
                    shutil.copyfileobj(rf.file, buffer)
                ref_paths.append(str(rf_dest.resolve()))
                ref_item = {
                    "session_id": session_id,
                    "filename": safe_rf_name,
                    "image_path": str(rf_dest.resolve()),
                    "image_url": f"/temp_files/{session_id}/references/{safe_rf_name}",
                    "role": "prnu",
                    "inspection": inspect_file(rf_dest),
                }
                uploaded_items.append(ref_item)

    if not primary_item and uploaded_items:
        primary_item = uploaded_items[0]

    if not primary_item:
        raise HTTPException(status_code=400, detail="No valid file uploaded")

    return {
        "session_id": session_id,
        "filename": primary_item["filename"],
        "image_path": primary_item["image_path"],
        "image_url": primary_item["image_url"],
        "role": primary_item["role"],
        "compare_path": compare_path,
        "reference_paths": ref_paths,
        "inspection": primary_item["inspection"],
        "items": uploaded_items,
    }


@app.get("/api/session/{session_id}/images")
async def get_session_images(session_id: str):
    """List all uploaded images and references currently stored in the session directory."""
    clean_sid = "".join(c for c in session_id if c.isalnum() or c in ("-", "_"))[:16]
    session_dir = TEMP_ROOT / clean_sid
    if not session_dir.is_dir():
        raise HTTPException(status_code=404, detail="Session directory not found")

    images = []
    upload_dir = session_dir / "upload"
    if upload_dir.is_dir():
        for f in sorted(upload_dir.iterdir()):
            if f.is_file():
                images.append({
                    "session_id": clean_sid,
                    "filename": f.name,
                    "image_path": str(f.resolve()),
                    "image_url": f"/temp_files/{clean_sid}/upload/{f.name}",
                    "role": "suspect",
                    "inspection": inspect_file(f),
                })

    ref_dir = session_dir / "references"
    if ref_dir.is_dir():
        for f in sorted(ref_dir.iterdir()):
            if f.is_file():
                role = "compare" if f.name.startswith("compare_") else "prnu"
                clean_name = f.name[8:] if f.name.startswith("compare_") else f.name
                images.append({
                    "session_id": clean_sid,
                    "filename": clean_name,
                    "image_path": str(f.resolve()),
                    "image_url": f"/temp_files/{clean_sid}/references/{f.name}",
                    "role": role,
                    "inspection": inspect_file(f),
                })

    return {"session_id": clean_sid, "images": images}


@app.post("/api/analyze")
async def trigger_analysis(req: AnalyzeRequest):
    """Trigger forensic analysis, writing outputs directly into the session temp directory."""
    img_path = Path(req.image_path).resolve()
    if not img_path.is_file():
        raise HTTPException(status_code=400, detail="Specified image path does not exist")

    # Security check: Ensure file path is strictly within project workspace or temp root
    try:
        if not (img_path.is_relative_to(TEMP_ROOT) or img_path.is_relative_to(PROJECT_ROOT)):
            raise HTTPException(status_code=403, detail="Access denied: path outside workspace")
    except ValueError:
        raise HTTPException(status_code=403, detail="Access denied: invalid path")

    opts = req.options or {}
    session_id = req.session_id

    # If session_id not passed, extract from parent dir path if within forensics_temp
    if not session_id and "forensics_temp" in str(img_path):
        parts = img_path.parts
        if "forensics_temp" in parts:
            idx = parts.index("forensics_temp")
            if len(parts) > idx + 1:
                session_id = parts[idx + 1]

    task_id = runner_manager.create_task(img_path, opts, session_id=session_id)

    if req.module == "all":
        runner_manager.start_full_analysis(task_id)
    else:
        runner_manager.start_single_analysis(task_id, req.module)

    return {
        "task_id": task_id,
        "session_id": session_id or task_id,
        "status": "queued",
        "message": f"Analysis task {task_id} initiated.",
    }


@app.get("/api/analysis/{task_id}/status")
async def get_analysis_status(task_id: str):
    """Poll analysis status and live progress."""
    task = runner_manager.get_task(task_id)
    if not task:
        raise HTTPException(status_code=404, detail="Analysis task not found")

    return {
        "task_id": task_id,
        "session_id": task.get("session_id"),
        "status": task["status"],
        "progress_pct": task["progress_pct"],
        "current_step": task["current_step"],
        "elapsed_seconds": task["elapsed_seconds"],
        "analyses": task["analyses"],
        "error": task.get("error"),
    }


@app.get("/api/analysis/{task_id}/results")
async def get_analysis_results(task_id: str):
    """Retrieve complete results, summary markdown, contact sheet, and evidence."""
    task = runner_manager.get_task(task_id)
    if not task:
        raise HTTPException(status_code=404, detail="Analysis task not found")

    if task["status"] not in ("completed", "failed"):
        return {
            "task_id": task_id,
            "session_id": task.get("session_id"),
            "status": task["status"],
            "progress_pct": task["progress_pct"],
            "message": "Analysis still in progress.",
        }

    return {
        "task_id": task_id,
        "session_id": task.get("session_id"),
        "status": task["status"],
        "image_name": task["image_name"],
        "elapsed_seconds": task["elapsed_seconds"],
        "analyses": task["analyses"],
        "contact_sheet": task.get("contact_sheet"),
        "summary_md": task.get("summary_md"),
        "report": task.get("report"),
    }


@app.get("/api/health")
async def health_check():
    """Health check verifying environment and dependencies."""
    import cv2
    import numpy as np

    exiftool = shutil.which("exiftool")
    return {
        "status": "ok",
        "opencv_version": cv2.__version__,
        "numpy_version": np.__version__,
        "exiftool_available": bool(exiftool),
        "exiftool_path": exiftool,
        "temp_directory": str(TEMP_ROOT),
    }
