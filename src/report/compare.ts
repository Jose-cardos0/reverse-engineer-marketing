// Side-by-side scorecard across companies — "how do these competitors acquire
// customers, compared?". Reuses saved runs (web/MCP/CLI all save them) so no new
// API calls unless a run is missing. Deterministic: no LLM.
import { channelLabel } from "./markdown.js";
import type { ChannelScore } from "../analyze/scorecard.js";
import type { EvidenceBundle } from "../index.js";

export interface CompareTable {
  brands: { brand: string; domain?: string; generatedAt: string }[];
  rows: { channel: string; cells: { status: string; strength: number; signal: string }[] }[];
}

const DOTS = ["·", "●", "●●", "●●●"];

export function compareRuns(bundles: EvidenceBundle[]): CompareTable {
  const brands = bundles.map(b => ({ brand: b.brand, domain: b.target.domain, generatedAt: b.generatedAt }));
  // Union of channels present in any run, kept in the first run's order then the rest.
  const order: string[] = [];
  for (const b of bundles) for (const c of b.scorecard) if (!order.includes(c.channel)) order.push(c.channel);
  const rows = order.map(channel => ({
    channel,
    cells: bundles.map(b => {
      const s = b.scorecard.find(c => c.channel === channel);
      return { status: s?.status ?? "unknown", strength: s?.strength ?? 0, signal: s?.signal ?? "—" };
    }),
  }));
  return { brands, rows };
}

const strongest = (cells: CompareTable["rows"][number]["cells"]) => cells.reduce((m, c, i) => (c.strength > cells[m]!.strength ? i : m), 0);

export function renderCompare(t: CompareTable): string {
  const head = ["Channel", ...t.brands.map(b => b.brand)];
  const sep = head.map(() => "---");
  const lines = [
    `# Marketing scorecard: ${t.brands.map(b => b.brand).join(" vs ")}`,
    "",
    `_${t.brands.map(b => `${b.brand} (${b.domain ?? "?"}, ${b.generatedAt.slice(0, 10)})`).join(" · ")}_`,
    "",
    `| ${head.join(" | ")} |`,
    `| ${sep.join(" | ")} |`,
  ];
  for (const row of t.rows) {
    const lead = strongest(row.cells);
    const cells = row.cells.map((c, i) => `${DOTS[c.strength]}${i === lead && c.strength > 0 ? " ◀" : ""} ${c.status}`);
    lines.push(`| ${esc(channelLabel(row.channel))} | ${cells.map(esc).join(" | ")} |`);
  }
  lines.push("", "◀ marks the strongest player on each channel. ●●● = looks like a core engine, · = no signal / unknown.");
  return lines.join("\n");
}

function esc(s: string): string {
  return String(s).replace(/\|/g, "\\|").replace(/\n/g, " ");
}

/** Pick the strongest shared channels and name who leads — a quick read over the table. */
export function compareHighlights(t: CompareTable): string[] {
  return t.rows
    .filter(r => r.cells.some(c => c.strength >= 2))
    .slice(0, 8)
    .map(r => {
      const lead = strongest(r.cells);
      return `${channelLabel(r.channel)}: ${t.brands[lead]!.brand} leads (${r.cells[lead]!.signal})`;
    });
}
