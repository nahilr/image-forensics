import { defineConfig } from "vite";
import { resolve } from "node:path";

export default defineConfig({
  root: resolve("src/static"),
  base: "./",
  publicDir: resolve("src/public"),
  build: {
    outDir: resolve("dist"),
    emptyOutDir: true,
    target: "es2022",
    assetsInlineLimit: 0,
  },
});
