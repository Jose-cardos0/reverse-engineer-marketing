#!/usr/bin/env node
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { synthesize } from "./analyze/synthesize.js";
import { applyConfig } from "./config.js";
import { AREAS, reverseEngineer, VERSION, type Area } from "./index.js";
import { renderMarkdown } from "./report/markdown.js";
import { validateReport } from "./report/validate.js";

try {
  process.loadEnvFile(".env");
} catch {
  // no .env in cwd
}
applyConfig();

const HELP = `reverse-engineer-marketing v${VERSION}

Reverse engineer any company's marketing from one link.

Usage
  rem <url>                 website, App Store or Google Play link
  rem web                   open the local web app (uses your Claude Code / Codex plan)
  rem mcp                   run the MCP server (stdio) for Claude Code, Codex, Cursor…
  rem doctor                show which sources your keys unlock
  rem setup                 connect REM to Claude Code / Codex (shows the plan, asks first)
  rem diff <domain>         what changed since the previous run (or: rem diff <runA> <runB>)
  rem compare <a> <b>…      side-by-side marketing scorecard of saved runs
  rem watch <domain>…       re-run + diff each domain (for cron / Task Scheduler)
  rem dossier <run>         write a shareable dossier.html from a saved run (or a domain)
  rem demo                  open a recorded Cal AI teardown in the web app — no keys needed

Options
  --no-ai                   skip the written strategy; evidence report only
  --json                    print the evidence bundle as JSON to stdout
  --out <dir>               output folder (default ./rem-reports/<domain>-<date>)
  --only <areas>            comma list: ${AREAS.join(",")}
  --media                   download top ad creatives + frame sheets (ffmpeg) to <out>/media/
  --vision                  let the AI "watch" the ads: describe each from its frames (implies --media)
  --html                    also write a self-contained dossier.html (shareable teardown)
  --handle <platform=name>  override a discovered handle, e.g. --handle tiktok=notionhq
  --engine <id>             report writer: claude-code, codex, anthropic-api, none
                            (default: claude-code/codex if installed, else API)
  --model <id>              Claude model for the report (default claude-opus-5)
  --lang <code>             report language: pt-br, es, fr, de, it (headings stay English)
  --max-credits <n>         Scrape Creators budget per run (default 50)
  --port <n>                web app port (default 4321)
  --client <list>           setup: claude_code,codex (default: all detected)
  --dry-run / --yes         setup: only show the plan / apply without asking
  --no-open                 don't open the browser for rem web
  -q, --quiet               no progress output

Keys (all optional): SCRAPECREATORS_API_KEY, ANTHROPIC_API_KEY — see .env.example`;

