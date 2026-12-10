// Download the creatives worth keeping. Meta's fbcdn video links expire in days,
// so `--media` saves the top ads' videos + thumbnails to <out>/media/ while they
// still resolve, and (if ffmpeg is installed) lays each video out as a contact
// sheet of frames — the only way to "see" a video without watching it.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assertPublicUrl, fetchBinary } from "./http.js";
import type { ContentItem } from "./evidence.js";
import type { EvidenceBundle } from "./index.js";

export interface MediaOptions {
  /** Max assets to download. */
  max?: number;
  /** Per-file cap in bytes. */
  maxBytes?: number;
  /** Build ffmpeg contact sheets when ffmpeg is on PATH (default true). */
  frames?: boolean;
  log?: (msg: string) => void;
}

export interface SavedMedia {
  id: string;
  platform: string;
  kind: string;
  url: string;
  video?: string;
  thumb?: string;
  frames?: string;
  runningDays?: number;
  tags?: string[];
}

const EXT_BY_TYPE: Record<string, string> = { "video/mp4": "mp4", "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

/** Rank the content: proven long-running ads first, then by platform priority, then by views. */
export function pickMedia(content: ContentItem[], max: number): ContentItem[] {
  const platformRank: Record<string, number> = { meta_ads: 0, tiktok: 1, instagram: 2, google_ads: 3, youtube: 4, linkedin_ads: 5 };
  const withMedia = content.filter(c => c.video || c.thumb);
  return [...withMedia]
    .sort((a, b) => {
      const proven = Number((b.tags ?? []).some((t: string) => /proven/.test(t))) - Number((a.tags ?? []).some((t: string) => /proven/.test(t)));
      if (proven) return proven;
      const run = (b.metrics?.runningDays ?? 0) - (a.metrics?.runningDays ?? 0);
      if (run) return run;
      const plat = (platformRank[a.platform] ?? 9) - (platformRank[b.platform] ?? 9);
      if (plat) return plat;
      return (b.metrics?.views ?? 0) - (a.metrics?.views ?? 0);
    })
    .slice(0, max);
}

const safeId = (s: string) => s.replace(/[^a-z0-9._-]/gi, "_").slice(0, 60);

/** ffmpeg present on PATH? (contact sheets are optional.) */
export function hasFfmpeg(): Promise<boolean> {
  return new Promise(resolve => {
    const p = spawn(process.env.REM_FFMPEG_BIN || "ffmpeg", ["-version"], { stdio: "ignore" });
    p.on("error", () => resolve(false));
    p.on("close", code => resolve(code === 0));
  });
}

/** One contact sheet (tiled frames) from a video, so a human or a vision model can read it at a glance. */
export function contactSheet(videoPath: string, outPath: string, opts: { tiles?: string; fps?: string; width?: number } = {}): Promise<boolean> {
  const { tiles = "4x4", fps = "12/60", width = 320 } = opts;
  const args = ["-y", "-i", videoPath, "-vf", `fps=${fps},scale=${width}:-1,tile=${tiles}`, "-frames:v", "1", outPath];
  return new Promise(resolve => {
    const p = spawn(process.env.REM_FFMPEG_BIN || "ffmpeg", args, { stdio: "ignore" });
    p.on("error", () => resolve(false));
    p.on("close", () => resolve(existsSync(outPath)));
  });
}

/** Download the top creatives (and build frame sheets) into <outDir>/media/. */
export async function downloadMedia(bundle: EvidenceBundle, outDir: string, opts: MediaOptions = {}): Promise<SavedMedia[]> {
  const log = opts.log ?? (() => {});
  const max = opts.max ?? 24;
  const maxBytes = opts.maxBytes ?? 50_000_000;
  const dir = join(outDir, "media");
  await mkdir(dir, { recursive: true });
  const picks = pickMedia(bundle.content, max);
  const ffmpeg = opts.frames !== false && (await hasFfmpeg());
  if (opts.frames !== false && !ffmpeg) log("  (ffmpeg not found — saving videos/thumbs without contact sheets; set REM_FFMPEG_BIN or install ffmpeg)");
  const saved: SavedMedia[] = [];
  for (const c of picks) {
    const base = `${safeId(c.platform)}-${safeId(c.id.split(":").pop() ?? c.id)}`;
    const rec: SavedMedia = { id: c.id, platform: c.platform, kind: c.kind, url: c.url, runningDays: c.metrics?.runningDays, tags: c.tags };
    for (const [kind, src] of [["thumb", c.thumb], ["video", c.video]] as const) {
      if (!src) continue;
      try {
        assertPublicUrl(src);
        const { bytes, contentType } = await fetchBinary(src, { maxBytes });
        const ext = EXT_BY_TYPE[contentType.split(";")[0]!.trim()] ?? (kind === "video" ? "mp4" : "jpg");
        const file = `${base}-${kind}.${ext}`;
        await writeFile(join(dir, file), bytes);
        rec[kind] = file;
      } catch (err) {
        log(`  ! ${kind} ${c.id}: ${err instanceof Error ? err.message : err}`);
      }
    }
    if (ffmpeg && rec.video) {
      const framesFile = `${base}-frames.jpg`;
      if (await contactSheet(join(dir, rec.video), join(dir, framesFile))) rec.frames = framesFile;
    }
    if (rec.video || rec.thumb) saved.push(rec);
  }
  await writeFile(join(dir, "index.json"), JSON.stringify({ savedAt: new Date().toISOString(), brand: bundle.brand, media: saved }, null, 2));
  log(`  saved ${saved.length} creatives to ${dir}${saved.some(s => s.frames) ? " (with frame sheets)" : ""}`);
  return saved;
}
