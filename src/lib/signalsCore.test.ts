import { describe, expect, it } from "vitest";
import {
  dedupeItems, guardrailReason, isSafePublicUrl, htmlToText, mergeAndRank, parseFeed, pickCandidates, publisherTier, quoteInText, withinDays,
  type FeedItem, type RawSignal,
} from "../../supabase/functions/_shared/signals-core";

const rss = `<rss><channel>
<item><title><![CDATA[Godrej CEO flags margin pressure & slow growth]]></title><link>https://www.livemint.com/a1</link><description><![CDATA[<p>Volume growth is sluggish.</p>]]></description><pubDate>Tue, 15 Dec 2026 16:32:57 +0530</pubDate></item>
<item><title>No link here</title></item>
<item><title>Godrej CEO flags margin pressure and slow growth</title><link>https://example.com/dup</link><pubDate>Tue, 15 Dec 2026 10:00:00 +0530</pubDate></item>
</channel></rss>`;

describe("feed parsing", () => {
  it("parses items, strips markup, skips items without a link", () => {
    const items = parseFeed(rss, "Mint");
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ title: "Godrej CEO flags margin pressure & slow growth", domain: "livemint.com", summary: "Volume growth is sluggish." });
    expect(items[0].published).toMatch(/^2026-12-15/);
  });
  it("de-duplicates repeated stories", () => {
    expect(dedupeItems(parseFeed(rss, "x"))).toHaveLength(1);
  });
  it("filters by age and relevance", () => {
    const items = parseFeed(rss, "x");
    expect(withinDays(items, 1, new Date("2026-12-30").getTime())).toHaveLength(0);
    const pick = pickCandidates(items, ["margin pressure", "ceo"], 5);
    expect(pick.length).toBeGreaterThan(0);
    expect(pickCandidates(items, ["unrelated"], 5)).toHaveLength(0);
  });
});

describe("evidence check", () => {
  const text = "The MD said, “Volume growth has been sluggish for three quarters now”, adding that costs are rising.";
  it("accepts a real quote regardless of case and punctuation", () => {
    expect(quoteInText("volume growth has been sluggish for three quarters now", text)).toBe(true);
  });
  it("rejects invented or too-short quotes", () => {
    expect(quoteInText("revenue fell by forty percent last year overall", text)).toBe(false);
    expect(quoteInText("costs are rising", text)).toBe(false);
  });
  it("turns html into text without scripts", () => {
    expect(htmlToText("<html><script>x()</script><body><p>Hello &amp; welcome</p></body></html>")).toBe("Hello & welcome");
  });
});

describe("reliability", () => {
  const sig = (o: Partial<RawSignal> = {}): RawSignal & { published: string | null } => ({
    headline: "h", company: "Godrej Consumer", person: "Sudhir Sitapati", designation: "MD & CEO", region: "India",
    pain_point: "sluggish volume growth in urban demand", evidence: "e", link: "https://www.livemint.com/a1", published: new Date().toISOString(), ...o,
  });
  it("classifies publishers", () => {
    expect(publisherTier("www.livemint.com")).toBe("high");
    expect(publisherTier("livemint.com")).toBe("high");
    expect(publisherTier("inc42.com")).toBe("medium");
    expect(publisherTier("randomblog.xyz")).toBe("unknown");
  });
  it("scores corroborated, named, recent signals highest and ranks them first", () => {
    const strong = [sig(), sig({ link: "https://www.business-standard.com/b" }), sig({ link: "https://www.thehindu.com/c" })];
    const weak = [sig({ company: "Tiny Foods", person: null, designation: null, pain_point: "margin squeeze on packs", link: "https://randomblog.xyz/z" })];
    const ranked = mergeAndRank([...weak, ...strong]);
    expect(ranked[0].company).toBe("Godrej Consumer");
    expect(ranked[0].reliability).toBe("high");
    expect(ranked[0].sources).toHaveLength(3);
    expect(ranked[1].reliability).not.toBe("high");
  });
  it("returns at most the requested number", () => {
    const many = Array.from({ length: 15 }, (_, i) => sig({ company: `Co ${i}`, pain_point: `unique problem number ${i} here`, link: `https://www.livemint.com/${i}` }));
    expect(mergeAndRank(many, 10)).toHaveLength(10);
  });
});

describe("guardrail", () => {
  it("blocks requests for private people's contact details", () => {
    expect(guardrailReason("profiles of influencers getting married next week with phone numbers from instagram")).not.toBeNull();
    expect(guardrailReason("scrape linkedin profiles and emails")).not.toBeNull();
  });
  it("allows business signal requests", () => {
    expect(guardrailReason("South Indian FMCG companies whose MD spoke about margin pressure")).toBeNull();
  });
});

describe("safe urls", () => {
  it("allows public sites and blocks internal addresses", () => {
    expect(isSafePublicUrl("https://inc42.com/feed/")).toBe(true);
    for (const bad of ["http://localhost/x", "http://127.0.0.1/x", "http://192.168.1.5/", "http://169.254.169.254/latest", "file:///etc/passwd", "https://user:pw@example.com/", "http://intranet/feed", "https://[::1]/"]) expect(isSafePublicUrl(bad)).toBe(false);
  });
});