async function main(argv: string[]): Promise<number> {
  const args = parseArgs(argv);
  const cmd = args._[0];
  if (!cmd || args.help) {
    console.log(HELP);
    return cmd ? 0 : 1;
  }
  if (args.version) {
    console.log(VERSION);
    return 0;
  }
  if (cmd === "mcp") {
    const { startMcp } = await import("./mcp.js");
    await startMcp();
    return -1; // keep running
  }
  if (cmd === "web") {
    const { startWeb } = await import("./web/server.js");
    const url = await startWeb(Number(args.port ?? process.env.REM_PORT ?? 4321));
    console.log(`REM is running at ${url}  (Ctrl+C to stop)`);
    if (!args["no-open"]) openBrowser(url);
    return -1;
  }
  if (cmd === "doctor") return doctor();
  if (cmd === "setup") {
    const { setup } = await import("./setup.js");
    return setup({ clients: args.client ? String(args.client).split(",") : [], yes: Boolean(args.yes), dryRun: Boolean(args["dry-run"]), json: Boolean(args.json) });
  }
  if (cmd === "diff") return diff(args._.slice(1), Boolean(args.json));
  if (cmd === "compare") return compare(args._.slice(1), Boolean(args.json));
  if (cmd === "watch") return watch(args._.slice(1), args);
  if (cmd === "dossier") return dossier(args._.slice(1), args);
  if (cmd === "demo") return demo(Boolean(args["no-open"]), Number(args.port ?? process.env.REM_PORT ?? 4321));

  const log = args.quiet || args.json ? () => {} : (m: string) => console.error(m);
  const only = args.only ? (String(args.only).split(",").map(s => s.trim()) as Area[]) : undefined;
  const bad = only?.filter(a => !AREAS.includes(a));
  if (bad?.length) throw new Error(`Unknown area(s): ${bad.join(", ")}. Use: ${AREAS.join(", ")}`);
  const handles = Object.fromEntries(([] as string[]).concat(args.handle ?? []).map(h => h.split("=") as [string, string]).filter(([k, v]) => k && v));

  const t0 = Date.now();
  const bundle = await reverseEngineer(cmd, { only, handles, maxCredits: args["max-credits"] ? Number(args["max-credits"]) : undefined, log });
  log(`✓ ${bundle.evidence.length} evidence items, ${bundle.unknowns.length} unknowns in ${((Date.now() - t0) / 1000).toFixed(1)}s${bundle.credits.scrapecreators != null ? ` (${bundle.credits.scrapecreators} credits${bundle.credits.remaining != null ? `, ~${bundle.credits.remaining} left at Scrape Creators` : ""})` : ""}`);

  if (args.json) {
    process.stdout.write(`${JSON.stringify(bundle, null, 2)}\n`);
    return 0;
  }

  const lang = args.lang ? String(args.lang) : process.env.REM_LANG;
  const dir = resolve(args.out ?? join("rem-reports", `${(bundle.target.domain ?? bundle.brand).replace(/[^a-z0-9.-]/gi, "_")}-${bundle.generatedAt.slice(0, 10)}`));
  await mkdir(dir, { recursive: true });

  // Media + vision first: --vision reads the frame sheets, so it needs the download, and its
  // findings must be in the bundle before the strategy report is written.
  let media: { id: string; video?: string; thumb?: string; frames?: string }[] | undefined;
  if (args.media || args.vision) {
    log("→ downloading creatives (fbcdn links expire fast)…");
    try {
      const { downloadMedia } = await import("./media.js");
      media = await downloadMedia(bundle, dir, { log, frames: true });
    } catch (err) {
      log(`! media download failed: ${err instanceof Error ? err.message : err}`);
    }
  }
  if (args.vision) {
    const engine = await pickEngine(args.engine ? String(args.engine) : undefined);
    if (engine === "codex" || !engine) log("· --vision needs Claude Code or ANTHROPIC_API_KEY — skipping creative analysis");
    else if (!media?.some(m => m.frames || m.thumb)) log("· --vision: no downloadable creatives to analyze (fbcdn links may have expired)");
    else {
      log("→ analyzing creative frames (the AI 'watches' the ads)…");
      try {
        const { describeCreatives, shotsFromMedia, visionEvidence } = await import("./analyze/vision.js");
        const shots = shotsFromMedia(bundle, media, join(dir, "media"));
        const descriptions = await describeCreatives(shots, { engine, model: args.model, brand: bundle.brand, max: args["vision-max"] ? Number(args["vision-max"]) : 8, log });
        if (descriptions.length) {
          bundle.evidence.push(visionEvidence(descriptions, bundle.evidence.length + 1));
          log(`✓ described ${descriptions.length} creatives from frames`);
        }
      } catch (err) {
        log(`! vision analysis failed: ${err instanceof Error ? err.message : err}`);
      }
    }
  }

  let narrative: string | undefined;
  let engineModel: string | undefined;
  if (!args["no-ai"]) {
    const engine = await pickEngine(args.engine ? String(args.engine) : undefined);
    if (!engine) {
      log("· no report engine available — writing the evidence report (install Claude Code/Codex, set ANTHROPIC_API_KEY, or use MCP)");
    } else if (engine === "anthropic-api") {
      log("→ writing strategy report with Claude (API)…");
      try {
        const res = await synthesize(bundle, { model: args.model, lang });
        narrative = res.markdown;
        engineModel = res.model;
        const v = validateReport(narrative, bundle);
        log(`✓ report by ${res.model} (${res.usage.output} output tokens) · validation ${Math.round(v.score * 100)}%${v.ok ? "" : ` — ${v.checks.filter(c => !c.ok).map(c => `${c.name}: ${c.detail}`).join("; ")}`}`);
      } catch (err) {
        log(`! synthesis failed: ${err instanceof Error ? err.message : err} — writing evidence report instead`);
      }
    } else {
      // claude-code / codex: report is billed to the local CLI's subscription.
      log(`→ writing strategy report with ${engine} (subscription)…`);
      try {
        const { writeReport } = await import("./engines.js");
        const res = await writeReport(engine, bundle, { model: args.model, lang, onStatus: m => log(`  ${m}`) });
        narrative = res.markdown;
        engineModel = res.model;
        const v = validateReport(narrative, bundle);
        log(`✓ report by ${engine}${res.model ? ` (${res.model})` : ""} · validation ${Math.round(v.score * 100)}%${v.ok ? "" : ` — ${v.checks.filter(c => !c.ok).map(c => `${c.name}: ${c.detail}`).join("; ")}`}`);
      } catch (err) {
        log(`! ${engine} failed: ${err instanceof Error ? err.message : err} — writing evidence report instead`);
      }
    }
  }

  const report = renderMarkdown(bundle, { narrative });
  await writeFile(join(dir, "evidence.json"), JSON.stringify(bundle, null, 2));
  await writeFile(join(dir, "report.md"), report);
  if (args.html) {
    const { renderDossier } = await import("./report/dossier.js");
    await writeFile(join(dir, "dossier.html"), renderDossier(bundle, { narrative, media }));
    log(`✓ dossier.html written to ${dir}`);
  }
  // Save to the runs store too, so `rem diff <domain>` has history (the web app and MCP already do).
  try {
    const { saveRun, saveReport } = await import("./runs.js");
    const { id } = await saveRun(bundle);
    await saveReport(id, report, { engine: narrative ? (args.engine ? String(args.engine) : "auto") : "evidence-only", model: engineModel ?? args.model });
  } catch (err) {
    log(`· could not save run history for \`rem diff\`: ${err instanceof Error ? err.message : err}`);
  }
  console.log(join(dir, "report.md"));
  log("\nNeed UGC creatives to run what you just found? → https://dansugc.com/?utm_source=rem&utm_medium=cli&utm_campaign=reverse-engineer-marketing");
  return 0;
}

