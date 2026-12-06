import { loadInstallationEnvironment, writeWranglerConfig } from "./cloudflare-config.mjs";
import { spawnSync } from "node:child_process";

const environment = loadInstallationEnvironment();
let config;

try {
  ({ config } = writeWranglerConfig(environment));
} catch (error) {
  console.error(error instanceof Error ? error.message : "Could not configure this installation.");
  process.exit(1);
}

const executable = process.platform === "win32" ? "npx.cmd" : "npx";

function runWrangler(args) {
  console.log("\n> wrangler " + args.join(" "));
  const result = spawnSync(executable, ["wrangler", ...args], {
    stdio: "inherit",
    env: process.env
  });
  if (result.error) {
    console.error("Could not start Wrangler:", result.error.message);
    process.exit(result.status ?? 1);
  }
  if (result.status !== 0) process.exit(result.status ?? 1);
}

console.log("Deploying Worker:", config.name);
console.log("Using this installation's D1 database:", environment.D1_DATABASE_NAME || "release-bot-db");
runWrangler(["d1", "migrations", "apply", environment.D1_DATABASE_NAME || "release-bot-db", "--remote", "--config", "wrangler.jsonc"]);
runWrangler(["deploy", "--config", "wrangler.jsonc"]);
