#!/usr/bin/env python3
"""
run_server.py - Digital Image Forensics Studio Launcher.
Validates dependencies and starts the local FastAPI web server on localhost.
"""

import argparse
import os
import shutil
import sys
from pathlib import Path

# Add project root and src to sys.path
ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "src"))


def check_dependencies():
    """Verify that required Python packages and system binaries are present."""
    missing = []
    try:
        import cv2
    except ImportError:
        missing.append("opencv-python (cv2)")

    try:
        import numpy
    except ImportError:
        missing.append("numpy")

    try:
        import fastapi
    except ImportError:
        missing.append("fastapi")

    try:
        import uvicorn
    except ImportError:
        missing.append("uvicorn")

    if missing:
        print("[!] ERROR: Missing required Python packages:")
        for m in missing:
            print(f"    - {m}")
        sys.exit(1)

    exiftool = shutil.which("exiftool")
    if not exiftool:
        print("[*] WARNING: 'exiftool' not found on PATH. Metadata extraction will be limited.")


def print_banner(host: str, port: int):
    """Print console launch banner."""
    print("=" * 68)
    print("         DIGITAL IMAGE FORENSICS STUDIO  |  v1.0")
    print("=" * 68)
    print("  Techniques Integrated:")
    print("    [1] Metadata & ExifTool Provenance   [4] SIFT Copy-Move Detection")
    print("    [2] Multi-scale Error Level (ELA)    [5] PRNU Sensor Noise")
    print("    [3] Statistical & 2D FFT Frequency   [6] NOAA Shadow & Solar Position")
    print("  Interactive Client Suite (29a.ch Style):")
    print("    - Forensic Magnifier (HistEq, AutoContrast, Laplacian Edges)")
    print("    - Interactive Level Sweep (Mouse-wheel Luminance Slicer)")
    print("    - Surface Normal Luminance Gradient Map")
    print("    - Separable Median Noise Extractor")
    print("    - Real-Time JPEG Recompression ELA & Split Curtain Slider")
    print("-" * 68)
    print(f"  -> Local Web Server : http://{host}:{port}")
    print(f"  -> API Documentation: http://{host}:{port}/docs")
    print("=" * 68)
    print("  Press Ctrl+C to stop the server.\n")


def main():
    parser = argparse.ArgumentParser(description="Start Image Forensics Web Server")
    parser.add_argument("--host", default="127.0.0.1", help="Host interface to bind (default: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8000, help="Port to bind (default: 8000)")
    parser.add_argument("--reload", action="store_true", help="Enable auto-reload on code change")
    args = parser.parse_args()

    check_dependencies()
    print_banner(args.host, args.port)

    import uvicorn
    uvicorn.run("src.web.app:app", host=args.host, port=args.port, reload=args.reload)


if __name__ == "__main__":
    main()