/** Resolve the report engine: an explicit --engine, or the first available (claude-code, codex, then API). */
async function pickEngine(requested?: string): Promise<"claude-code" | "codex" | "anthropic-api" | null> {
  const { detectEngines } = await import("./engines.js");
  const engines = await detectEngines();
  const has = (id: string) => engines.find(e => e.id === id)?.available;
  if (requested) {
    if (requested === "none") return null;
    if (!["claude-code", "codex", "anthropic-api"].includes(requested)) throw new Error(`Unknown engine "${requested}". Use: claude-code, codex, anthropic-api, none`);
    if (!has(requested)) throw new Error(`Engine "${requested}" is not available — ${engines.find(e => e.id === requested)?.detail}`);
    return requested as "claude-code" | "codex" | "anthropic-api";
  }
  if (has("claude-code")) return "claude-code";
  if (has("codex")) return "codex";
  if (has("anthropic-api")) return "anthropic-api";
  return null;
}

function openBrowser(url: string): void {
  const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const argv = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  spawn(cmd, argv, { stdio: "ignore", detached: true }).on("error", () => {}).unref();
}

function doctor(): number {
  const sc = Boolean(process.env.SCRAPECREATORS_API_KEY || process.env.SCRAPE_CREATORS_API_KEY);
  const ai = Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
  const row = (ok: boolean, name: string, what: string) => console.log(`${ok ? "✓" : "·"} ${name.padEnd(24)} ${what}`);
  console.log(`reverse-engineer-marketing v${VERSION} · node ${process.version}\n`);
  row(true, "free sources", "website, pixels + GTM, SEO/sitemaps, AI-crawler stance, Wayback history, App Store/Play, Hacker News");
  row(sc, "SCRAPECREATORS_API_KEY", sc ? "Meta/Google/LinkedIn ad libraries, TikTok/IG/YouTube/X/LinkedIn stats, founders, Reddit, Product Hunt" : "not set — paid/social/founders become manual-check links (https://scrapecreators.com)");
  row(ai, "ANTHROPIC_API_KEY", ai ? `written strategy report (${process.env.REM_MODEL ?? "claude-opus-5"})` : "not set — CLI writes the evidence report; via MCP your agent writes the strategy");
  return 0;
}

