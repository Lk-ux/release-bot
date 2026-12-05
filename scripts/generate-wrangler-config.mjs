import { loadInstallationEnvironment, writeWranglerConfig } from "./cloudflare-config.mjs";

try {
  const { config } = writeWranglerConfig(loadInstallationEnvironment());
  console.log("Generated local Wrangler configuration for Worker:", config.name);
} catch (error) {
  console.error(error instanceof Error ? error.message : "Could not generate Wrangler configuration.");
  process.exitCode = 1;
}
