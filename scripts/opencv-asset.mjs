import { createHash } from "node:crypto";

// The pinned OpenCV build uses Emscripten SINGLE_FILE. Extract the exact same
// module once at build time instead of parsing its string in every new worker.
export function splitOpenCv(source) {
  const prefix = "function findWasmBinary(){return binaryDecode('";
  const start = source.indexOf(prefix);
  const end = source.indexOf("')}function getBinarySync", start);
  if (start < 0 || end < 0) throw Error("OpenCV packaging changed. Check the embedded WASM loader.");
  const literal = source.slice(start + prefix.length, end);
  const escapes = { n: "\n", r: "\r", "\\": "\\", "'": "'" };
  const binary = literal.replace(/\\(.)/gs, (_, ch) => {
    if (!(ch in escapes)) throw Error("Unexpected escape in OpenCV WASM");
    return escapes[ch];
  });
  // Match Emscripten's binaryDecode, including its special encoding of NUL.
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < bytes.length; i++) {
    const c = binary.charCodeAt(i);
    bytes[i] = (~c >> 8) & c;
  }
  if (!WebAssembly.validate(bytes)) throw Error("Invalid extracted OpenCV WASM");
  const filename = "opencv-" + createHash("sha256").update(bytes).digest("hex").slice(0,16) + ".wasm";
  const loader = `function findWasmBinary(){return new URL("${filename}",self.location.href).href}
    async function instantiateAsync(binary,url,imports){
      const response = await fetch(url);
      if (!response.ok) throw Error("OpenCV WASM load failed: " + response.status);
      if (WebAssembly.instantiateStreaming && response.headers.get("content-type") === "application/wasm") {
        return WebAssembly.instantiateStreaming(response,imports);
      }
      return WebAssembly.instantiate(await response.arrayBuffer(),imports);
    }`;
  const tail = source.indexOf("function getWasmImports()", end);
  if (tail < 0) throw Error("Unexpected OpenCV loader");
  return { bytes, filename, code: source.slice(0,start) + loader + source.slice(tail) };
}

export function openCvAsset() {
  return {
    name: "opencv-wasm-asset",
    enforce: "pre",
    transform(source, id) {
      if (!id.endsWith("/@techstark/opencv-js/dist/opencv.js")) return;
      const { bytes, filename, code } = splitOpenCv(source);
      this.emitFile({ type:"asset", fileName:"assets/" + filename, source:bytes });
      return code;
    },
  };
}
