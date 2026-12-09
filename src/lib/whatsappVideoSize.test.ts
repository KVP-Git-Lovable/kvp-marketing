import { describe, test, expect } from "vitest";
import { nextVideoBitrates, WHATSAPP_VIDEO_MAX_BYTES, WHATSAPP_VIDEO_INPUT_MAX_BYTES } from "./whatsappVideoSize";

describe("WhatsApp video size budgets", () => {
  test("accepts source sizes up to 500 MB, while keeping the send limit at 16 MB", () => {
    expect(WHATSAPP_VIDEO_INPUT_MAX_BYTES).toBe(524288000);
    expect(WHATSAPP_VIDEO_MAX_BYTES).toBe(16777216);
  });

  test("fits a five-minute video that would exceed 16 MB at both old fixed bitrates", () => {
    const duration = 300;
    expect((650000 + 96000) * duration / 8 > WHATSAPP_VIDEO_MAX_BYTES).toBe(true);
    const outputBytes = (1100000 + 96000) * duration / 8;
    const next = nextVideoBitrates(outputBytes, 1100000, 96000);
    expect(next.videoBps < 650000).toBe(true);
    expect((next.videoBps + next.audioBps) * duration / 8 < WHATSAPP_VIDEO_MAX_BYTES * 0.86).toBe(true);
  });

  test("reduces audio as well as video for long clips", () => {
    const duration = 1200;
    const next = nextVideoBitrates((1100000 + 96000) * duration / 8, 1100000, 96000);
    expect(next.audioBps < 96000).toBe(true);
    expect((next.videoBps + next.audioBps) * duration / 8 < WHATSAPP_VIDEO_MAX_BYTES).toBe(true);
  });

  test("reduces the budget again when the encoder overshoots", () => {
    const next = nextVideoBitrates(18 * 1024 * 1024, 300000, 40000);
    expect(next.videoBps + next.audioBps < 340000).toBe(true);
  });

  test("rejects impractically long videos rather than bypassing the send limit", () => {
    expect(() => nextVideoBitrates(2 * 1024 * 1024 * 1024, 1100000, 96000)).toThrow(/too long/);
  });
});