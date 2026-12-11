"""Create a traceable labeled manifest of photographic inputs for the spatial matcher."""
import argparse
import base64
import hashlib
import io
import json
from pathlib import Path
from urllib.request import urlopen

from PIL import Image, __version__ as pillow_version, features

BASE = "https://raw.githubusercontent.com/scikit-image/scikit-image/v0.25.2/skimage/data/"
PHOTOS = {
    "astronaut.png": "88431cd9653ccd539741b555fb0a46b61558b301d4110412b5bc28b5e3ea6cb5",
    "coffee.png": "cc02f8ca188b167c775a7101b5d767d1e71792cf762c33d6fa15a4599b5a8de7",
    "rocket.jpg": "c2dd0de7c538df8d111e479619b129464d0269d0ae5fd18ca91d33a7fdfea95c",
}


def encode(raw):
    return base64.b64encode(raw).decode("ascii")


def jpeg_export(image):
    stream = io.BytesIO()
    image.save(stream, "JPEG", quality=80, subsampling=2)
    return Image.open(io.BytesIO(stream.getvalue())).convert("RGB")


def clone(image, size, rotation=False):
    # Fixed geometry across sources, picked before running the detector.
    x, y = 84, 105
    tx, ty = image.width - 147, image.height - 132
    patch = image.crop((x, y, x + size, y + size))
    if rotation:
        patch = patch.transpose(Image.Transpose.ROTATE_90)
    edited = image.copy()
    edited.paste(patch, (tx, ty))
    mask = Image.new("L", image.size)
    mask.paste(1, (x, y, x + size, y + size))
    mask.paste(1, (tx, ty, tx + size, ty + size))
    return edited, mask, {"source_xy": [x, y], "target_xy": [tx, ty],
                          "size": size, "rotation_degrees_ccw": 90 if rotation else 0}


def samples(cache):
    for filename, digest in PHOTOS.items():
        url = BASE + filename
        path = cache / filename
        if path.exists():
            raw = path.read_bytes()
        else:
            with urlopen(url, timeout=30) as response:
                raw = response.read(2 * 1024 * 1024 + 1)
        if hashlib.sha256(raw).hexdigest() != digest:
            raise ValueError(f"Unexpected source bytes for {filename}")
        if not path.exists():
            path.write_bytes(raw)
        original = Image.open(io.BytesIO(raw)).convert("RGB")
        cases = [
            ("published photo", original, None, {}),
            ("benign JPEG export", jpeg_export(original), None, {"jpeg_quality": 80, "subsampling": "4:2:0"}),
            ("benign crop", original.crop((13, 17, original.width - 11, original.height - 19)), None,
             {"crop_ltrb": [13, 17, original.width - 11, original.height - 19]}),
        ]
        for size, rotation in [(80, False), (24, False), (80, True)]:
            edited, mask, geometry = clone(original, size, rotation)
            name = f"{'rotated' if rotation else 'translated'} {size}px clone"
            cases.append((name, edited, mask, geometry))
            if size == 80 and not rotation:
                cases.append(("translated 80px clone, JPEG export", jpeg_export(edited), mask,
                              {**geometry, "jpeg_quality": 80, "subsampling": "4:2:0"}))
        for name, image, truth, operation in cases:
            yield {"source": url, "source_sha256": digest, "name": name,
                   "width": image.width, "height": image.height, "operation": operation,
                   "rgba": encode(image.convert("RGBA").tobytes()),
                   "truth": encode(truth.tobytes()) if truth else None}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("cache", type=Path, help="Directory for verified source photographs")
    parser.add_argument("output", type=Path, help="Path for the generated JSON manifest")
    args = parser.parse_args()
    args.cache.mkdir(parents=True, exist_ok=True)
    manifest = {"preparation": {"pillow": pillow_version, "jpeg": features.version_codec("jpg"),
                                "libjpeg_turbo": features.version_feature("libjpeg_turbo")},
                "samples": list(samples(args.cache))}
    with args.output.open("w") as output:
        json.dump(manifest, output, separators=(",", ":"))
