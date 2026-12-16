// Triggers & Signals: the parts that need no network and no AI, so they can be tested and
// reused in any app. Nothing here invents facts: every signal must carry a quote that is
// really found in the article text, and reliability is computed here, not by the AI.

export interface FeedItem { title: string; link: string; summary: string; published: string | null; source: string; domain: string }
export interface RawSignal {
  headline: string; company: string | null; person: string | null; designation: string | null; region: string | null;
  pain_point: string; evidence: string; link: string; why_it_matters?: string;
}
export type Reliability = "high" | "medium" | "low";
export interface ScoredSignal extends RawSignal {
  score: number; reliability: Reliability; reliability_reason: string;
  sources: Array<{ link: string; domain: string; published: string | null }>;
}

export const SIGNALS_CONFIG = {
  // Publisher feeds read directly (links go straight to the article). Edit freely.
  feeds: [
    { source: "Economic Times FMCG", url: "https://economictimes.indiatimes.com/industry/cons-products/fmcg/rssfeeds/13358759.cms" },
    { source: "BusinessLine Companies", url: "https://www.thehindubusinessline.com/companies/feeder/default.rss" },
    { source: "Mint Companies", url: "https://www.livemint.com/rss/companies" },
    { source: "Inc42", url: "https://inc42.com/feed/" },
    { source: "YourStory", url: "https://yourstory.com/feed" },
  ],
  // Google News RSS is deliberately not used: its feed terms limit it to personal, non-commercial use.
  publisherTiers: {
    high: ["economictimes.indiatimes.com", "business-standard.com", "livemint.com", "thehindu.com", "thehindubusinessline.com", "reuters.com", "financialexpress.com", "moneycontrol.com", "bloomberg.com", "indianexpress.com", "ndtv.com", "hindustantimes.com", "timesofindia.indiatimes.com"],
    medium: ["inc42.com", "yourstory.com", "indianretailer.com", "outlookbusiness.com", "afaqs.com", "exchange4media.com", "entrackr.com", "business-standard.com"],
  } as { high: string[]; medium: string[] },
  maxArticlesToRead: 24,
  maxSignals: 10,
};

/* ------------------------------ guardrail ------------------------------ */

const PRIVATE_PERSON_PATTERNS = [
  /\b(getting|about to get|going to get)\s+(married|engaged)\b/i,
  /\b(wedding|engagement|marriage)\b.*\b(profiles?|phone|mobile|contact|e-?mail|whatsapp|instagram|facebook|linkedin)\b/i,
  /\b(phone|mobile|contact|e-?mail|whatsapp)\b.*\b(numbers?|ids?|details|addresses)\b.*\b(of|for)\b.*\b(persons?|people|individuals|influencers|brides?|grooms?|couples?)\b/i,
  /^(?=.*\b(scrape|scraping|extract|harvest)\b)(?=.*\b(facebook|instagram|linkedin)\b)(?=.*\b(profiles?|contacts?|numbers?|e-?mails?)\b)/is,
];

/** Refuses requests for private individuals' contact details. Returns the reason, or null if fine. */
export function guardrailReason(prompt: string): string | null {
  const text = String(prompt || "");
  if (PRIVATE_PERSON_PATTERNS.some((re) => re.test(text))) {
    return "This tool finds business signals from published news. It does not collect private people's phone numbers, emails or social profiles. Try asking about companies, markets or topics instead.";
  }
  return null;
}

/* ------------------------------ safe URLs ------------------------------ */

/** Only public http(s) addresses may be fetched (blocks localhost, private ranges and raw IPs). */
export function isSafePublicUrl(raw: string): boolean {
  let u: URL;
  try { u = new URL(raw); } catch { return false; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return false;
  const h = u.hostname.toLowerCase();
  if (!h.includes(".") || h === "localhost" || h.endsWith(".local") || h.endsWith(".internal") || h.endsWith(".localhost")) return false;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h) || h.includes(":") || /^\[/.test(h)) return false;
  if (u.username || u.password) return false;
  return true;
}

/* ------------------------------ feed parsing ------------------------------ */

export function decodeEntities(s: string): string {
  return s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/&amp;/g, "&");
}
export const stripTags = (s: string) => decodeEntities(s).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

export function domainOf(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./, "").toLowerCase(); } catch { return ""; }
}

const tag = (block: string, name: string) => {
  const m = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, "i"));
  return m ? m[1] : "";
};

