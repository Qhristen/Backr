/**
 * Video proof support. The agent watches videos natively; frames sampled here with the bundled
 * ffmpeg binary are the fallback, and ffprobe supplies duration and creation-time metadata.
 */
import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import ffmpegStatic from "ffmpeg-static";
import ffprobe from "@ffprobe-installer/ffprobe";

// ffmpeg-static is CommonJS (`module.exports = path`); its types describe a namespace under NodeNext.
const ffmpegPath = ffmpegStatic as unknown as string | null;
const run = promisify(execFile);
const MAX_FRAMES = 30;
const MIN_GAP_SECS = 2;

export interface VideoFrames {
  durationSecs: number;
  /** container creation time when present (a weak signal: easy to change) */
  createdAt: string | null;
  frames: { jpegBase64: string; atSecs: number }[];
}

export async function probe(path: string): Promise<{ durationSecs: number; createdAt: string | null }> {
  const { stdout } = await run(ffprobe.path, ["-v", "error", "-show_entries", "format=duration:format_tags=creation_time", "-of", "json", path], { timeout: 30_000 });
  const info = JSON.parse(stdout) as { format?: { duration?: string; tags?: { creation_time?: string } } };
  return { durationSecs: Number(info.format?.duration ?? 0), createdAt: info.format?.tags?.creation_time ?? null };
}

/** Evenly sample up to 30 frames (at least 2 s apart), scaled to at most 1024 px wide. */
export async function extractFrames(path: string): Promise<VideoFrames> {
  if (!ffmpegPath) throw new Error("ffmpeg binary is not available on this platform");
  const { durationSecs, createdAt } = await probe(path);
  if (!(durationSecs > 0)) throw new Error("Could not read the video duration");
  const count = Math.max(1, Math.min(MAX_FRAMES, Math.floor(durationSecs / MIN_GAP_SECS)));
  const interval = durationSecs / count;
  const dir = await mkdtemp(join(tmpdir(), "backr-frames-"));
  try {
    await run(
      ffmpegPath,
      ["-v", "error", "-i", path, "-vf", `fps=1/${interval.toFixed(3)},scale='min(1024,iw)':-2`, "-frames:v", String(count), "-q:v", "4", join(dir, "f%03d.jpg")],
      { timeout: 120_000 },
    );
    const files = (await readdir(dir)).filter((f) => f.endsWith(".jpg")).sort();
    const frames = await Promise.all(
      files.map(async (f, i) => ({ jpegBase64: (await readFile(join(dir, f))).toString("base64"), atSecs: Math.round(i * interval * 10) / 10 })),
    );
    return { durationSecs, createdAt, frames };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
