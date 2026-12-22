import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  css: { postcss: { plugins: [] } },
  server: {
    proxy: { "/api": { target: "http://127.0.0.1:8080", ws: true } },
  },
});
