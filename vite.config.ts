import { existsSync } from "node:fs";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { cloudflare } from "@cloudflare/vite-plugin";

// Your own settings (IDs, domain), not in git, when there are any.
const configPath = existsSync("wrangler.local.jsonc") ? "wrangler.local.jsonc" : "wrangler.jsonc";

// DW_OFFLINE=1 runs everything locally (no Cloudflare login): Workers AI and Vectorize calls then fail
// gracefully and the app falls back to keyword search / disables AI features.
export default defineConfig({
  plugins: [react(), tailwindcss(), cloudflare({ configPath, remoteBindings: process.env.DW_OFFLINE !== "1" })],
});
