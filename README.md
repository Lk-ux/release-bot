# Release Bot

A reusable YouTube upload notifier. Each installation runs its own Cloudflare Worker, D1 database, YouTube channel configuration, and Discord webhook. The Worker polls YouTube's public Atom feed every five minutes and posts new uploads to Discord.

## Stack

- TypeScript + Cloudflare Workers
- YouTube public Atom feed (no YouTube Data API key or quota)
- Cloudflare D1 for durable deduplication
- Discord incoming webhook

## How it works

1. The scheduled Worker fetches `https://www.youtube.com/feeds/videos.xml?channel_id=CHANNEL_ID`.
2. It validates the channel ID and parses feed entries.
3. On its first successful run, it records current feed entries as a baseline without posting old uploads.
4. On later runs, it posts unseen videos oldest-first and records each video only after Discord accepts the webhook request.
5. `GET /health` returns non-secret operational status.

A D1-backed expiring lock prevents overlapping scheduled invocations from racing. Delivery is at-least-once: a process failure after Discord accepts a message but before D1 records it can still cause a rare duplicate.

## Deploy your own instance with Cloudflare

Every installer should use a separate Cloudflare Worker and D1 database. Do not reuse the maintainer's database or Discord webhook.

### 1. Fork the repository

Fork this repository to your own GitHub account. Connect your fork to Cloudflare Workers Builds and select your production branch (normally `main`).

### 2. Create your own D1 database

In the Cloudflare dashboard, open **Storage & databases → D1 SQL Database** and create a database. The default database name expected by this project is `release-bot-db`.

Copy the database UUID. The UUID is an identifier, not a credential, but this project keeps it out of the public Git repository so every installation remains independent.

### 3. Configure Workers Builds

In the Worker build settings, use:

| Setting | Value |
|---|---|
| Build command | Leave blank |
| Deploy command | `npm run deploy` |
| Preview command | Leave the default; keep previews disabled initially |
| Root directory | Repository root |
| API token | Cloudflare's automatic token is fine initially; see permissions below |

Add the following under **Build variables and secrets**. These values are passed to the deployment script; they are not automatically exposed to the Worker at runtime.

| Name | Required | Value |
|---|---:|---|
| `D1_DATABASE_ID` | Yes | UUID of your D1 database |
| `YOUTUBE_CHANNEL_ID` | Yes | YouTube channel ID, starting with `UC` |
| `D1_DATABASE_NAME` | No | Exact database name; defaults to `release-bot-db` |
| `WORKER_NAME` | No | Worker name; defaults to `release-bot` |

The Worker name used by Cloudflare must match `WORKER_NAME`. If you choose a different name when creating the Worker, set the same value as a build variable. If your D1 database has a different name, set `D1_DATABASE_NAME`.

Cloudflare Workers Builds automatically installs project dependencies from `package.json` unless `SKIP_DEPENDENCY_INSTALL` is enabled, so no separate build command is needed. Its build variables are available to the deploy command; the deployment script generates an ignored `wrangler.jsonc` from those values, applies the D1 migrations to that installation's database, and deploys the Worker.

The automatically generated Workers Builds token includes **Workers Scripts: Edit**, but Cloudflare's documented default permissions do not include D1. Before deploying, open **My Profile → API Tokens**, edit the token selected for this Worker's Builds integration, and add the account-level **D1: Edit** permission. Keep the existing Workers Scripts: Edit permission. Then save the token and select it in the Worker's Build settings if needed. Without D1: Edit, the migration step will fail even if the Worker deployment permission is present.

### 4. Add your Discord webhook as a runtime secret

After the Worker exists, open:

**Workers & Pages → your Worker → Settings → Variables and Secrets → Add → Secret**

Set:

- Name: `DISCORD_WEBHOOK_URL`
- Value: your own Discord channel's incoming webhook URL

Save and deploy the updated Worker. Do not put this URL in Build variables, a GitHub file, or an issue. Wrangler deployments do not delete existing Worker secrets.

### 5. Check the installation

Open:

`https://YOUR-WORKER.YOUR-SUBDOMAIN.workers.dev/health`

A fresh installation initially records the latest feed entries as a baseline without sending historical notifications. New uploads are announced on later polls.

## Local development

Install dependencies:

```sh
npm install
```

Copy `.env.example` to `.env` and replace the D1 database ID and YouTube channel ID with your own values. Copy `.dev.vars.example` to `.dev.vars` and set a Discord webhook for a test channel. Both files are ignored by Git.

Generate the local Wrangler configuration and apply the schema to your local D1 database:

```sh
npm run db:migrate:local
npm run dev
```

Useful checks:

```sh
npm run typecheck
npm test
```

For a live integration test, use a test Discord channel and a channel that can publish a fresh video. The first poll establishes the baseline.

## Manual deployment from a terminal

Set `D1_DATABASE_ID` and `YOUTUBE_CHANNEL_ID` in your shell (or in the ignored `.env` file), authenticate Wrangler with your Cloudflare account, then run:

```sh
npm run deploy
npx wrangler secret put DISCORD_WEBHOOK_URL
```

The deploy script applies outstanding remote migrations before deploying. The Discord webhook is uploaded separately as a Worker secret.

## Security and operations

- Each installation owns its own D1 database and Discord webhook.
- The D1 ID and channel ID are configuration, not credentials; the generated Wrangler config is ignored by Git.
- The webhook URL is stored as a Cloudflare Worker secret, validated but never returned by the health endpoint or written to logs.
- Discord mentions are disabled in webhook payloads.
- Feed and webhook requests have timeouts.
- Failed Discord posts are not marked as delivered.
- A D1 lock helps prevent overlapping runs.
- Feed parsing ignores entries with invalid publication timestamps.
- The health endpoint exposes counts and status only, not credentials.