async function diff(refs: string[], asJson: boolean): Promise<number> {
  const { diffRuns, renderDiff } = await import("./report/diff.js");
  const { resolveRun, runsForDomain, loadRun } = await import("./runs.js");
  let a, b;
  if (refs.length === 1) {
    const runs = await runsForDomain(refs[0]!);
    if (runs.length < 2) throw new Error(`Need two saved runs of ${refs[0]} to diff (found ${runs.length}). Run \`rem ${refs[0]}\` again later.`);
    [b, a] = [await loadRun(runs[0]!.id), await loadRun(runs[1]!.id)];
  } else if (refs.length === 2) {
    [a, b] = [await resolveRun(refs[0]!), await resolveRun(refs[1]!)];
  } else throw new Error("usage: rem diff <domain>  |  rem diff <runA> <runB>");
  const d = diffRuns(a, b);
  console.log(asJson ? JSON.stringify(d, null, 2) : renderDiff(d));
  return 0;
}

async function compare(refs: string[], asJson: boolean): Promise<number> {
  if (refs.length < 2) throw new Error("usage: rem compare <a> <b> [c…]  (domains or run ids of saved runs)");
  const { resolveRun } = await import("./runs.js");
  const { compareRuns, renderCompare, compareHighlights } = await import("./report/compare.js");
  const bundles = await Promise.all(refs.map(r => resolveRun(r)));
  const stale = bundles.filter(b => Date.now() - Date.parse(b.generatedAt) > 24 * 3_600_000).map(b => b.brand);
  const table = compareRuns(bundles);
  if (asJson) {
    console.log(JSON.stringify({ ...table, highlights: compareHighlights(table) }, null, 2));
    return 0;
  }
  console.log(renderCompare(table));
  const hi = compareHighlights(table);
  if (hi.length) console.log(`\nWho leads where:\n${hi.map(h => `- ${h}`).join("\n")}`);
  if (stale.length) console.error(`\nNote: using saved runs older than 24h for ${stale.join(", ")} — \`rem <domain>\` to refresh.`);
  return 0;
}

