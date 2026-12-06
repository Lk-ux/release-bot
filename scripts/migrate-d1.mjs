import { loadInstallationEnvironment, writeWranglerConfig } from "./cloudflare-config.mjs";
import { spawnSync } from "node:child_process";

const mode = process.argv[2];
if (!["--local", "--remote"].includes(mode)) {
  console.error("Usage: npm run db:migrate:local OR npm run db:migrate:remote");
  process.exit(2);
}

try {
  writeWranglerConfig(loadInstallationEnvironment());
} catch (error) {
  console.error(error instanceof Error ? error.message : "Could not configure this installation.");
  process.exit(1);
}

const executable = process.platform === "win32" ? "npx.cmd" : "npx";
const result = spawnSync(executable, ["wrangler", "d1", "migrations", "apply", loadInstallationEnvironment().D1_DATABASE_NAME || "release-bot-db", mode, "--config", "wrangler.jsonc"], {
  stdio: "inherit",
  env: process.env
});
if (result.error) {
  console.error("Could not start Wrangler:", result.error.message);
  process.exit(1);
}
process.exit(result.status ?? 1);
