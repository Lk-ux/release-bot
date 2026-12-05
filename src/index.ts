export interface Env {
  DB: D1Database;
  YOUTUBE_CHANNEL_ID: string;
  DISCORD_WEBHOOK_URL: string;
}

type Video = {
  id: string;
  channelId: string;
  title: string;
  published: string;
  url: string;
};

type PollLock = { token: string; value: string };

const FEED_TIMEOUT_MS = 12_000;
const DISCORD_TIMEOUT_MS = 10_000;
const LOCK_TTL_MS = 4 * 60_000;
const CHANNEL_ID_PATTERN = /^UC[a-zA-Z0-9_-]{22}$/;

function decodeXml(value: string): string {
  const cdata: string[] = [];
  const withTokens = value.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_match, content: string) => {
    const token = "\u0000CDATA" + cdata.length + "\u0000";
    cdata.push(content);
    return token;
  });

  const decoded = withTokens
    .replace(/&#(x[0-9a-f]+|\d+);/gi, (_match, entity: string) => {
      const codePoint = entity[0].toLowerCase() === "x"
        ? Number.parseInt(entity.slice(1), 16)
        : Number.parseInt(entity, 10);
      return Number.isInteger(codePoint) && codePoint >= 0 && codePoint <= 0x10ffff &&
        !(codePoint >= 0xd800 && codePoint <= 0xdfff)
        ? String.fromCodePoint(codePoint)
        : "�";
    })
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");

  return decoded.replace(/\u0000CDATA(\d+)\u0000/g, (_match, index: string) => cdata[Number(index)] ?? "").trim();
}

function xmlTag(tag: string): string {
  return "(?:[\\w-]+:)?" + tag;
}

function extractTag(xml: string, tag: string): string {
  const qualified = xmlTag(tag);
  const expression = "<" + qualified + "\\b[^>]*>([\\s\\S]*?)</" + qualified + "\\s*>";
  const match = xml.match(new RegExp(expression, "i"));
  return match ? decodeXml(match[1]) : "";
}

export function parseYouTubeFeed(xml: string): Video[] {
  const entries = xml.match(/<entry(?:\s[^>]*)?>[\s\S]*?<\/entry>/gi) ?? [];
  return entries.map((entry) => {
    const id = extractTag(entry, "videoId");
    const channelId = extractTag(entry, "channelId");
    const title = extractTag(entry, "title");
    const published = extractTag(entry, "published");
    return {
      id,
      channelId,
      title,
      published,
      url: id ? "https://www.youtube.com/watch?v=" + encodeURIComponent(id) : "",
    };
  }).filter((video) =>
    video.id && video.title && video.url && Number.isFinite(Date.parse(video.published))
  );
}

