import fs from "node:fs";
import path from "node:path";

const CHANNEL_ID_PATTERN = /^UC[a-zA-Z0-9_-]{22}$/;
const DATABASE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function parseEnvFile(contents) {
  const values = {};
  for (const line of contents.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const match = trimmed.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) continue;

    let value = match[2].trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    } else {
      value = value.replace(/\s+#.*$/, "").trim();
    }
    values[match[1]] = value;
  }
  return values;
}

export function loadInstallationEnvironment(environment = process.env, cwd = process.cwd()) {
  let fileValues = {};
  const envPath = path.join(cwd, ".env");
  if (fs.existsSync(envPath)) {
    fileValues = parseEnvFile(fs.readFileSync(envPath, "utf8"));
  }
  // Real process environment wins over values from the local .env file.
  return { ...fileValues, ...environment };
}

export function createWranglerConfig(environment) {
  const databaseId = environment.D1_DATABASE_ID?.trim();
  const channelId = environment.YOUTUBE_CHANNEL_ID?.trim();
  const databaseName = (environment.D1_DATABASE_NAME || "release-bot-db").trim();
  const workerName = (environment.WORKER_NAME || "release-bot").trim();

  if (!databaseId || !DATABASE_ID_PATTERN.test(databaseId)) {
    throw new Error("D1_DATABASE_ID must be the UUID of your own Cloudflare D1 database.");
  }
  if (!channelId || !CHANNEL_ID_PATTERN.test(channelId)) {
    throw new Error("YOUTUBE_CHANNEL_ID must be a YouTube channel ID (UC followed by 22 characters).");
  }
  if (!NAME_PATTERN.test(databaseName) || databaseName.length > 63) {
    throw new Error("D1_DATABASE_NAME must contain lowercase letters, numbers, and hyphens (maximum 63 characters).");
  }
  if (!NAME_PATTERN.test(workerName) || workerName.length > 58) {
    throw new Error("WORKER_NAME must contain lowercase letters, numbers, and hyphens (maximum 58 characters).");
  }

  return {
    "$schema": "./node_modules/wrangler/config-schema.json",
    name: workerName,
    main: "src/index.ts",
    compatibility_date: "2026-12-05",
    workers_dev: true,
    vars: {
      YOUTUBE_CHANNEL_ID: channelId
    },
    secrets: {
      required: ["DISCORD_WEBHOOK_URL"]
    },
    triggers: {
      crons: ["*/5 * * * *"]
    },
    d1_databases: [
      {
        binding: "DB",
        database_name: databaseName,
        database_id: databaseId,
        migrations_dir: "migrations"
      }
    ]
  };
}

export function writeWranglerConfig(environment, cwd = process.cwd()) {
  const config = createWranglerConfig(environment);
  const configPath = path.join(cwd, "wrangler.jsonc");
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + "\n", { mode: 0o600 });
  return { config, configPath };
}

export { parseEnvFile };
