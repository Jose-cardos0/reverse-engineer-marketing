// "Watch" the video ads without playing them: feed each creative's contact sheet
// (frames tiled into one image, built by media.ts with ffmpeg) to a vision model
// and record what the ad shows — hook, format, on-screen text, offer. The result
// is labelled as described-from-frames, never as if the model watched the video.
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { resolveBin } from "../engines.js";
import type { Evidence } from "../evidence.js";
import type { EvidenceBundle } from "../index.js";

export interface CreativeShot {
  /** content id, e.g. meta:123 */
  id: string;
  url: string;
  platform: string;
  /** Image file to read (contact sheet preferred, else a thumbnail). */
  imagePath: string;
  mediaType: string;
  /** The ad's own copy, as context for the model. */
  text?: string;
  runningDays?: number;
}

export interface CreativeDescription {
  id: string;
  url: string;
  platform: string;
  description: string;
}

const MEDIA_TYPES: Record<string, string> = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };
export const mediaTypeFor = (file: string) => MEDIA_TYPES[file.split(".").pop()?.toLowerCase() ?? ""] ?? "image/jpeg";

function prompt(brand: string, shot: CreativeShot): string {
  return [
    `This image is a contact sheet: frames sampled in order from a single video ad for ${brand} (read it left-to-right, top-to-bottom as the ad plays). It is not a grid of separate ads.`,
    shot.text ? `The ad's text copy is: "${shot.text.slice(0, 300)}".` : "",
    "In 3–4 sentences describe: the hook (first frames), the format (UGC/testimonial/talking-head/demo/text-on-screen/animation/before-after), what is shown and any on-screen text, and the offer or call to action at the end.",
    "Describe only what is visible in the frames. Do not invent audio or narration.",
  ]
    .filter(Boolean)
    .join(" ");
}

/** Anthropic API backend (needs ANTHROPIC_API_KEY). */
async function describeViaApi(shot: CreativeShot, brand: string, model: string): Promise<string> {
  const { default: Anthropic } = await import("@anthropic-ai/sdk");
  const client = new Anthropic();
  const data = (await readFile(shot.imagePath)).toString("base64");
  const msg = await client.messages.create({
    model,
    max_tokens: 400,
    messages: [{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: shot.mediaType as any, data } }, { type: "text", text: prompt(brand, shot) }] }],
  });
  return msg.content.flatMap(b => (b.type === "text" ? [b.text] : [])).join("").trim();
}

/** Claude Code backend: stream-json input carries the image, billed to the subscription. */
async function describeViaClaudeCode(shot: CreativeShot, brand: string, model: string | undefined, signal?: AbortSignal): Promise<string> {
  const bin = resolveBin("claude");
  const win = process.platform === "win32";
  const useShell = win && (/\.(cmd|bat)$/i.test(bin) || !/[\\/]/.test(bin));
  const data = (await readFile(shot.imagePath)).toString("base64");
  const args = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--tools", "", "--no-session-persistence", "--strict-mcp-config"];
  if (model) args.push("--model", model);
  const line = JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text: prompt(brand, shot) }, { type: "image", source: { type: "base64", media_type: shot.mediaType, data } }] } });
  return new Promise((resolve, reject) => {
    const env = { ...process.env };
    delete env.ANTHROPIC_API_KEY;
    delete env.ANTHROPIC_AUTH_TOKEN;
    const p = spawn(bin, args, { env, signal, shell: useShell });
    let text = "";
    let final = "";
    let error: string | undefined;
    let stderr = "";
    p.stderr.on("data", d => (stderr = (stderr + d).slice(-2000)));
    createInterface({ input: p.stdout }).on("line", l => {
      let m: any;
      try {
        m = JSON.parse(l);
      } catch {
        return;
      }
      if (m.type === "assistant") for (const c of m.message?.content ?? []) if (c.type === "text") text += c.text;
      else if (m.type === "result") m.is_error ? (error = String(m.result || "vision failed")) : (final = m.result ?? "");
    });
    p.on("error", reject);
    p.on("close", code => {
      const out = (final || text).trim();
      if (error) reject(new Error(error));
      else if (!out) reject(new Error(`Claude Code vision exited ${code}${stderr ? `: ${stderr.trim().slice(-300)}` : ""}`));
      else resolve(out);
    });
    p.stdin.end(`${line}\n`);
  });
}

export interface VisionOptions {
  engine: "claude-code" | "anthropic-api";
  model?: string;
  brand: string;
  max?: number;
  log?: (msg: string) => void;
  signal?: AbortSignal;
}

export async function describeCreatives(shots: CreativeShot[], opts: VisionOptions): Promise<CreativeDescription[]> {
  const log = opts.log ?? (() => {});
  const model = opts.model ?? (opts.engine === "anthropic-api" ? process.env.REM_MODEL ?? "claude-opus-5" : undefined);
  const out: CreativeDescription[] = [];
  const picks = shots.slice(0, opts.max ?? 8);
  for (const shot of picks) {
    try {
      const description = opts.engine === "anthropic-api" ? await describeViaApi(shot, opts.brand, model ?? "claude-opus-5") : await describeViaClaudeCode(shot, opts.brand, model, opts.signal);
      out.push({ id: shot.id, url: shot.url, platform: shot.platform, description });
      log(`  ✓ ${shot.id}`);
    } catch (err) {
      log(`  ! ${shot.id}: ${err instanceof Error ? err.message : err}`);
    }
  }
  return out;
}

/** Build the shot list from downloaded media (frame sheets first, then thumbs). */
export function shotsFromMedia(bundle: EvidenceBundle, media: { id: string; video?: string; thumb?: string; frames?: string }[], mediaDir: string): CreativeShot[] {
  const byId = new Map(bundle.content.map(c => [c.id, c]));
  const shots: CreativeShot[] = [];
  for (const m of media) {
    const file = m.frames ?? m.thumb;
    if (!file) continue;
    const c = byId.get(m.id);
    shots.push({ id: m.id, url: c?.url ?? "", platform: c?.platform ?? "ad", imagePath: join(mediaDir, file), mediaType: mediaTypeFor(file), text: c?.text, runningDays: c?.metrics?.runningDays });
  }
  // Frame sheets (real "watching") before single thumbnails.
  return shots.sort((a, b) => Number(Boolean(b.imagePath.includes("-frames"))) - Number(Boolean(a.imagePath.includes("-frames"))) || (b.runningDays ?? 0) - (a.runningDays ?? 0));
}

/** The evidence item to append to the bundle (source "vision"). */
export function visionEvidence(descriptions: CreativeDescription[], nextId: number): Evidence {
  return {
    id: `E${nextId}`,
    source: "vision",
    kind: "observation",
    title: `Creative analysis from video frames (AI-described, not watched): ${descriptions.length} ads`,
    observedAt: new Date().toISOString(),
    data: {
      note: "Each description is a vision model reading a contact sheet of frames sampled from the ad video — it did not hear audio or watch playback. Treat as a reading of the visuals, not ground truth.",
      creatives: descriptions,
    },
  };
}
