import test from "node:test";
import assert from "node:assert/strict";
import { createWranglerConfig, parseEnvFile } from "./cloudflare-config.mjs";

const validEnvironment = {
  D1_DATABASE_ID: "12345678-1234-4234-8234-123456789abc",
  YOUTUBE_CHANNEL_ID: "UCabcdefghijklmnopqrstuv",
};

test("creates an installation-specific Worker and D1 binding", () => {
  const config = createWranglerConfig(validEnvironment);
  assert.equal(config.name, "release-bot");
  assert.equal(config.vars.YOUTUBE_CHANNEL_ID, validEnvironment.YOUTUBE_CHANNEL_ID);
  assert.equal(config.d1_databases[0].database_id, validEnvironment.D1_DATABASE_ID);
  assert.equal(config.d1_databases[0].binding, "DB");
  assert.deepEqual(config.triggers.crons, ["*/5 * * * *"]);
});

test("allows custom Worker and database names", () => {
  const config = createWranglerConfig({
    ...validEnvironment,
    WORKER_NAME: "my-release-bot",
    D1_DATABASE_NAME: "my-release-bot-db",
  });
  assert.equal(config.name, "my-release-bot");
  assert.equal(config.d1_databases[0].database_name, "my-release-bot-db");
});

test("rejects a missing or malformed D1 database ID", () => {
  assert.throws(() => createWranglerConfig({ ...validEnvironment, D1_DATABASE_ID: "" }), /D1_DATABASE_ID/);
  assert.throws(() => createWranglerConfig({ ...validEnvironment, D1_DATABASE_ID: "not-a-uuid" }), /D1_DATABASE_ID/);
});

test("rejects an invalid YouTube channel ID", () => {
  assert.throws(() => createWranglerConfig({ ...validEnvironment, YOUTUBE_CHANNEL_ID: "bad-id" }), /YOUTUBE_CHANNEL_ID/);
});

test("rejects unsafe resource names", () => {
  assert.throws(() => createWranglerConfig({ ...validEnvironment, WORKER_NAME: "My Worker" }), /WORKER_NAME/);
  assert.throws(() => createWranglerConfig({ ...validEnvironment, D1_DATABASE_NAME: "../database" }), /D1_DATABASE_NAME/);
});

test("parses a basic .env file without interpreting shell code", () => {
  assert.deepEqual(parseEnvFile([
    "# installer settings",
    "D1_DATABASE_ID=123",
    "YOUTUBE_CHANNEL_ID='UCabcdefghijklmnopqrstuv'",
    "export WORKER_NAME=release-bot",
    "IGNORED_LINE",
  ].join("\n")), {
    D1_DATABASE_ID: "123",
    YOUTUBE_CHANNEL_ID: "UCabcdefghijklmnopqrstuv",
    WORKER_NAME: "release-bot",
  });
});
