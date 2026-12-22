export const PRACTICE_WIDTH = 800;
export const PRACTICE_HEIGHT = 600;

export const PRACTICE_EDITS = {
  cloneSource: { x: 168, y: 404, width: 96, height: 84 },
  cloneDest: { x: 520, y: 416 },
  spliceObject: { cx: 618, cy: 186, r: 24 },
};

export const PRACTICE_SUMMARY =
  "Loaded offline practice pair (1 cloned terrain patch, 1 inserted bright marker, re-encoded at Q84 vs Q95). Open Pairwise matching → Difference to inspect.";

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeCanvas(width, height) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function drawCrater(ctx, cx, cy, rx, ry, sunSide = -1) {
  // Outer rim highlight.
  ctx.save();
  ctx.beginPath();
  ctx.ellipse(cx + sunSide * 3, cy - 2, rx * 1.08, ry * 1.08, 0, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(218, 222, 228, 0.34)";
  ctx.fill();

  // Inner bowl shadow.
  const grad = ctx.createRadialGradient(cx - sunSide * rx * 0.25, cy - ry * 0.25, rx * 0.1, cx, cy, rx);
  grad.addColorStop(0, "rgba(26, 28, 34, 0.78)");
  grad.addColorStop(0.65, "rgba(58, 62, 70, 0.52)");
  grad.addColorStop(1, "rgba(128, 132, 140, 0.08)");
  ctx.beginPath();
  ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.restore();
}

function renderBaseScene(ctx, width, height) {
  const rng = mulberry32(19681224);

  // Space backdrop.
  const sky = ctx.createLinearGradient(0, 0, 0, height * 0.62);
  sky.addColorStop(0, "#04060b");
  sky.addColorStop(1, "#0b111d");
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, width, height);

  // Stars.
  for (let i = 0; i < 160; i++) {
    const x = rng() * width;
    const y = rng() * (height * 0.56);
    const radius = rng() < 0.12 ? 1.5 : 0.85;
    const alpha = 0.25 + rng() * 0.65;
    ctx.fillStyle = `rgba(235, 242, 255, ${alpha.toFixed(2)})`;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
  }

  // Rising blue planet.
  const px = width * 0.48;
  const py = height * 0.29;
  const pr = 98;
  ctx.save();
  ctx.beginPath();
  ctx.arc(px, py, pr, 0, Math.PI * 2);
  ctx.clip();

  const ocean = ctx.createRadialGradient(px - 34, py - 30, 12, px, py, pr);
  ocean.addColorStop(0, "#66b2ff");
  ocean.addColorStop(0.55, "#1f62b5");
  ocean.addColorStop(1, "#071a38");
  ctx.fillStyle = ocean;
  ctx.fillRect(px - pr, py - pr, pr * 2, pr * 2);

  // Landmass & clouds.
  ctx.fillStyle = "rgba(186, 152, 108, 0.72)";
  ctx.beginPath();
  ctx.ellipse(px - 18, py - 10, 46, 22, -0.35, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(px + 26, py + 12, 34, 18, 0.25, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = "rgba(244, 249, 255, 0.68)";
  for (let i = 0; i < 16; i++) {
    ctx.beginPath();
    ctx.ellipse(
      px + (rng() - 0.5) * pr * 1.4,
      py + (rng() - 0.5) * pr * 1.3,
      14 + rng() * 34,
      4 + rng() * 9,
      (rng() - 0.5) * 0.5,
      0,
      Math.PI * 2,
    );
    ctx.fill();
  }

  // Terminator shadow.
  const shadow = ctx.createRadialGradient(px - 42, py - 38, pr * 0.35, px + 18, py + 18, pr * 1.15);
  shadow.addColorStop(0, "rgba(0,0,0,0)");
  shadow.addColorStop(0.7, "rgba(3, 6, 14, 0.28)");
  shadow.addColorStop(1, "rgba(2, 4, 10, 0.94)");
  ctx.fillStyle = shadow;
  ctx.fillRect(px - pr, py - pr, pr * 2, pr * 2);
  ctx.restore();

  // Atmospheric limb glow.
  const halo = ctx.createRadialGradient(px - 28, py - 24, pr * 0.92, px, py, pr * 1.12);
  halo.addColorStop(0, "rgba(120, 195, 255, 0.35)");
  halo.addColorStop(1, "rgba(120, 195, 255, 0)");
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(px, py, pr * 1.12, 0, Math.PI * 2);
  ctx.fill();

  // Horizon terrain.
  const horizonY = height * 0.58;
  ctx.beginPath();
  ctx.moveTo(0, height);
  ctx.lineTo(0, horizonY + 12);
  for (let x = 0; x <= width; x += 20) {
    const ridge = Math.sin(x * 0.011) * 10 + Math.cos(x * 0.027) * 5 + (rng() - 0.5) * 3;
    ctx.lineTo(x, horizonY + ridge);
  }
  ctx.lineTo(width, height);
  ctx.closePath();
  const ground = ctx.createLinearGradient(0, horizonY, 0, height);
  ground.addColorStop(0, "#6c7078");
  ground.addColorStop(0.45, "#878b94");
  ground.addColorStop(1, "#555860");
  ctx.fillStyle = ground;
  ctx.fill();

  // Distinct hero crater used as the clone source.
  const src = PRACTICE_EDITS.cloneSource;
  drawCrater(ctx, src.x + src.width / 2, src.y + src.height / 2, 34, 24, -1);
  drawCrater(ctx, src.x + src.width / 2 + 22, src.y + src.height / 2 + 12, 9, 7, -1);

  // Supporting craters and surface texture.
  const craters = [
    [90, 470, 26, 17], [320, 392, 22, 13], [365, 488, 38, 22],
    [668, 395, 24, 15], [728, 496, 40, 25], [278, 538, 18, 11],
    [452, 434, 15, 9], [142, 376, 14, 9],
  ];
  for (const [cx, cy, rx, ry] of craters) drawCrater(ctx, cx, cy, rx, ry, -1);

  // Subtle deterministic sensor grain across the full frame.
  const imageData = ctx.getImageData(0, 0, width, height);
  const d = imageData.data;
  for (let i = 0; i < d.length; i += 4) {
    const grain = Math.round((rng() - 0.5) * 8);
    d[i] = Math.max(0, Math.min(255, d[i] + grain));
    d[i + 1] = Math.max(0, Math.min(255, d[i + 1] + grain));
    d[i + 2] = Math.max(0, Math.min(255, d[i + 2] + grain));
  }
  ctx.putImageData(imageData, 0, 0);
}

export function applyPracticeEditsToRgba(data, width, height) {
  const { cloneSource: src, cloneDest: dst, spliceObject: obj } = PRACTICE_EDITS;
  const copy = new Uint8ClampedArray(data);
  // 1. Copy-move terrain patch.
  for (let dy = 0; dy < src.height; dy++) {
    const sy = src.y + dy;
    const ty = dst.y + dy;
    if (sy < 0 || sy >= height || ty < 0 || ty >= height) continue;
    for (let dx = 0; dx < src.width; dx++) {
      const sx = src.x + dx;
      const tx = dst.x + dx;
      if (sx < 0 || sx >= width || tx < 0 || tx >= width) continue;
      const si = (sy * width + sx) * 4;
      const ti = (ty * width + tx) * 4;
      data[ti] = copy[si];
      data[ti + 1] = copy[si + 1];
      data[ti + 2] = copy[si + 2];
      data[ti + 3] = 255;
    }
  }
  // 2. Insert a bright sunlit orb/marker into the sky.
  const r2 = obj.r * obj.r;
  for (let y = Math.max(0, obj.cy - obj.r); y <= Math.min(height - 1, obj.cy + obj.r); y++) {
    for (let x = Math.max(0, obj.cx - obj.r); x <= Math.min(width - 1, obj.cx + obj.r); x++) {
      const dist2 = (x - obj.cx) ** 2 + (y - obj.cy) ** 2;
      if (dist2 > r2) continue;
      const falloff = Math.sqrt(dist2) / obj.r;
      const edge = falloff > 0.85 ? (1 - falloff) / 0.15 : 1;
      const p = (y * width + x) * 4;
      data[p] = Math.round(data[p] * (1 - edge) + 235 * edge);
      data[p + 1] = Math.round(data[p + 1] * (1 - edge) + 244 * edge);
      data[p + 2] = Math.round(data[p + 2] * (1 - edge) + 255 * edge);
      data[p + 3] = 255;
    }
  }
}

function canvasToFile(canvas, filename, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => {
      if (!blob) return reject(new Error("Could not encode practice image."));
      resolve(new File([blob], filename, { type: "image/jpeg", lastModified: Date.now() }));
    }, "image/jpeg", quality);
  });
}

export async function createPracticePair() {
  const baseCanvas = makeCanvas(PRACTICE_WIDTH, PRACTICE_HEIGHT);
  const baseCtx = baseCanvas.getContext("2d");
  renderBaseScene(baseCtx, PRACTICE_WIDTH, PRACTICE_HEIGHT);

  const editedCanvas = makeCanvas(PRACTICE_WIDTH, PRACTICE_HEIGHT);
  const editedCtx = editedCanvas.getContext("2d");
  const frame = baseCtx.getImageData(0, 0, PRACTICE_WIDTH, PRACTICE_HEIGHT);
  applyPracticeEditsToRgba(frame.data, PRACTICE_WIDTH, PRACTICE_HEIGHT);
  editedCtx.putImageData(frame, 0, 0);

  const [referenceFile, targetFile] = await Promise.all([
    canvasToFile(baseCanvas, "practice_original.jpg", 0.95),
    canvasToFile(editedCanvas, "practice_edited.jpg", 0.84),
  ]);
  return { targetFile, referenceFile, summary: PRACTICE_SUMMARY };
}
