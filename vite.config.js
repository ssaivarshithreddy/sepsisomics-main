import fs from "fs";
import path from "path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

function readEnvPort() {
  try {
    const envText = fs.readFileSync(path.resolve(__dirname, ".env"), "utf8");
    const match = envText.match(/^PORT\s*=\s*(\d+)/m);
    if (match) return match[1];
  } catch {
    // ignore
  }
  return "5000";
}

const apiTarget = process.env.VITE_PROXY_TARGET || `http://127.0.0.1:${process.env.PORT || readEnvPort()}`;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    host: "127.0.0.1",
    port: 5173,
    hmr: {
      overlay: false,
    },
    proxy: {
      "/api": apiTarget,
      "/health": apiTarget,
    },
  },
  preview: {
    host: "127.0.0.1",
    port: 5173,
    proxy: {
      "/api": apiTarget,
      "/health": apiTarget,
    },
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
    dedupe: ["react", "react-dom", "react/jsx-runtime", "react/jsx-dev-runtime"],
  },
});
