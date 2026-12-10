// A self-contained HTML dossier from one run — the shareable version of the
// evidence: brand, scorecard, the proven ad creatives (with thumbnails and links,
// or local media when `--media` saved it), organic stats, SEO, founders, the
// claim flags, the unknowns, and the written report if there is one. One file,
// inline CSS, no network needed except the thumbnail images it links.
import type { ChannelScore } from "../analyze/scorecard.js";
import { engines } from "../analyze/scorecard.js";
import type { ContentItem, Evidence } from "../evidence.js";
import type { EvidenceBundle } from "../index.js";
import { channelLabel } from "./markdown.js";

export interface DossierOptions {
  narrative?: string;
  /** Media index saved by downloadMedia (its `media` array), to show local files instead of fbcdn links. */
  media?: { id: string; video?: string; thumb?: string; frames?: string }[];
  /** Served path of the media folder relative to the HTML (default "media"). */
  mediaDir?: string;
}

const esc = (s: unknown) =>
  String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const num = (n: unknown) => {
  const v = Number(n);
  if (!Number.isFinite(v)) return "—";
  if (v >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
  return String(v);
};

const DOTS = (n: number) => "●".repeat(n) + "○".repeat(3 - n);

export function renderDossier(bundle: EvidenceBundle, opts: DossierOptions = {}): string {
  const d = (src: string) => bundle.evidence.find(e => e.source === src)?.data as any;
  const bySource = (src: string) => bundle.evidence.filter(e => e.source === src);
  const mediaById = new Map((opts.media ?? []).map(m => [m.id, m]));
  const mdir = (opts.mediaDir ?? "media").replace(/\/$/, "");
  const local = (c: ContentItem) => mediaById.get(c.id);

  const logo = bundle.identity?.logo;
  const top = engines(bundle.scorecard);

  // --- paid creatives: proven winners first, but show the ones with a working preview first
  // (Google's ad images hotlink-block, so an all-Google top row would render blank). ---
  const ads = bundle.content.filter(c => c.kind === "ad" || (c.platform === "tiktok" && c.kind === "video"));
  const hasImage = (c: ContentItem) => Boolean(local(c)?.thumb || local(c)?.frames || c.thumb);
  const isProven = (c: ContentItem) => (c.tags ?? []).some(t => /proven/.test(t));
  const rank = (c: ContentItem) => (hasImage(c) ? 0 : 1) * 2 + (isProven(c) ? 0 : 1);
  const creatives = [...ads]
    .sort((a, b) => rank(a) - rank(b) || (b.metrics?.runningDays ?? 0) - (a.metrics?.runningDays ?? 0))
    .slice(0, 24);

  const card = (c: ContentItem) => {
    const m = local(c);
    const thumb = m?.thumb ? `${mdir}/${m.thumb}` : m?.frames ? `${mdir}/${m.frames}` : c.thumb;
    const videoHref = m?.video ? `${mdir}/${m.video}` : c.video;
    const run = c.metrics?.runningDays ? `${c.metrics.runningDays}d` : "";
    const badge = (c.tags ?? []).some(t => /proven/.test(t)) ? `<span class="badge">proven ${run}</span>` : run ? `<span class="badge dim">${run}</span>` : "";
    return `<figure class="creative">
      <a href="${esc(c.url)}" target="_blank" rel="noopener">
        ${thumb ? `<img loading="lazy" src="${esc(thumb)}" alt="">` : `<div class="noimg">no preview</div>`}
        ${videoHref && videoHref !== thumb ? `<span class="play">▶</span>` : ""}
      </a>
      <figcaption>
        <div class="meta">${esc(c.platform.replace("_", " "))}${badge}</div>
        ${c.text ? `<p>${esc(c.text).slice(0, 220)}</p>` : ""}
        <div class="links">
          <a href="${esc(c.url)}" target="_blank" rel="noopener">ad library ↗</a>
          ${videoHref ? `<a href="${esc(videoHref)}" target="_blank" rel="noopener">video ↗</a>` : ""}
        </div>
      </figcaption>
    </figure>`;
  };

  const scoreRows = bundle.scorecard
    .filter(c => c.status !== "unknown" || c.strength > 0)
    .map(c => `<tr><td>${esc(channelLabel(c.channel))}</td><td class="dots s${c.strength}">${DOTS(c.strength)}</td><td>${esc(c.status)}</td><td class="sig">${esc(c.signal)}</td></tr>`)
    .join("");

  const social = ["tiktok", "instagram", "youtube", "x", "linkedin"].flatMap(bySource).map(e => {
    const x = e.data as any;
    return `<li><strong>${esc(e.title.split(":")[0])}</strong><br>${esc(e.title.split(":").slice(1).join(":").trim())}</li>`;
  });

  const founders = (bundle.identity?.founders ?? []).slice(0, 6).map(f => `<li>${f.photo ? `<img class="face" src="${esc(f.photo)}" alt="">` : ""}<div><strong>${esc(f.name)}</strong>${f.role ? ` — ${esc(f.role)}` : ""}${f.confidence === "low" ? ' <span class="weak">weak match</span>' : ""}${f.x?.handle ? `<br><a href="https://x.com/${esc(f.x.handle)}" target="_blank" rel="noopener">@${esc(f.x.handle)}</a>` : ""}</div></li>`);

  const vision = (d("vision")?.creatives ?? []) as { id: string; url: string; platform: string; description: string }[];
  const visionBlock = vision
    .map(v => {
      const c = bundle.content.find(x => x.id === v.id);
      const m = c && local(c);
      const thumb = m?.frames ? `${mdir}/${m.frames}` : m?.thumb ? `${mdir}/${m.thumb}` : c?.thumb;
      return `<div class="vrow">${thumb ? `<a href="${esc(v.url)}" target="_blank" rel="noopener"><img loading="lazy" src="${esc(thumb)}" alt=""></a>` : ""}<div><div class="meta">${esc(v.platform.replace("_", " "))} · <a href="${esc(v.url)}" target="_blank" rel="noopener">ad ↗</a></div><p>${esc(v.description)}</p></div></div>`;
    })
    .join("");

  const claims = (d("compliance")?.flags ?? []) as { category: string; why: string; count: number; examples: string[] }[];
  const unknowns = bundle.unknowns.map(u => `<li><strong>${esc(u.channel)}</strong>: ${esc(u.reason)}${u.manualCheck ? ` <a href="${esc(u.manualCheck)}" target="_blank" rel="noopener">check ↗</a>` : ""}</li>`);

  const section = (title: string, body: string) => (body.trim() ? `<section><h2>${esc(title)}</h2>${body}</section>` : "");

  const metaData = d("meta_ads");
  const paidSummary = metaData
    ? `<p class="lead">${esc(bundle.evidence.find(e => e.source === "meta_ads")!.title)}</p>${metaData.confirmed === false ? `<p class="warn">⚠ Meta page matched by name only — confirm it's theirs.</p>` : ""}`
    : "";

  return `<!DOCTYPE html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(bundle.brand)} — marketing teardown</title>
<style>
:root{--bg:#0b0d10;--card:#15191e;--line:#262c34;--fg:#e8edf2;--dim:#9aa6b2;--accent:#5b8cff;--good:#39d98a;--warn:#ffcc66}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.55 ui-sans-serif,system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
a{color:var(--accent);text-decoration:none}a:hover{text-decoration:underline}
header{display:flex;align-items:center;gap:16px;padding:28px 24px;border-bottom:1px solid var(--line);max-width:1100px;margin:0 auto}
header img{width:52px;height:52px;border-radius:12px;object-fit:cover;background:#fff}
header h1{font-size:24px;margin:0}header .sub{color:var(--dim);font-size:14px}
main{max-width:1100px;margin:0 auto;padding:8px 24px 64px}
section{padding:24px 0;border-bottom:1px solid var(--line)}
h2{font-size:18px;letter-spacing:.3px;margin:0 0 14px}
.chips{display:flex;flex-wrap:wrap;gap:8px}.chip{background:var(--card);border:1px solid var(--line);border-radius:999px;padding:6px 12px;font-size:13px}
table{width:100%;border-collapse:collapse;font-size:14px}td{padding:8px 10px;border-bottom:1px solid var(--line);vertical-align:top}
.dots{font-size:12px;letter-spacing:2px}.s3{color:var(--good)}.s2{color:var(--accent)}.sig{color:var(--dim)}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:14px}
.creative{margin:0;background:var(--card);border:1px solid var(--line);border-radius:14px;overflow:hidden}
.creative a{position:relative;display:block;aspect-ratio:1/1;background:#0f1216}
.creative img{width:100%;height:100%;object-fit:cover;display:block}
.creative .noimg{display:flex;align-items:center;justify-content:center;height:100%;color:var(--dim);font-size:13px}
.creative .play{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:34px;color:#fff;text-shadow:0 2px 12px #000}
figcaption{padding:10px 12px}figcaption p{margin:6px 0;color:var(--dim);font-size:13px}
.meta{font-size:12px;text-transform:capitalize;color:var(--dim);display:flex;gap:8px;align-items:center}
.badge{background:var(--good);color:#04110a;border-radius:6px;padding:1px 7px;font-size:11px;font-weight:600}.badge.dim{background:var(--line);color:var(--dim)}
.links{display:flex;gap:12px;font-size:12px;margin-top:6px}
ul.clean{list-style:none;padding:0;margin:0;display:grid;gap:10px}
ul.people li{display:flex;gap:12px;align-items:center}.face{width:44px;height:44px;border-radius:50%;object-fit:cover}
.weak{color:var(--warn);font-size:12px}.warn{color:var(--warn)}.lead{font-size:15px}
.flag{background:var(--card);border:1px solid var(--line);border-left:3px solid var(--warn);border-radius:8px;padding:10px 12px;margin:8px 0}
.vrow{display:flex;gap:14px;align-items:flex-start;background:var(--card);border:1px solid var(--line);border-radius:12px;padding:12px;margin:10px 0}
.vrow img{width:140px;height:140px;object-fit:cover;border-radius:8px;background:#0f1216}.vrow p{margin:6px 0 0;font-size:14px}
.flag code{color:var(--warn)}
.report{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:8px 22px}
.report h2{border:0;margin-top:22px}.report table td{font-size:13px}
footer{max-width:1100px;margin:0 auto;padding:24px;color:var(--dim);font-size:12px}
</style></head><body>
<header>
  ${logo ? `<img src="${esc(logo)}" alt="" onerror="this.style.display='none'">` : ""}
  <div><h1>${esc(bundle.brand)}</h1><div class="sub">${esc(bundle.target.domain ?? bundle.target.input)} · teardown ${esc(bundle.generatedAt.slice(0, 10))} · ${bundle.evidence.length} evidence items</div></div>
</header>
<main>
  ${section("Likely engines", `<div class="chips">${top.length ? top.map(c => `<span class="chip">${esc(channelLabel(c.channel))} — ${esc(c.signal)}</span>`).join("") : '<span class="chip">not enough evidence</span>'}</div>`)}
  ${section("Channel scorecard", `<table><tbody>${scoreRows}</tbody></table>`)}
  ${section("Paid creatives (proven winners first)", `${paidSummary}<div class="grid">${creatives.map(card).join("")}</div>`)}
  ${section("What the ads show (AI-read from video frames, not watched)", visionBlock)}
  ${section("Organic social", social.length ? `<ul class="clean">${social.join("")}</ul>` : "")}
  ${section("SEO", bySource("seo").map(e => `<p class="lead">${esc(e.title)}</p>`).join(""))}
  ${section("Founders & people", founders.length ? `<ul class="clean people">${founders.join("")}</ul>` : "")}
  ${section("Ad-copy claim flags (heuristic, not legal advice)", claims.map(c => `<div class="flag"><strong>${esc(c.category)}</strong> ×${c.count} — ${esc(c.why)}<br>${c.examples.map(e => `<code>${esc(e)}</code>`).join(" · ")}</div>`).join(""))}
  ${section("Unknowns & manual checks", unknowns.length ? `<ul class="clean">${unknowns.join("")}</ul>` : "")}
  ${opts.narrative ? `<section><h2>Written strategy</h2><div class="report">${mdToHtml(opts.narrative)}</div></section>` : ""}
</main>
<footer>Generated by reverse-engineer-marketing · harness ${esc(bundle.harness.version)}/${esc(bundle.harness.sha)} · evidence-cited, public sources only. Claim flags are a heuristic, not legal advice.</footer>
</body></html>`;
}

/** Tiny Markdown → HTML for the written report (headings, bold, lists, tables, links, code). No deps. */
export function mdToHtml(md: string): string {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let i = 0;
  const inline = (s: string) =>
    esc(s)
      .replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/(?<![*\w])\*([^*]+)\*(?!\w)/g, "<em>$1</em>")
      .replace(/\[(E\d+)\]/g, '<sup class="cite">[$1]</sup>');
  while (i < lines.length) {
    const line = lines[i]!;
    const h = line.match(/^(#{1,4})\s+(.*)$/);
    if (h) { out.push(`<h${h[1]!.length}>${inline(h[2]!)}</h${h[1]!.length}>`); i++; continue; }
    if (/^```/.test(line)) { const buf: string[] = []; i++; while (i < lines.length && !/^```/.test(lines[i]!)) buf.push(lines[i++]!); i++; out.push(`<pre><code>${esc(buf.join("\n"))}</code></pre>`); continue; }
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1]!)) {
      const rows: string[][] = [];
      const head = line.split("|").slice(1, -1).map(s => s.trim());
      i += 2;
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i]!)) rows.push(lines[i++]!.split("|").slice(1, -1).map(s => s.trim()));
      out.push(`<table><thead><tr>${head.map(c => `<th>${inline(c)}</th>`).join("")}</tr></thead><tbody>${rows.map(r => `<tr>${r.map(c => `<td>${inline(c)}</td>`).join("")}</tr>`).join("")}</tbody></table>`);
      continue;
    }
    if (/^\s*[-*]\s+/.test(line)) { out.push("<ul>"); while (i < lines.length && /^\s*[-*]\s+/.test(lines[i]!)) out.push(`<li>${inline(lines[i++]!.replace(/^\s*[-*]\s+/, ""))}</li>`); out.push("</ul>"); continue; }
    if (/^\s*\d+\.\s+/.test(line)) { out.push("<ol>"); while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i]!)) out.push(`<li>${inline(lines[i++]!.replace(/^\s*\d+\.\s+/, ""))}</li>`); out.push("</ol>"); continue; }
    if (/^\s*>/.test(line)) { out.push(`<blockquote>${inline(line.replace(/^\s*>\s?/, ""))}</blockquote>`); i++; continue; }
    if (line.trim() === "") { i++; continue; }
    const buf = [line]; i++;
    while (i < lines.length && lines[i]!.trim() !== "" && !/^(#{1,4}\s|\s*[-*]\s|\s*\d+\.\s|\s*\||```|\s*>)/.test(lines[i]!)) buf.push(lines[i++]!);
    out.push(`<p>${inline(buf.join(" "))}</p>`);
  }
  return out.join("\n");
}
