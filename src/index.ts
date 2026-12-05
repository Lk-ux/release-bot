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

const FEED_TIMEOUT_MS = 12_000;
const DISCORD_TIMEOUT_MS = 10_000;

function xmlText(value: string): string {
  return value
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .trim();
}

function tagValue(xml: string, tag: string): string {
  const match = xml.match(new RegExp(`<(?:[\\w-]+:)?${tag}\\b[^>]*>([\\s\\S]*?)<\\/(?:[\\w-]+:)?${tag}>`, "i"));
  return match ? xmlText(match[1]) : "";
}

export function parseYouTubeFeed(xml: string): Video[] {
  const entries = xml.match(/<entry(?:\\s[^>]*)?>[\\s\\S]*?<\\/entry>/gi) ?? [];
  return entries.map((entry) => {
    const id = tagValue(entry, "videoId");
    const channelId = tagValue(entry, "channelId");
    const title = tagValue(entry, "title");
    const published = tagValue(entry, "published");
    const link = entry.match(/<link\\b[^>]*href=["']([^"']+)["'][^>]*>/i)?.[1] ?? "";
    return { id, channelId, title, published, url: link || (id ? `https://www.youtube.com/watch?v=${encodeURIComponent(id)}` : "") };
  }).filter((video) => video.id && video.title && video.url && video.published);
}

async function fetchFeed(channelId: string): Promise<Video[]> {
  const url = new URL("https://www.youtube.com/feeds/videos.xml");
  url.searchParams.set("channel_id", channelId);
  const response = await fetch(url, {
    headers: { "user-agent": "release-bot/1.0 (+https://github.com/Lk-ux/release-bot)" },
    signal: AbortSignal.timeout(FEED_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`YouTube feed returned HTTP ${response.status}`);
  const xml = await response.text();
  if (!xml.includes("<feed") || !xml.includes("youtube.com")) throw new Error("YouTube returned an unexpected feed document");
  const videos = parseYouTubeFeed(xml);
  if (videos.some((video) => video.channelId !== channelId)) throw new Error("Feed contained an unexpected channel ID");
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
    throw new Error(`Discord webhook returned HTTP ${response.status}${retryAfter ? ` (retry after ${retryAfter}s)` : ""}`);
  }
}

async function getState(db: D1Database, key: string): Promise<string | null> {
  const row = await db.prepare("SELECT value FROM bot_state WHERE key = ?").bind(key).first<{ value: string }>();
  return row?.value ?? null;
}

async function setState(db: D1Database, key: string, value: string): Promise<void> {
  await db.prepare("INSERT INTO bot_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .bind(key, value).run();
}

async function recordSent(db: D1Database, video: Video): Promise<void> {
  await db.prepare("INSERT OR IGNORE INTO sent_videos (video_id, title, published_at, sent_at) VALUES (?, ?, ?, ?)")
    .bind(video.id, video.title, video.published, new Date().toISOString()).run();
}

async function poll(env: Env): Promise<{ announced: number; initialized: boolean }> {
  if (!/^UC[a-zA-Z0-9_-]{22}$/.test(env.YOUTUBE_CHANNEL_ID)) {
    throw new Error("YOUTUBE_CHANNEL_ID must be a valid YouTube channel ID (UC followed by 22 characters)");
  }
  const webhook = new URL(env.DISCORD_WEBHOOK_URL);
  if (webhook.protocol !== "https:" || webhook.hostname !== "discord.com" && webhook.hostname !== "discordapp.com") {
    throw new Error("DISCORD_WEBHOOK_URL must be a Discord HTTPS webhook URL");
  }

  const videos = (await fetchFeed(env.YOUTUBE_CHANNEL_ID)).sort(
    (a, b) => Date.parse(a.published) - Date.parse(b.published),
  );
  const initialized = await getState(env.DB, "initialized");
  if (!initialized) {
    for (const video of videos) await recordSent(env.DB, video);
    await setState(env.DB, "initialized", "true");
    await setState(env.DB, "last_check", new Date().toISOString());
    await setState(env.DB, "last_status", "baseline");
    return { announced: 0, initialized: true };
  }

  let announced = 0;
  for (const video of videos) {
    const exists = await env.DB.prepare("SELECT 1 AS found FROM sent_videos WHERE video_id = ?")
      .bind(video.id).first<{ found: number }>();
    if (exists) continue;
    await postToDiscord(video, env.DISCORD_WEBHOOK_URL);
    await recordSent(env.DB, video);
    announced += 1;
  }
  await setState(env.DB, "last_check", new Date().toISOString());
  await setState(env.DB, "last_status", "ok");
  return { announced, initialized: false };
}

export default {
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil((async () => {
      try {
        const result = await poll(env);
        console.log(JSON.stringify({ event: "poll_complete", ...result }));
      } catch (error) {
        const message = error instanceof Error ? error.message : "Unknown polling error";
        await setState(env.DB, "last_check", new Date().toISOString()).catch(() => undefined);
        await setState(env.DB, "last_status", "error").catch(() => undefined);
        await setState(env.DB, "last_error", message.slice(0, 300)).catch(() => undefined);
        console.error(JSON.stringify({ event: "poll_failed", message }));
      }
    })());
  },

  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname !== "/health") return new Response("Not found", { status: 404 });
    const [lastCheck, lastStatus, initialized, count] = await Promise.all([
      getState(env.DB, "last_check"),
      getState(env.DB, "last_status"),
      getState(env.DB, "initialized"),
      env.DB.prepare("SELECT COUNT(*) AS count FROM sent_videos").first<{ count: number }>(),
    ]);
    return Response.json({
      ok: lastStatus !== "error",
      initialized: initialized === "true",
      lastCheck,
      lastStatus: lastStatus ?? "not_started",
      trackedVideos: count?.count ?? 0,
    }, { headers: { "cache-control": "no-store" } });
  },
};
