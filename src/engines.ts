// Report writers. "claude-code" and "codex" run the locally installed CLIs,
// so the report is billed to the user's Claude or ChatGPT subscription, not an
// API key. API keys are stripped from their env so the subscription login wins.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { createInterface } from "node:readline";
import { synthesize, userPrompt } from "./analyze/synthesize.js";
import { loadHarness, systemPrompt } from "./harness.js";
import type { EvidenceBundle } from "./index.js";

export type EngineId = "claude-code" | "codex" | "anthropic-api" | "none";

export interface EngineInfo {
  id: EngineId;
  label: string;
  available: boolean;
  detail: string;
}

/**
 * Locate a CLI that may not be on PATH. On Windows `claude` is often an unqualified
 * `claude.exe` the shell can't find; the VS Code extension sets CLAUDE_CODE_EXECPATH.
 * Order: explicit override, that env var, PATH (with PATHEXT), ~/.local/bin.
 */
export function resolveBin(name: "claude" | "codex"): string {
  const win = process.platform === "win32";
  const overrides = name === "claude" ? [process.env.REM_CLAUDE_BIN, process.env.CLAUDE_CODE_EXECPATH] : [process.env.REM_CODEX_BIN];
  const exts = win ? (process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";") : [""];
  const fromPath = (process.env.PATH ?? "").split(delimiter).flatMap(dir => (dir ? exts.map(e => join(dir, name + e.toLowerCase())) : []));
  const home = [join(homedir(), ".local", "bin", win ? `${name}.exe` : name), join(homedir(), ".local", "bin", win ? `${name}.cmd` : name)];
  for (const c of [...overrides, ...fromPath, ...home]) if (c && existsSync(c)) return c;
  return name; // let spawn try PATH (with a shell on Windows)
}

/** A .cmd/.bat shim needs a shell to run on Windows; a real .exe or a POSIX binary does not. */
const needsShell = (bin: string) => process.platform === "win32" && (/\.(cmd|bat)$/i.test(bin) || !/[\\/]/.test(bin));

export async function detectEngines(): Promise<EngineInfo[]> {
  const [claude, codex] = await Promise.all([version(resolveBin("claude")), version(resolveBin("codex"))]);
  const api = Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
  return [
    { id: "claude-code", label: "Claude Code", available: Boolean(claude), detail: claude ? `${claude} · uses your Claude subscription` : "not installed (npm i -g @anthropic-ai/claude-code)" },
    { id: "codex", label: "Codex", available: Boolean(codex), detail: codex ? `${codex} · uses your ChatGPT subscription` : "not installed (npm i -g @openai/codex)" },
    { id: "anthropic-api", label: "Anthropic API", available: api, detail: api ? "ANTHROPIC_API_KEY · billed per token" : "set ANTHROPIC_API_KEY" },
    { id: "none", label: "Evidence only", available: true, detail: "no AI, raw evidence report" },
  ];
}

function version(bin: string): Promise<string | null> {
  return new Promise(resolve => {
    const p = spawn(bin, ["--version"], { stdio: ["ignore", "pipe", "ignore"], shell: needsShell(bin) });
    let out = "";
    p.stdout.on("data", d => (out += d));
    p.on("error", () => resolve(null));
    p.on("close", code => resolve(code === 0 ? out.trim().split("\n")[0]!.slice(0, 60) : null));
    setTimeout(() => (p.kill(), resolve(null)), 8000);
  });
}

export interface WriteOptions {
  model?: string;
  onText?: (delta: string) => void;
  onStatus?: (msg: string) => void;
  signal?: AbortSignal;
  /** Report language: pt-br, es, fr, de, it (headings stay English). */
  lang?: string;
}

export async function writeReport(engine: EngineId, bundle: EvidenceBundle, opts: WriteOptions = {}): Promise<{ markdown: string; model?: string }> {
  // The model name becomes a CLI argument: never let it look like a flag.
  if (opts.model && !/^[A-Za-z0-9][A-Za-z0-9._:/\[\]-]{0,80}$/.test(opts.model)) throw new Error("Invalid model name");
  if (engine === "claude-code") return claudeCode(bundle, opts);
  if (engine === "codex") return codex(bundle, opts);
  if (engine === "anthropic-api") {
    const res = await synthesize(bundle, { model: opts.model, onText: opts.onText, lang: opts.lang });
    return { markdown: res.markdown, model: res.model };
  }
  throw new Error(`Engine ${engine} does not write reports`);
}

/** A scratch cwd so the CLIs don't pick up a project's CLAUDE.md / AGENTS.md. */
function scratchDir(): string {
  const dir = join(tmpdir(), "reverse-engineer-marketing-engine");
  mkdirSync(dir, { recursive: true });
  return dir;
}

