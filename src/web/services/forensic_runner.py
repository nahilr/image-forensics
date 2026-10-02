"""
forensic_runner.py - Asynchronous task executor wrapping the 6 forensic analysis
scripts and run_all.py. Stores analysis outputs directly inside the user's session
temporary folder (forensics_temp/<session_id>/analysis/) and streams progress.
"""

import asyncio
import json
import os
import shutil
import subprocess
import sys
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

HERE = Path(__file__).resolve().parent
PROJECT_ROOT = HERE.parents[2]
SCRIPTS_DIR = PROJECT_ROOT / "src" / "scripts"
TEMP_ROOT = PROJECT_ROOT / "forensics_temp"

MODULES = [
    ("metadata",   "01_metadata_analysis.py",   "Metadata Analysis",     "thumbnail_vs_pixels.png"),
    ("ela",        "02_error_level_analysis.py", "Error Level Analysis",   "ela_anomaly_regions.png"),
    ("statistical", "03_statistical_analysis.py", "Statistical Analysis",  "fft_spectrum.png"),
    ("keypoint",   "04_keypoint_matching.py",   "Keypoint Matching",     "copymove_matches.png"),
    ("prnu",       "05_prnu_detection.py",      "PRNU Noise Detection",  "prnu_region_marked.png"),
    ("shadow",     "06_shadow_analysis.py",     "Shadow & Solar",        "shadow_rose_plot.png"),
]

POSITIVE_VERDICTS = {
    "SHADOWS_CONFLICT", "SPLICED", "COPY_MOVE_DETECTED", "TAMPERED",
    "STATISTICAL_ANOMALY", "LOCALIZED_ANOMALY"
}


