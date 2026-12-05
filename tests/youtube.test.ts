import { describe, expect, it } from "vitest";
import { parseYouTubeFeed } from "../src/index";

const feed = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:yt="http://www.youtube.com/xml/schemas/2015">
  <entry>
    <id>tag:youtube.com,2008:video:abc123</id>
    <yt:videoId>abc123</yt:videoId>
    <yt:channelId>UC1234567890123456789012</yt:channelId>
    <title>Release &amp; update</title>
    <published>2026-12-05T10:00:00+00:00</published>
    <link rel="alternate" href="https://www.youtube.com/watch?v=abc123"/>
  </entry>
</feed>`;

describe("parseYouTubeFeed", () => {
  it("extracts namespaced metadata and decodes XML entities", () => {
    expect(parseYouTubeFeed(feed)).toEqual([{
      id: "abc123",
      channelId: "UC1234567890123456789012",
      title: "Release & update",
      published: "2026-12-05T10:00:00+00:00",
      url: "https://www.youtube.com/watch?v=abc123",
    }]);
  });

  it("supports CDATA titles", () => {
    const xml = feed.replace("<title>Release &amp; update</title>", "<title><![CDATA[Release <Update>]]></title>");
    expect(parseYouTubeFeed(xml)[0]?.title).toBe("Release <Update>");
  });

  it("decodes numeric XML entities", () => {
    const xml = feed.replace("Release &amp; update", "Release &#x26; update");
    expect(parseYouTubeFeed(xml)[0]?.title).toBe("Release & update");
  });

  it("does not decode entities inside CDATA", () => {
    const xml = feed.replace("<title>Release &amp; update</title>", "<title><![CDATA[Release &amp; update]]></title>");
    expect(parseYouTubeFeed(xml)[0]?.title).toBe("Release &amp; update");
  });

  it("ignores incomplete entries", () => {
    expect(parseYouTubeFeed("<feed><entry><title>Missing fields</title></entry></feed>")).toEqual([]);
  });

  it("ignores entries with invalid publication dates", () => {
    const xml = feed.replace("2026-12-05T10:00:00+00:00", "not-a-date");
    expect(parseYouTubeFeed(xml)).toEqual([]);
  });

  it("handles an empty feed", () => {
    expect(parseYouTubeFeed("<feed></feed>")).toEqual([]);
  });
});
