import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { cloudflare } from "@cloudflare/vite-plugin";

// DW_OFFLINE=1 runs everything locally (no Cloudflare login): Workers AI and Vectorize calls then fail
// gracefully and the app falls back to keyword search / disables AI features.
export default defineConfig({
  plugins: [react(), tailwindcss(), cloudflare({ remoteBindings: process.env.DW_OFFLINE !== "1" })],
});
