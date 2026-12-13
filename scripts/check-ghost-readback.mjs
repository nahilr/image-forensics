// Compare every measured RGB byte to the canvas implementation on the same decoded bitmap.
// Usage: node scripts/check-ghost-readback.mjs /path/to/playwright/index.mjs chromium firefox
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { jpegWithoutExif } from "../src/static/js/hidden-pixels.js";

const playwright = await import(pathToFileURL(process.argv[2]));
const source = await readFile(new URL("../src/static/js/jpeg-ghost.js", import.meta.url), "utf8");
const fixture = await readFile(new URL("../tests/fixtures/forensic-target.jpg", import.meta.url));
const jpeg = Buffer.from(await jpegWithoutExif(fixture).arrayBuffer()).toString("base64");

for (const name of process.argv.slice(3).length ? process.argv.slice(3) : ["chromium"]) {
  const browser = await playwright[name].launch();
  try {
    const page = await browser.newPage();
    await page.route("http://localhost/**", route => route.fulfill({ contentType:"text/html", body:"<body>" }));
    await page.goto("http://localhost/");
    const result = await page.evaluate(async ({ source, jpeg }) => {
      const exercise = async (read, encoded) => {
        const image = await createImageBitmap(new Blob([Uint8Array.from(atob(encoded), x => x.charCodeAt(0))],
          {type:"image/jpeg"}), {imageOrientation:"none",colorSpaceConversion:"none",premultiplyAlpha:"none"});
        const { width, height } = image;
        const canvas = new OffscreenCanvas(width,height);
        canvas.getContext("2d",{willReadFrequently:true}).drawImage(image,0,0);
        image.close();
        const shifted = new OffscreenCanvas(1,1);
        const ctx = shifted.getContext("2d");
        const target = new OffscreenCanvas(1,1);
        const reference = target.getContext("2d",{willReadFrequently:true});
        const sample = read(width,height);
        let count = 0, direct = 0, pixels = 0;
        for (let y=0;y<8;y++) for (let x=0;x<8;x++) {
          shifted.width = target.width = width-x;
          shifted.height = target.height = height-y;
          ctx.drawImage(canvas,-x,-y);
          const w = shifted.width & ~15, h = shifted.height & ~15;
          for (let quality=10;quality<=75;quality+=5) {
            const blob = await shifted.convertToBlob({type:"image/jpeg",quality:quality/100});
            const bitmap = await createImageBitmap(blob);
            const actual = await sample(bitmap,w,h);
            reference.drawImage(bitmap,0,0);
            bitmap.close();
            const expected = reference.getImageData(0,0,w,h).data;
            const { pixels: bytes, red } = actual;
            if (bytes instanceof Uint8Array) direct++;
            for (let i=0;i<expected.length;i+=4) {
              if (expected[i]!==bytes[i+red] || expected[i+1]!==bytes[i+1] || expected[i+2]!==bytes[i+2-red]) {
                throw Error("RGB mismatch at " + [x,y,quality,i/4]);
              }
            }
            count++;
            pixels += w*h;
          }
        }
        return { count, direct, pixels };
      };
      const script = source + "\n(" + exercise.toString() + ")(createReadback," + JSON.stringify(jpeg) +
        ").then(r => postMessage(r), e => postMessage({error:e.message}));";
      const worker = new Worker(URL.createObjectURL(new Blob([script],{type:"text/javascript"})),{type:"module"});
      return new Promise((resolve,reject) => {
        worker.onmessage = ({data}) => data.error ? reject(Error(data.error)) : resolve(data);
        worker.onerror = e => reject(Error(e.message));
      });
    }, {source,jpeg});
    assert.equal(result.count, 896);
    if (name === "chromium") assert.equal(result.direct, result.count);
    console.log(name, result);
  } finally {
    await browser.close();
  }
}
