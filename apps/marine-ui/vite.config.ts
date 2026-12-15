import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";

const server = process.env.JAMES_DEV_SERVER ?? "http://127.0.0.1:8090";

export default defineConfig({
  base: "/",
  plugins: [react(), tailwind()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  build: {
    outDir: "../marine-server/dist/public",
    emptyOutDir: true,
    sourcemap: false,
    // noVNC 1.7 uses top-level await (WebCodecs probe): Safari 15+, Chrome 89+.
    target: "es2022",
    chunkSizeWarningLimit: 700,
  },
  server: {
    port: 5175,
    strictPort: true,
    proxy: {
      "/api/v1/stream": { target: server, ws: true },
      "/api/v1/vnc": { target: server, ws: true },
      "/api": { target: server },
    },
  },
});