async function fetchFeed(channelId: string): Promise<Video[]> {
  const url = new URL("https://www.youtube.com/feeds/videos.xml");
  url.searchParams.set("channel_id", channelId);
  const response = await fetch(url, {
    headers: { "user-agent": "release-bot/1.0 (+https://github.com/Lk-ux/release-bot)" },
    signal: AbortSignal.timeout(FEED_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error("YouTube feed returned HTTP " + response.status);
  const xml = await response.text();
  if (!/<feed(?:\s|>)/i.test(xml) || !xml.includes("youtube.com")) {
    throw new Error("YouTube returned an unexpected feed document");
  }
  const videos = parseYouTubeFeed(xml);
  if (videos.some((video) => video.channelId !== channelId)) {
    throw new Error("Feed contained an unexpected channel ID");
  }
  return videos;
}

async function postToDiscord(video: Video, webhookUrl: string): Promise<void> {
  const response = await fetch(webhookUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    signal: AbortSignal.timeout(DISCORD_TIMEOUT_MS),
    body: JSON.stringify({
      allowed_mentions: { parse: [] },
      embeds: [{
        title: video.title.slice(0, 256),
        url: video.url,
        description: "A new video has been published.",
        color: 0xff0033,
        author: { name: "New YouTube upload" },
        timestamp: new Date(video.published).toISOString(),
        footer: { text: "YouTube Release Bot" },
      }],
    }),
  });
  if (!response.ok) {
    const retryAfter = response.headers.get("retry-after");
    throw new Error(
      "Discord webhook returned HTTP " + response.status +
      (retryAfter ? " (retry after " + retryAfter + "s)" : "")
    );
  }
}

async function getState(db: D1Database, key: string): Promise<string | null> {
  const row = await db.prepare("SELECT value FROM bot_state WHERE key = ?")
    .bind(key).first<{ value: string }>();
  return row?.value ?? null;
}

async function setState(db: D1Database, key: string, value: string): Promise<void> {
  await db.prepare(
    "INSERT INTO bot_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  ).bind(key, value).run();
}

async function recordSent(db: D1Database, video: Video): Promise<void> {
  await db.prepare(
    "INSERT OR IGNORE INTO sent_videos (video_id, title, published_at, sent_at) VALUES (?, ?, ?, ?)",
  ).bind(video.id, video.title, video.published, new Date().toISOString()).run();
}

async function acquireLock(db: D1Database): Promise<PollLock | null> {
  const now = Date.now();
  const token = crypto.randomUUID();
  const value = (now + LOCK_TTL_MS) + "|" + token;
  const result = await db.prepare(
    "INSERT INTO bot_state (key, value) VALUES ('poll_lock', ?) " +
    "ON CONFLICT(key) DO UPDATE SET value = excluded.value " +
    "WHERE CAST(substr(bot_state.value, 1, instr(bot_state.value, '|') - 1) AS INTEGER) < ?",
  ).bind(value, now).run();
  return (result.meta?.changes ?? 0) > 0 ? { token, value } : null;
}

async function releaseLock(db: D1Database, lock: PollLock): Promise<void> {
  await db.prepare("DELETE FROM bot_state WHERE key = 'poll_lock' AND value = ?")
    .bind(lock.value).run();
}

function validateConfig(env: Env): void {
  if (!CHANNEL_ID_PATTERN.test(env.YOUTUBE_CHANNEL_ID)) {
    throw new Error("YOUTUBE_CHANNEL_ID must be UC followed by 22 letters, digits, underscores, or hyphens");
  }
  let webhook: URL;
  try {
    webhook = new URL(env.DISCORD_WEBHOOK_URL);
  } catch {
    throw new Error("DISCORD_WEBHOOK_URL must be a valid Discord HTTPS webhook URL");
  }
  if (
    webhook.protocol !== "https:" ||
    !["discord.com", "discordapp.com"].includes(webhook.hostname) ||
    !/^\/api\/webhooks\/\d+\/[\w.-]+\/?$/.test(webhook.pathname)
  ) {
    throw new Error("DISCORD_WEBHOOK_URL must be a valid Discord HTTPS webhook URL");
  }
}

function safeErrorMessage(error: unknown, webhookUrl: string): string {
  const raw = error instanceof Error ? error.message : "Unknown polling error";
  const redacted = webhookUrl ? raw.replaceAll(webhookUrl, "[redacted]") : raw;
  return redacted
    .replace(/https?:\/\/discord(?:app)?\.com\/api\/webhooks\/\S+/gi, "[redacted Discord webhook]")
    .slice(0, 300);
}

async function poll(env: Env): Promise<{ announced: number; initialized: boolean }> {
  validateConfig(env);
  const videos = (await fetchFeed(env.YOUTUBE_CHANNEL_ID)).sort(
    (a, b) => Date.parse(a.published) - Date.parse(b.published),
  );

  const initialized = await getState(env.DB, "initialized");
  if (!initialized) {
    for (const video of videos) await recordSent(env.DB, video);
    await setState(env.DB, "initialized", "true");
    await setState(env.DB, "last_check", new Date().toISOString());
    await setState(env.DB, "last_status", "baseline");
    await setState(env.DB, "last_error", "");
    return { announced: 0, initialized: true };
  }

  let announced = 0;
  for (const video of videos) {
    const exists = await env.DB.prepare("SELECT 1 AS found FROM sent_videos WHERE video_id = ?")
      .bind(video.id).first<{ found: number }>();
    if (exists) continue;

    // Persist only after Discord confirms acceptance. A crash between this POST and
    // the D1 write may produce a duplicate, which is the deliberate at-least-once trade-off.
    await postToDiscord(video, env.DISCORD_WEBHOOK_URL);
    await recordSent(env.DB, video);
    announced += 1;
  }

  await setState(env.DB, "last_check", new Date().toISOString());
  await setState(env.DB, "last_status", "ok");
  await setState(env.DB, "last_error", "");
  return { announced, initialized: false };
}

export default {
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil((async () => {
      let lock: PollLock | null = null;
      try {
        lock = await acquireLock(env.DB);
        if (!lock) {
          console.log(JSON.stringify({ event: "poll_skipped", reason: "another_poll_is_running" }));
          return;
        }
        const result = await poll(env);
        console.log(JSON.stringify({ event: "poll_complete", ...result }));
      } catch (error) {
        const message = safeErrorMessage(error, env.DISCORD_WEBHOOK_URL ?? "");
        await setState(env.DB, "last_check", new Date().toISOString()).catch(() => undefined);
        await setState(env.DB, "last_status", "error").catch(() => undefined);
        await setState(env.DB, "last_error", message).catch(() => undefined);
        console.error(JSON.stringify({ event: "poll_failed", message }));
      } finally {
        if (lock) await releaseLock(env.DB, lock).catch(() => undefined);
      }
    })());
  },

  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname !== "/health") return new Response("Not found", { status: 404 });
    if (request.method !== "GET") return new Response("Method not allowed", { status: 405 });

    const [lastCheck, lastStatus, initialized, count, lastError] = await Promise.all([
      getState(env.DB, "last_check"),
      getState(env.DB, "last_status"),
      getState(env.DB, "initialized"),
      env.DB.prepare("SELECT COUNT(*) AS count FROM sent_videos").first<{ count: number }>(),
      getState(env.DB, "last_error"),
    ]);
    return Response.json({
      ok: lastStatus === "ok" || lastStatus === "baseline",
      initialized: initialized === "true",
      lastCheck,
      lastStatus: lastStatus ?? "not_started",
      trackedVideos: count?.count ?? 0,
      lastError: lastError || null,
    }, { headers: { "cache-control": "no-store" } });
  },
};