class ForensicTaskManager:
    def __init__(self, max_workers: int = 2):
        self.executor = ThreadPoolExecutor(max_workers=max_workers)
        self.tasks: Dict[str, Dict[str, Any]] = {}
        self.lock = threading.Lock()
        TEMP_ROOT.mkdir(parents=True, exist_ok=True)

    def create_task(
        self,
        image_path: Path,
        options: Optional[Dict[str, Any]] = None,
        session_id: Optional[str] = None
    ) -> str:
        """Initialize and register a new analysis task inside session temp folder."""
        task_id = str(uuid.uuid4())[:8]
        if not session_id:
            session_id = task_id

        # Analysis outputs stored in forensics_temp/<session_id>/analysis/
        session_dir = TEMP_ROOT / session_id
        out_dir = session_dir / "analysis"
        out_dir.mkdir(parents=True, exist_ok=True)

        task_state = {
            "task_id": task_id,
            "session_id": session_id,
            "image_path": str(image_path),
            "image_name": image_path.name,
            "out_dir": str(out_dir),
            "status": "queued",
            "progress_pct": 0,
            "current_step": "Waiting in queue...",
            "started_at": datetime.now().isoformat(timespec="seconds"),
            "finished_at": None,
            "elapsed_seconds": 0.0,
            "options": options or {},
            "analyses": {},
            "contact_sheet": None,
            "report": None,
            "summary_md": None,
            "error": None,
        }

        with self.lock:
            self.tasks[task_id] = task_state

        return task_id

    def get_task(self, task_id: str) -> Optional[Dict[str, Any]]:
        with self.lock:
            return self.tasks.get(task_id)

    def start_full_analysis(self, task_id: str):
        """Submit full pipeline to thread pool."""
        self.executor.submit(self._run_full_analysis_worker, task_id)

    def start_single_analysis(self, task_id: str, module_key: str):
        """Submit single module analysis to thread pool."""
        self.executor.submit(self._run_single_module_worker, task_id, module_key)

    def _update_task(self, task_id: str, **kwargs):
        with self.lock:
            if task_id in self.tasks:
                self.tasks[task_id].update(kwargs)

    def _run_full_analysis_worker(self, task_id: str):
        task = self.get_task(task_id)
        if not task:
            return

        t0 = time.time()
        self._update_task(task_id, status="running", current_step="Starting forensic suite...")

        image_path = Path(task["image_path"])
        out_dir = Path(task["out_dir"])
        session_id = task["session_id"]
        session_dir = TEMP_ROOT / session_id if session_id else None
        opts = task.get("options", {})
        total_modules = len(MODULES)
        completed_count = 0

        for idx, (key, script_name, label, proof_file) in enumerate(MODULES):
            self._update_task(
                task_id,
                current_step=f"Running {label} ({idx + 1}/{total_modules})...",
                progress_pct=int((idx / total_modules) * 90),
            )

            # Auto-detect references if not provided in options
            ref_dir = session_dir / "references" if session_dir else None
            auto_compare = None
            auto_prnu_refs = []
            if ref_dir and ref_dir.is_dir():
                for f in ref_dir.iterdir():
                    if f.is_file():
                        if f.name.startswith("compare_"):
                            auto_compare = str(f.resolve())
                        else:
                            auto_prnu_refs.append(str(f.resolve()))

            extra_args = []
            if key == "prnu":
                refs = opts.get("reference") or auto_prnu_refs
                if refs:
                    if isinstance(refs, list):
                        extra_args += ["--reference"] + [str(r) for r in refs]
                    else:
                        extra_args += ["--reference", str(refs)]

            if key == "keypoint":
                cmp = opts.get("compare") or auto_compare
                if cmp:
                    extra_args += ["--compare", str(cmp)]

            if key == "shadow":
                if opts.get("tz_offset") is not None:
                    extra_args += ["--tz-offset", str(opts["tz_offset"])]
                if opts.get("pairs"):
                    extra_args += ["--pairs", str(opts["pairs"])]

            script_path = SCRIPTS_DIR / script_name
            cmd = [sys.executable, str(script_path), str(image_path), "--out", str(out_dir), "--json"] + extra_args

            t_step0 = time.time()
            try:
                p = subprocess.run(cmd, capture_output=True, text=True, timeout=600)
                dt = time.time() - t_step0
            except subprocess.TimeoutExpired:
                dt = time.time() - t_step0
                p = None

            # Look for verdict.json
            stem = image_path.stem
            vj_path = out_dir / stem / key / "verdict.json"
            verdict_data = None
            if vj_path.is_file():
                try:
                    verdict_data = json.loads(vj_path.read_text(encoding="utf-8"))
                except Exception:
                    pass

            # Gather generated evidence images for this key
            evidence_files = []
            key_dir = out_dir / stem / key
            if key_dir.is_dir():
                for f in key_dir.iterdir():
                    if f.suffix.lower() in {".png", ".jpg", ".jpeg"}:
                        evidence_files.append({
                            "name": f.name,
                            "rel_path": f"{stem}/{key}/{f.name}",
                            "url": f"/temp_files/{session_id}/analysis/{stem}/{key}/{f.name}",
                        })

            analysis_entry = {
                "key": key,
                "label": label,
                "verdict": verdict_data.get("verdict", "ERROR" if p is None else "?") if verdict_data else "INCONCLUSIVE",
                "confidence": verdict_data.get("confidence", "low") if verdict_data else "low",
                "findings": verdict_data.get("findings", []) if verdict_data else [],
                "limitations": verdict_data.get("limitations", []) if verdict_data else [],
                "evidence_files": evidence_files,
                "seconds": round(dt, 2),
                "is_positive": (verdict_data.get("verdict") in POSITIVE_VERDICTS) if verdict_data else False,
            }

            with self.lock:
                self.tasks[task_id]["analyses"][key] = analysis_entry

            completed_count += 1

        # Generate contact sheet
        self._update_task(task_id, current_step="Generating contact sheet and case report...", progress_pct=95)
        contact_sheet_path = self._generate_contact_sheet(image_path, out_dir)

        # Build consolidated report
        total_time = round(time.time() - t0, 1)
        summary_md, report_json = self._build_reports(task_id, total_time, contact_sheet_path)

        contact_url = f"/temp_files/{session_id}/analysis/proof_contact_sheet.png" if contact_sheet_path else None

        self._update_task(
            task_id,
            status="completed",
            progress_pct=100,
            current_step="Analysis completed.",
            finished_at=datetime.now().isoformat(timespec="seconds"),
            elapsed_seconds=total_time,
            contact_sheet=contact_url,
            summary_md=summary_md,
            report=report_json,
        )

    def _run_single_module_worker(self, task_id: str, module_key: str):
        task = self.get_task(task_id)
        if not task:
            return

        t0 = time.time()
        matching = [m for m in MODULES if m[0] == module_key]
        if not matching:
            self._update_task(task_id, status="failed", error=f"Unknown module {module_key}")
            return

        key, script_name, label, proof_file = matching[0]
        self._update_task(task_id, status="running", current_step=f"Running {label}...", progress_pct=30)

        image_path = Path(task["image_path"])
        out_dir = Path(task["out_dir"])
        session_id = task["session_id"]
        session_dir = TEMP_ROOT / session_id if session_id else None
        opts = task.get("options", {})

        try:
            # Auto-detect references if not provided in options
            ref_dir = session_dir / "references" if session_dir else None
            auto_compare = None
            auto_prnu_refs = []
            if ref_dir and ref_dir.is_dir():
                for f in ref_dir.iterdir():
                    if f.is_file():
                        if f.name.startswith("compare_"):
                            auto_compare = str(f.resolve())
                        else:
                            auto_prnu_refs.append(str(f.resolve()))

            extra_args = []
            if key == "prnu":
                refs = opts.get("reference") or auto_prnu_refs
                if refs:
                    if isinstance(refs, list):
                        extra_args += ["--reference"] + [str(r) for r in refs]
                    else:
                        extra_args += ["--reference", str(refs)]

            if key == "keypoint":
                cmp = opts.get("compare") or auto_compare
                if cmp:
                    extra_args += ["--compare", str(cmp)]

            if key == "shadow":
                if opts.get("tz_offset") is not None:
                    extra_args += ["--tz-offset", str(opts["tz_offset"])]
                if opts.get("pairs"):
                    extra_args += ["--pairs", str(opts["pairs"])]

            script_path = SCRIPTS_DIR / script_name
            cmd = [sys.executable, str(script_path), str(image_path), "--out", str(out_dir), "--json"] + extra_args

            try:
                p = subprocess.run(cmd, capture_output=True, text=True, timeout=600)
                dt = time.time() - t0
            except subprocess.TimeoutExpired:
                dt = time.time() - t0
                p = None

            stem = image_path.stem
            vj_path = out_dir / stem / key / "verdict.json"
            verdict_data = None
            if vj_path.is_file():
                try:
                    verdict_data = json.loads(vj_path.read_text(encoding="utf-8"))
                except Exception:
                    pass

            evidence_files = []
            key_dir = out_dir / stem / key
            if key_dir.is_dir():
                for f in key_dir.iterdir():
                    if f.suffix.lower() in {".png", ".jpg", ".jpeg"}:
                        evidence_files.append({
                            "name": f.name,
                            "rel_path": f"{stem}/{key}/{f.name}",
                            "url": f"/temp_files/{session_id}/analysis/{stem}/{key}/{f.name}",
                        })

            analysis_entry = {
                "key": key,
                "label": label,
                "verdict": verdict_data.get("verdict", "ERROR" if p is None else "?") if verdict_data else "INCONCLUSIVE",
                "confidence": verdict_data.get("confidence", "low") if verdict_data else "low",
                "findings": verdict_data.get("findings", []) if verdict_data else [],
                "limitations": verdict_data.get("limitations", []) if verdict_data else [],
                "evidence_files": evidence_files,
                "seconds": round(dt, 2),
                "is_positive": (verdict_data.get("verdict") in POSITIVE_VERDICTS) if verdict_data else False,
            }

            with self.lock:
                self.tasks[task_id]["analyses"][key] = analysis_entry

            total_time = round(time.time() - t0, 1)
            self._update_task(
                task_id,
                status="completed",
                progress_pct=100,
                current_step="Analysis completed.",
                finished_at=datetime.now().isoformat(timespec="seconds"),
                elapsed_seconds=total_time,
            )
        except Exception as ex:
            self._update_task(
                task_id,
                status="failed",
                error=str(ex),
                current_step=f"Failed: {ex}",
                finished_at=datetime.now().isoformat(timespec="seconds"),
            )

    def _generate_contact_sheet(self, image_path: Path, out_dir: Path, cell: int = 320) -> Optional[Path]:
        """Create proof contact sheet combining principal visual proofs."""
        stem = image_path.stem
        tiles = []

        import cv2
        import numpy as np

        for key, _s, label, proof in MODULES:
            if not proof:
                continue
            cand = list((out_dir / stem / key).glob(proof))
            if not cand and key == "shadow":
                cand = list((out_dir / stem / key).glob("shadow_convergence.png"))
            if not cand:
                cand = list((out_dir / stem / key).glob("*.png"))

            if cand and cand[0].is_file():
                im = cv2.imread(str(cand[0]))
                if im is not None:
                    h, w = im.shape[:2]
                    sc = cell / max(h, w)
                    resized = cv2.resize(im, (max(1, int(w * sc)), max(1, int(h * sc))))
                    canvas = np.full((cell, cell, 3), 24, np.uint8)
                    oy = (cell - resized.shape[0]) // 2
                    ox = (cell - resized.shape[1]) // 2
                    canvas[oy:oy + resized.shape[0], ox:ox + resized.shape[1]] = resized
                    cv2.putText(canvas, label, (8, 22), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (0, 255, 255), 1)
                    tiles.append(canvas)

        if not tiles:
            return None

        cols = 3
        rows = []
        for i in range(0, len(tiles), cols):
            row_tiles = tiles[i:i + cols]
            while len(row_tiles) < cols:
                row_tiles.append(np.full((cell, cell, 3), 24, np.uint8))
            rows.append(np.hstack(row_tiles))

        sheet = np.vstack(rows)
        dest = out_dir / "proof_contact_sheet.png"
        cv2.imwrite(str(dest), sheet)
        return dest

    def _build_reports(self, task_id: str, total_time: float, contact_sheet_path: Optional[Path]) -> Tuple[str, Dict[str, Any]]:
        task = self.tasks[task_id]
        analyses = task.get("analyses", {})
        image_name = task.get("image_name", "image")

        positives = []
        for k, v in analyses.items():
            if v.get("is_positive"):
                positives.append(f"{v['label']}: {v['verdict']}")

        report = {
            "task_id": task_id,
            "session_id": task.get("session_id"),
            "image": image_name,
            "started": task["started_at"],
            "finished": datetime.now().isoformat(timespec="seconds"),
            "elapsed_seconds": total_time,
            "positive_findings": positives,
            "analyses": analyses,
            "contact_sheet": str(contact_sheet_path) if contact_sheet_path else None,
        }

        # Write report.json
        out_dir = Path(task["out_dir"])
        (out_dir / "report.json").write_text(json.dumps(report, indent=2, default=str), encoding="utf-8")

        # Build markdown summary
        md_lines = [
            f"# Digital Image Forensics Report - {image_name}",
            f"- **Task ID**: `{task_id}`",
            f"- **Session ID**: `{task.get('session_id')}`",
            f"- **Execution Time**: {total_time}s",
            f"- **Analyses Completed**: {len(analyses)}/{len(MODULES)}",
            "",
            "## Summary Matrix",
            "| Technique | Verdict | Confidence | Duration |",
            "|---|---|---|---|",
        ]
        for key, _s, label, _p in MODULES:
            a = analyses.get(key)
            if a:
                flag = f"**{a['verdict']}** (Tamper Detected)" if a["is_positive"] else a["verdict"]
                md_lines.append(f"| {label} | {flag} | {a['confidence']} | {a['seconds']}s |")

        md_lines.append("")
        md_lines.append("## Detailed Findings")
        for key, _s, label, _p in MODULES:
            a = analyses.get(key)
            if a:
                md_lines.append(f"### {label} - `{a['verdict']}`")
                for f in a.get("findings", []):
                    md_lines.append(f"- {f}")
                if a.get("limitations"):
                    md_lines.append("#### Limitations:")
                    for lim in a["limitations"]:
                        md_lines.append(f"> {lim}")
                md_lines.append("")

        summary_md = "\n".join(md_lines)
        (out_dir / "summary.md").write_text(summary_md, encoding="utf-8")

        return summary_md, report


runner_manager = ForensicTaskManager()