function envWithout(...keys: string[]): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const k of keys) delete env[k];
  return env;
}

function claudeCode(bundle: EvidenceBundle, opts: WriteOptions): Promise<{ markdown: string; model?: string }> {
  const bin = resolveBin("claude");
  // The harness system prompt is ~30 KB — close to Windows' command-line limit and over
  // it once other args and quoting are added. Pass it as a file so the limit never bites.
  const promptDir = mkdtempSync(join(tmpdir(), "rem-claude-"));
  const promptFile = join(promptDir, "system-prompt.md");
  writeFileSync(promptFile, systemPrompt(loadHarness()));
  const args = [
    "-p",
    "--output-format", "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--tools", "",
    "--no-session-persistence",
    "--strict-mcp-config",
    "--setting-sources", "project",
    "--system-prompt-file", promptFile,
  ];
  if (opts.model) args.push("--model", opts.model);
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { cwd: scratchDir(), env: envWithout("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"), signal: opts.signal, shell: needsShell(bin) });
    const cleanup = () => rmSync(promptDir, { recursive: true, force: true });
    let text = "";
    let model: string | undefined;
    let final: string | undefined;
    let error: string | undefined;
    let stderr = "";
    p.stderr.on("data", d => (stderr = (stderr + d).slice(-2000)));
    createInterface({ input: p.stdout }).on("line", line => {
      let m: any;
      try {
        m = JSON.parse(line);
      } catch {
        return;
      }
      if (m.type === "system" && m.subtype === "init") {
        model = m.model;
        opts.onStatus?.(`Claude Code (${m.model}${m.apiKeySource && m.apiKeySource !== "none" ? `, ${m.apiKeySource}` : ", subscription"}) is writing…`);
      } else if (m.type === "stream_event" && m.event?.type === "content_block_delta" && m.event.delta?.type === "text_delta") {
        text += m.event.delta.text;
        opts.onText?.(m.event.delta.text);
      } else if (m.type === "result") {
        if (m.is_error) error = String(m.result || m.subtype || "Claude Code failed");
        else final = m.result;
      }
    });
    p.on("error", err => (cleanup(), reject(err)));
    p.on("close", code => {
      cleanup();
      const markdown = (final ?? text).trim();
      if (error) reject(new Error(error));
      else if (!markdown) reject(new Error(`Claude Code exited ${code} with no output${stderr ? `: ${stderr.trim().slice(-400)}` : ""}`));
      else resolve({ markdown, model });
    });
    p.stdin.end(userPrompt(bundle, opts.lang));
  });
}

function codex(bundle: EvidenceBundle, opts: WriteOptions): Promise<{ markdown: string; model?: string }> {
  const args = ["exec", "--skip-git-repo-check", "--ephemeral", "--ignore-user-config", "--ignore-rules", "-s", "read-only", "--json"];
  if (opts.model) args.push("-m", opts.model);
  args.push("-");
  const prompt = [
    "<instructions>",
    systemPrompt(loadHarness()),
    "</instructions>",
    "",
    userPrompt(bundle, opts.lang),
    "",
    "Do not run shell commands or read files: everything you need is above. Reply with only the Markdown report.",
  ].join("\n");
  const bin = resolveBin("codex");
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { cwd: scratchDir(), env: envWithout("OPENAI_API_KEY"), signal: opts.signal, shell: needsShell(bin) });
    let last = "";
    let failure: string | undefined;
    let stderr = "";
    p.stderr.on("data", d => (stderr = (stderr + d).slice(-2000)));
    opts.onStatus?.("Codex (subscription) is thinking…");
    createInterface({ input: p.stdout }).on("line", line => {
      let m: any;
      try {
        m = JSON.parse(line);
      } catch {
        return;
      }
      const item = m.item;
      if (m.type === "item.completed" && item?.type === "agent_message" && item.text) {
        last = item.text;
        opts.onText?.(item.text);
      } else if ((m.type === "item.started" || m.type === "item.completed") && item?.type === "reasoning") {
        opts.onStatus?.("Codex is reasoning…");
      } else if ((m.type === "item.started" || m.type === "item.completed") && item?.type === "command_execution") {
        opts.onStatus?.(`Codex ran: ${String(item.command ?? "").slice(0, 80)}`);
      } else if (m.type === "turn.failed" || m.type === "error") {
        failure = m.error?.message ?? m.message ?? "Codex failed";
      }
    });
    p.on("error", err => reject(err));
    p.on("close", code => {
      if (last.trim()) resolve({ markdown: last.trim() });
      else reject(new Error(failure ?? `Codex exited ${code} with no output${stderr ? `: ${stderr.trim().slice(-400)}` : ""}`));
    });
    p.stdin.end(prompt);
  });
}