export function parseFeed(xml: string, source: string): FeedItem[] {
  const out: FeedItem[] = [];
  const blocks = xml.match(/<item[\s>][\s\S]*?<\/item>|<entry[\s>][\s\S]*?<\/entry>/gi) || [];
  for (const b of blocks) {
    const title = stripTags(tag(b, "title"));
    let link = stripTags(tag(b, "link"));
    if (!link) { const m = b.match(/<link[^>]*href=["']([^"']+)["']/i); link = m ? m[1] : ""; }
    if (!title || !/^https?:\/\//i.test(link)) continue;
    const summary = stripTags(tag(b, "description") || tag(b, "summary") || tag(b, "content:encoded")).slice(0, 700);
    const pub = stripTags(tag(b, "pubDate") || tag(b, "published") || tag(b, "updated") || tag(b, "dc:date"));
    const t = pub ? new Date(pub).getTime() : NaN;
    out.push({ title, link, summary, published: Number.isFinite(t) ? new Date(t).toISOString() : null, source, domain: domainOf(link) });
  }
  return out;
}

const normTitle = (t: string) => t.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
const canonLink = (u: string) => { try { const x = new URL(u); return (x.hostname.replace(/^www\./, "") + x.pathname).replace(/\/+$/, "").toLowerCase(); } catch { return u; } };

/** Drops repeats by link and by near-identical title (word overlap >= 0.8). Keeps the first seen. */
export function dedupeItems(items: FeedItem[]): FeedItem[] {
  const seenLinks = new Set<string>(); const kept: Array<{ item: FeedItem; words: Set<string> }> = [];
  for (const it of items) {
    const l = canonLink(it.link); if (seenLinks.has(l)) continue;
    const words = new Set(normTitle(it.title).split(" ").filter((w) => w.length > 2));
    const dup = kept.some((k) => { const inter = [...words].filter((w) => k.words.has(w)).length; return words.size > 2 && inter / Math.max(words.size, k.words.size) >= 0.8; });
    if (dup) continue;
    seenLinks.add(l); kept.push({ item: it, words });
  }
  return kept.map((k) => k.item);
}

/** Keeps items from the last `days` days (items with no date are kept). */
export function withinDays(items: FeedItem[], days: number, now = Date.now()): FeedItem[] {
  const cutoff = now - days * 86400_000;
  return items.filter((i) => !i.published || new Date(i.published).getTime() >= cutoff);
}

/** Cheap relevance: how many search terms appear in the title/summary. */
export function relevanceScore(item: FeedItem, terms: string[]): number {
  const hay = `${item.title} ${item.summary}`.toLowerCase();
  let s = 0;
  for (const t of terms) { const k = t.toLowerCase().trim(); if (k && hay.includes(k)) s += k.includes(" ") ? 2 : 1; }
  return s;
}

export function pickCandidates(items: FeedItem[], terms: string[], limit: number): FeedItem[] {
  return items.map((i) => ({ i, s: relevanceScore(i, terms) })).filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || (b.i.published || "").localeCompare(a.i.published || "")).slice(0, limit).map((x) => x.i);
}

/* ------------------------------ article text ------------------------------ */

export function htmlToText(html: string): string {
  const body = html.replace(/<(script|style|noscript|svg|header|footer|nav|aside)[^>]*>[\s\S]*?<\/\1>/gi, " ");
  return decodeEntities(body.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}

/* ------------------------------ verification ------------------------------ */

const squash = (s: string) => s.toLowerCase().replace(/[‘’“”"'`]/g, "").replace(/[^a-z0-9]+/g, " ").trim();

/** True only if the quote (>= 6 words) really appears in the text, ignoring case, quotes and punctuation. */
export function quoteInText(quote: string, text: string): boolean {
  const q = squash(quote);
  if (q.split(" ").filter(Boolean).length < 6) return false;
  return squash(text).includes(q);
}

/* ------------------------------ reliability ------------------------------ */

export function publisherTier(domain: string, tiers = SIGNALS_CONFIG.publisherTiers): "high" | "medium" | "unknown" {
  const d = domain.toLowerCase();
  const hit = (list: string[]) => list.some((x) => d === x || d.endsWith("." + x));
  return hit(tiers.high) ? "high" : hit(tiers.medium) ? "medium" : "unknown";
}

export function scoreSignal(sig: RawSignal, sources: ScoredSignal["sources"], now = Date.now(), tiers = SIGNALS_CONFIG.publisherTiers): { score: number; reliability: Reliability; reason: string } {
  let score = 0; const why: string[] = [];
  const best = sources.map((s) => publisherTier(s.domain, tiers));
  if (best.includes("high")) { score += 35; why.push("reported by a major publisher"); }
  else if (best.includes("medium")) { score += 22; why.push("reported by a known trade publisher"); }
  else why.push("source is not on the trusted list");
  const distinct = new Set(sources.map((s) => s.domain)).size;
  if (distinct >= 3) { score += 25; why.push(`${distinct} independent sources`); }
  else if (distinct === 2) { score += 15; why.push("2 independent sources"); }
  else why.push("single source");
  const newest = Math.max(0, ...sources.map((s) => (s.published ? new Date(s.published).getTime() : 0)));
  if (newest) {
    const age = (now - newest) / 86400_000;
    if (age <= 7) { score += 20; why.push("published in the last week"); } else if (age <= 30) { score += 12; why.push("published in the last month"); } else { score += 4; why.push("older than a month"); }
  }
  if (sig.person && sig.designation) { score += 12; why.push("names the person and role"); } else if (sig.person) { score += 6; }
  if (sig.company) score += 8;
  score = Math.min(100, score);
  return { score, reliability: score >= 70 ? "high" : score >= 45 ? "medium" : "low", reason: why.join("; ") };
}

/** Groups signals about the same company + pain point so corroboration adds sources, then ranks. */
export function mergeAndRank(signals: Array<RawSignal & { published: string | null }>, max = SIGNALS_CONFIG.maxSignals, now = Date.now()): ScoredSignal[] {
  const groups = new Map<string, Array<RawSignal & { published: string | null }>>();
  for (const s of signals) {
    const key = `${normTitle(s.company || s.headline).slice(0, 40)}|${normTitle(s.pain_point).split(" ").filter((w) => w.length > 3).slice(0, 4).join(" ")}`;
    groups.set(key, [...(groups.get(key) || []), s]);
  }
  const out: ScoredSignal[] = [];
  for (const arr of groups.values()) {
    const lead = arr[0];
    const sources = arr.map((a) => ({ link: a.link, domain: domainOf(a.link), published: a.published }));
    const uniq = sources.filter((s, i) => sources.findIndex((x) => x.link === s.link) === i);
    const r = scoreSignal(lead, uniq, now);
    out.push({ ...lead, sources: uniq, score: r.score, reliability: r.reliability, reliability_reason: r.reason });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, max);
}
