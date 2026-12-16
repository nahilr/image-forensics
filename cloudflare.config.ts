import { defineConfig } from "cf/config";

export default defineConfig({
	worker: {
		name: "image-forensics-studio",
		compatibilityDate: "2026-11-02",
		assets: {
			notFoundHandling: "single-page-application",
		},
	},
});
