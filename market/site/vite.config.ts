// The market site. It reuses Mergit's own design system straight from ../../frontend/src (tokens, base styles,
// the logo, icons, theme toggle), unchanged, so it looks like mergit.site. Build: `npm run build:site` in market/.
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  root: here("."),
  plugins: [react()],
  resolve: {
    alias: { "@mergit": here("../../frontend/src") },
    // Files under frontend/src import react; resolve it from this package, since frontend's own deps are not installed here.
    dedupe: ["react", "react-dom", "react-router-dom"],
  },
  server: {
    port: 5180,
    fs: { allow: [here(".."), here("../../frontend/src")] },
    proxy: { "/api": "http://localhost:8790", "/healthz": "http://localhost:8790" },
  },
  build: { outDir: here("dist"), emptyOutDir: true },
});
