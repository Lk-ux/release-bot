# Release Bot

A lightweight YouTube upload notifier. A Cloudflare Worker polls a channel's public Atom feed every five minutes, stores announced video IDs in D1, and posts new uploads to a Discord channel through an incoming webhook.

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

## Setup

### 1. Install dependencies

```sh
npm install
```

### 2. Create the Cloudflare D1 database

```sh
npx wrangler d1 create release-bot-db
```

Copy the returned database ID into `wrangler.jsonc`, replacing `REPLACE_WITH_D1_DATABASE_ID`.

Apply the schema locally and remotely:

```sh
npm run db:migrate:local
npm run db:migrate:remote
```

### 3. Configure secrets

Set `YOUTUBE_CHANNEL_ID` in `wrangler.jsonc` under `vars`, then store the Discord webhook as a Worker secret:

```sh
npx wrangler secret put DISCORD_WEBHOOK_URL
```

For local development, copy `.env.example` to `.dev.vars` and replace both placeholders. Never commit `.dev.vars` or paste the webhook into issues, logs, or screenshots.

### 4. Test and deploy

```sh
npm run typecheck
npm test
npm run deploy
```

The five-minute Cron Trigger is configured in `wrangler.jsonc`. Visit `https://YOUR-WORKER.YOUR-SUBDOMAIN.workers.dev/health` to inspect status.

## First-run behavior

The first successful poll intentionally records current feed entries without announcing them. This avoids a burst of historical notifications when the bot is first installed. New uploads are announced on subsequent polls.

## Development

```sh
npm run dev
npm run typecheck
npm test
```

For a live integration test, use a test Discord channel and a channel that can publish a fresh video. The first poll establishes the baseline.

## Security and operations

- The webhook URL is validated but never returned by the health endpoint or written to logs.
- Discord mentions are disabled in webhook payloads.
- Feed and webhook requests have timeouts.
- Failed Discord posts are not marked as delivered.
- A D1 lock helps prevent overlapping runs.
- Feed parsing ignores entries with invalid publication timestamps.
- The health endpoint exposes counts and status only, not credentials.
