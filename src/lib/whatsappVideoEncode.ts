// Browser-side video preparation for WhatsApp: every video is re-encoded to an Android-safe MP4
// (H.264 Baseline / AAC / fast-start) of at most 16 MB. ffmpeg.wasm is loaded only on first use.
import { nextVideoBitrates, WHATSAPP_VIDEO_MAX_BYTES } from "@/lib/whatsappVideoSize";

const FFMPEG_CORE_VERSION = "0.12.6";
// The ESM build is required: @ffmpeg/ffmpeg starts its worker as a module worker, which cannot
// importScripts() the UMD build.
const FFMPEG_CORE_BASE = `https://unpkg.com/@ffmpeg/core@${FFMPEG_CORE_VERSION}/dist/esm`;

let ffmpegPromise: Promise<any> | null = null;
let logListener: ((msg: string) => void) | undefined;

async function getFfmpeg() {
  if (!ffmpegPromise) {
    ffmpegPromise = (async () => {
      const [{ FFmpeg }, { toBlobURL }] = await Promise.all([import("@ffmpeg/ffmpeg"), import("@ffmpeg/util")]);
      const ff = new FFmpeg();
      ff.on("log", ({ message }: any) => logListener?.(message));
      const load = ff.load({
        coreURL: await toBlobURL(`${FFMPEG_CORE_BASE}/ffmpeg-core.js`, "text/javascript"),
        wasmURL: await toBlobURL(`${FFMPEG_CORE_BASE}/ffmpeg-core.wasm`, "application/wasm"),
      });
      // Never leave the screen waiting forever if the encoder cannot start in this browser.
      await Promise.race([
        load,
        new Promise((_, reject) => setTimeout(() => reject(new Error("The video encoder could not start. Refresh the page and try again, or use another browser.")), 120000)),
      ]);
      return ff;
    })().catch((e) => { ffmpegPromise = null; throw e; });
  }
  return ffmpegPromise;
}

/** The video's length in seconds, read from its header; null when the browser cannot tell. */
export function readVideoDuration(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const v = document.createElement("video");
    const done = (d: number | null) => { URL.revokeObjectURL(url); resolve(d); };
    v.preload = "metadata";
    v.onloadedmetadata = () => done(Number.isFinite(v.duration) && v.duration > 0 ? v.duration : null);
    v.onerror = () => done(null);
    setTimeout(() => done(null), 10000);
    v.src = url;
  });
}

/** First-pass bitrates sized to the video's length, so long videos fit in one pass instead of two. */
export function initialBitrates(durationSec: number | null): { videoBps: number; audioBps: number } {
  const maxVideo = 1100000;
  const audio = 96000;
  if (!durationSec) return { videoBps: maxVideo, audioBps: audio };
  const totalBps = Math.floor((WHATSAPP_VIDEO_MAX_BYTES * 0.85 * 8) / durationSec);
  const audioBps = Math.min(audio, Math.max(16000, Math.floor(totalBps * 0.12)));
  const videoBps = Math.min(maxVideo, totalBps - audioBps);
  if (videoBps < 24000) throw new Error("This video is too long to fit within WhatsApp's 16 MB limit. Please trim it and try again.");
  return { videoBps, audioBps };
}

/**
 * Re-encodes `file` to H.264 Baseline 3.1, yuv420p, 30 fps, max 1280 px, AAC mono, +faststart, and
 * lowers the bitrate until the result is at most 16 MB. Throws when it cannot fit.
 */
export async function encodeForWhatsApp(file: File, onProgress?: (msg: string) => void): Promise<Blob> {
  const { fetchFile } = await import("@ffmpeg/util");
  logListener = (m) => {
    const t = m.match(/time=(\d\d:\d\d:\d\d)/);
    if (t) onProgress?.(`Compressing video… ${t[1]} done`);
  };
  onProgress?.("Preparing encoder…");
  const ff = await getFfmpeg();
  const duration = await readVideoDuration(file);
  const inputName = "in.mp4";
  const outputName = "out.mp4";
  await ff.writeFile(inputName, await fetchFile(file));
  const baseArgs = [
    "-i", inputName,
    "-c:v", "libx264", "-preset", "veryfast", "-profile:v", "baseline", "-level", "3.1",
    "-pix_fmt", "yuv420p",
    "-vf", "scale='if(gt(iw,ih),min(1280,iw),-2)':'if(gt(iw,ih),-2,min(1280,ih))',fps=30",
    "-c:a", "aac", "-ac", "1", "-ar", "44100",
    "-movflags", "+faststart",
    "-y",
  ];
  try {
    let { videoBps, audioBps } = initialBitrates(duration);
    let maxrate = Math.floor(videoBps * 1.2);
    let bufsize = maxrate * 2;
    for (let attempt = 0; attempt < 4; attempt++) {
      const exitCode = await ff.exec([
        ...baseArgs, "-b:v", String(videoBps), "-b:a", String(audioBps),
        "-maxrate", String(maxrate), "-bufsize", String(bufsize), outputName,
      ]);
      if (exitCode !== 0) throw new Error("Video encoding failed. Please try another video or browser.");
      const data = (await ff.readFile(outputName)) as Uint8Array;
      if (data.byteLength <= WHATSAPP_VIDEO_MAX_BYTES) {
        const ab = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
        return new Blob([ab], { type: "video/mp4" });
      }
      if (attempt < 3) {
        ({ videoBps, audioBps } = nextVideoBitrates(data.byteLength, videoBps, audioBps));
        maxrate = Math.floor(videoBps * 1.2);
        bufsize = maxrate * 2;
        onProgress?.("Output > 16 MB, adjusting compression to fit WhatsApp…");
      }
    }
    throw new Error("This video could not fit within WhatsApp's 16 MB limit. Please trim it and try again.");
  } finally {
    logListener = undefined;
    try { await ff.deleteFile(inputName); await ff.deleteFile(outputName); } catch { /* ignore */ }
  }
}

/** Reads the first 64 KB of an MP4 to check the "moov" atom comes before "mdat" (fast start). */
export async function probeFastStart(url: string): Promise<boolean | null> {
  try {
    const resp = await fetch(url, { headers: { Range: "bytes=0-65535" } });
    if (!resp.ok && resp.status !== 206) return null;
    const buf = new Uint8Array(await resp.arrayBuffer());
    const findTag = (tag: string) => {
      const [t0, t1, t2, t3] = [0, 1, 2, 3].map((i) => tag.charCodeAt(i));
      for (let i = 0; i < buf.length - 4; i++) {
        if (buf[i] === t0 && buf[i + 1] === t1 && buf[i + 2] === t2 && buf[i + 3] === t3) return i;
      }
      return -1;
    };
    const moov = findTag("moov");
    const mdat = findTag("mdat");
    if (moov === -1) return false;
    if (mdat === -1) return true;
    return moov < mdat;
  } catch {
    return null;
  }
}
