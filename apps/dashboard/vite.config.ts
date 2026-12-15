import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const core = process.env.JAMES_DEV_CORE ?? "http://localhost:8080";

// Relative base: the same build is served at /demo/ (public demo) and at / (onboard).
export default defineConfig({
  base: "./",
  plugins: [react(), tailwindcss()],
  build: {
    outDir: "../core/public/dashboard",
    emptyOutDir: true,
    sourcemap: false,
  },
  server: {
    port: 5174,
    strictPort: true,
    proxy: {
      "/api/v1/ws": { target: core, ws: true },
      "/api": { target: core },
    },
  },
});
