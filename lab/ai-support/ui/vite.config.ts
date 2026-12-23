import { defineConfig } from "vite";
import tailwindcss from "@tailwindcss/vite";
export default defineConfig({
  plugins: [tailwindcss()],
  base: "./",
  css: { postcss: { plugins: [] } },
  server: { proxy: { "/api": { target: "http://127.0.0.1:8798", ws: true } } },
});
