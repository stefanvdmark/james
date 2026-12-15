import { resolve } from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const core = process.env.JAMES_DEV_CORE ?? "http://localhost:8080";

export default defineConfig({
  base: "/",
  plugins: [react(), tailwindcss()],
  build: {
    outDir: "../core/public/site",
    emptyOutDir: true,
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, "index.html"),
        privacy: resolve(import.meta.dirname, "privacy/index.html"),
        notFound: resolve(import.meta.dirname, "404.html"),
        content: resolve(import.meta.dirname, "content.html"),
      },
    },
  },
  server: {
    port: 5173,
    strictPort: true,
    // Server-rendered pages come from James Core; the shell's script is then served by Vite.
    proxy: Object.fromEntries(
      ["/api", "/our-story", "/roadmap", "/blog", "/sitemap.xml", "/robots.txt"].map((p) => [p, { target: core }]),
    ),
  },
});
