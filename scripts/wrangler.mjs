// Runs wrangler with wrangler.local.jsonc (your own settings, not in git) when there is one, else wrangler.jsonc.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";

const config = existsSync("wrangler.local.jsonc") ? "wrangler.local.jsonc" : "wrangler.jsonc";
const { status } = spawnSync(process.execPath, ["node_modules/wrangler/bin/wrangler.js", ...process.argv.slice(2), "-c", config], { stdio: "inherit" });
process.exit(status ?? 1);
