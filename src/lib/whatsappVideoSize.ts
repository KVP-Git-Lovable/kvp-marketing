export const WHATSAPP_VIDEO_MAX_BYTES = 16 * 1024 * 1024;
export const WHATSAPP_VIDEO_INPUT_MAX_BYTES = 500 * 1024 * 1024;

// Reserve space for MP4 metadata and bitrate variation. Recalculate from the
// measured output rather than assuming a fixed bitrate fits every duration.
export function nextVideoBitrates(outputBytes: number, videoBps: number, audioBps: number) {
  const budgetBps = Math.floor(
    (videoBps + audioBps) * (WHATSAPP_VIDEO_MAX_BYTES * 0.85 / outputBytes),
  );
  const nextAudioBps = Math.min(audioBps, Math.max(16000, Math.floor(budgetBps * 0.12)));
  const nextVideoBps = Math.floor(budgetBps - nextAudioBps);
  if (nextVideoBps < 24000) {
    throw new Error("This video is too long to fit within WhatsApp's 16 MB limit. Please trim it and try again.");
  }
  return { videoBps: nextVideoBps, audioBps: nextAudioBps };
}