/** Write a shareable dossier.html from a saved run (or the latest run for a domain). */
async function dossier(refs: string[], args: Args): Promise<number> {
  if (!refs.length) throw new Error("usage: rem dossier <run-id|domain|evidence.json>  [--out dir]");
  const { resolveRun, loadReport, runsForDomain } = await import("./runs.js");
  const { renderDossier } = await import("./report/dossier.js");
  const bundle = await resolveRun(refs[0]!);
  // Pull a saved narrative if there is one for this run.
  let narrative: string | undefined;
  try {
    const runs = await runsForDomain(bundle.target.domain ?? refs[0]!);
    for (const r of runs) {
      const rep = await loadReport(r.id);
      if (rep?.markdown && r.at === bundle.generatedAt) { narrative = rep.markdown.split(/\n---\n\n## Evidence/)[0]; break; }
    }
  } catch {
    // no report; evidence-only dossier
  }
  const dir = resolve(args.out ?? ".");
  await mkdir(dir, { recursive: true });
  const file = join(dir, `${(bundle.target.domain ?? bundle.brand).replace(/[^a-z0-9.-]/gi, "_")}-dossier.html`);
  await writeFile(file, renderDossier(bundle, { narrative }));
  console.log(file);
  if (!args["no-open"]) openBrowser(`file://${file.replace(/\\/g, "/")}`);
  return 0;
}

/** Re-run each domain and diff against its previous saved run. One-shot, for cron / Task Scheduler. */
async function watch(domains: string[], args: Args): Promise<number> {
  if (!domains.length) throw new Error("usage: rem watch <domain> [domain…]");
  const { saveRun } = await import("./runs.js");
  const { runsForDomain, loadRun } = await import("./runs.js");
  const { diffRuns, renderDiff } = await import("./report/diff.js");
  const log = args.quiet ? () => {} : (m: string) => console.error(m);
  const maxCredits = args["max-credits"] ? Number(args["max-credits"]) : undefined;
  for (const domain of domains) {
    try {
      const prev = (await runsForDomain(domain))[0];
      log(`→ ${domain}`);
      // --no-ai by default: watching is about the metric/ad deltas, and runs on a schedule.
      const bundle = await reverseEngineer(domain, { maxCredits, log: args.quiet ? undefined : m => console.error(`   ${m}`) });
      await saveRun(bundle);
      if (!prev) {
        console.log(`\n## ${domain}\nFirst run saved — nothing to diff yet. Run \`rem watch ${domain}\` again later.`);
        continue;
      }
      const d = diffRuns(await loadRun(prev.id), bundle);
      console.log(`\n## ${domain}  (vs ${prev.at.slice(0, 10)})\n`);
      console.log(renderDiff(d));
    } catch (err) {
      console.error(`! ${domain}: ${err instanceof Error ? err.message : err}`);
    }
  }
  return 0;
}

/** Keyless demo: load the bundled Cal AI run (evidence + written report) and open it in the web app. */
async function demo(noOpen: boolean, port: number): Promise<number> {
  const { readFile } = await import("node:fs/promises");
  const { fileURLToPath } = await import("node:url");
  const { dirname } = await import("node:path");
  const { saveReport, RUNS_DIR } = await import("./runs.js");
  const root = join(dirname(fileURLToPath(import.meta.url)), "..", "examples");
  const bundle = JSON.parse(await readFile(join(root, "calai.app.evidence.json"), "utf8"));
  const report = (await readFile(join(root, "calai.app.md"), "utf8")).split(/\n---\n\n## Evidence/)[0]!;
  const id = "demo-calai.app";
  await mkdir(RUNS_DIR, { recursive: true });
  await writeFile(join(RUNS_DIR, `${id}.json`), JSON.stringify(bundle, null, 2));
  await saveReport(id, report, { engine: "claude-code", model: "recorded example" });
  console.log(`Demo run saved (no keys used): ${id}`);
  const { startWeb } = await import("./web/server.js");
  const url = await startWeb(port);
  console.log(`Open ${url}/#/run/${id}  (Ctrl+C to stop)`);
  if (!noOpen) openBrowser(`${url}/#/run/${id}`);
  return -1;
}

interface Args {
  _: string[];
  [k: string]: any;
}

function parseArgs(argv: string[]): Args {
  const out: Args = { _: [] };
  const flags = new Set(["no-ai", "json", "quiet", "help", "version", "no-open", "yes", "dry-run", "media", "html", "vision"]);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "-q") out.quiet = true;
    else if (a === "-h") out.help = true;
    else if (a === "-v") out.version = true;
    else if (a.startsWith("--")) {
      const [k, inline] = a.slice(2).split(/=(.*)/s) as [string, string | undefined];
      if (flags.has(k)) out[k] = true;
      else {
        const v = inline ?? argv[++i];
        if (v === undefined) throw new Error(`--${k} needs a value`);
        out[k] = k === "handle" ? [...(out.handle ?? []), v] : v;
      }
    } else out._.push(a);
  }
  return out;
}

main(process.argv.slice(2)).then(
  code => {
    if (code >= 0) process.exitCode = code;
  },
  err => {
    console.error(`error: ${err instanceof Error ? err.message : err}`);
    process.exitCode = 1;
  },
);
