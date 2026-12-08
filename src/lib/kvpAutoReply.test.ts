import { describe, expect, it } from "vitest";
import { AUTO_REPLY_GAP_MS, KVP_AUTO_REPLY_TEXT, replyTwiml, shouldAutoReply } from "../../supabase/functions/_shared/kvp-auto-reply";
import { explainTwilioError } from "../../supabase/functions/_shared/twilio-errors";

describe("automatic WhatsApp reply", () => {
  const now = Date.parse("2026-12-08T12:00:00Z");
  it("replies once every 24 hours", () => {
    expect(shouldAutoReply(null, now)).toBe(true);
    expect(shouldAutoReply(new Date(now - AUTO_REPLY_GAP_MS + 60_000).toISOString(), now)).toBe(false);
    expect(shouldAutoReply(new Date(now - AUTO_REPLY_GAP_MS).toISOString(), now)).toBe(true);
  });
  it("answers Twilio with the message, or with nothing", () => {
    expect(replyTwiml(KVP_AUTO_REPLY_TEXT)).toContain("<Message>Thanks for contacting QuickApp.ai");
    expect(replyTwiml("a < b & c")).toContain("<Message>a &lt; b &amp; c</Message>");
    expect(replyTwiml(null)).toBe('<?xml version="1.0" encoding="UTF-8"?><Response></Response>');
  });
});

describe("delivery errors", () => {
  it("explains common errors and points to the rest", () => {
    expect(explainTwilioError(131049)).toContain("marketing");
    expect(explainTwilioError("63024")).toContain("not valid");
    expect(explainTwilioError(99999)).toContain("twilio.com/docs/api/errors/99999");
    expect(explainTwilioError(null)).toBeNull();
  });
});
