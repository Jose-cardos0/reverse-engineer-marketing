import type { ContentItem, EvidenceStore } from "./evidence.js";
import type { LogoCandidate } from "./sources/html.js";
import type { ScrapeCreators } from "./sources/scrapecreators.js";
import type { Target } from "./target.js";

export type SocialKey = "tiktok" | "instagram" | "youtube" | "x" | "linkedin" | "facebook" | "threads" | "reddit" | "discord" | "github" | "producthunt";

/**
 * Where a handle came from. Links on the site, user overrides, the confirmed Meta
 * ad page and Wikidata (matched by official website) are trusted; search hits
 * share the brand name with unrelated accounts and must be verified first.
 */
export type HandleSource = "site" | "override" | "meta_page" | "wikidata" | "search" | "tiktok_search";

/** The advertiser's Meta page, resolved once before paid + social run. */
export interface MetaPage {
  id: string;
  name: string;
  alias?: string;
  ig?: string;
  igFollowers?: number;
  likes?: number;
  /** How it was picked, e.g. "Instagram linked from the site" or "active ads link to acme.com". */
  matchedBy: string;
  /** True when the site links the page/IG or its ads point at the target. */
  confirmed: boolean;
}

/** Social handles and links discovered on the site (and enriched by later sources). */
export interface Discovered {
  socials: Partial<Record<SocialKey, string>>;
  /** Provenance of each handle in `socials`. */
  handleSources: Partial<Record<SocialKey, HandleSource>>;
  /** linkedin.com/in/... links found on the site — usually founders or team. */
  people: string[];
  appStoreIds: string[];
  playIds: string[];
  /** Brand name as the company writes it (og:site_name / JSON-LD / title). */
  brandName?: string;
  logos: LogoCandidate[];
  founderHints: FounderHint[];
  /** undefined = not looked up yet; null = searched, none provably theirs. */
  metaPage?: MetaPage | null;
  /** Other Meta pages with exactly the brand's name: a high count means name-only search hits are unreliable. */
  namesakes?: number;
  /** Advertiser names on the domain's Google ads (e.g. a founder's holding company). */
  advertisers?: string[];
}

/** A founder/leader name seen somewhere; merged and ranked in people.ts. */
export interface FounderHint {
  name: string;
  role?: string;
  source: "wikidata" | "jsonld" | "website_text" | "google_snippet" | "linkedin_search" | "site_link" | "appstore_seller" | "ad_account";
  url?: string;
  linkedin?: string;
  x?: string;
  photo?: string;
}

export interface Ctx {
  target: Target;
  store: EvidenceStore;
  sc: ScrapeCreators | null;
  found: Discovered;
  content: ContentItem[];
  log: (msg: string) => void;
}

/** Attach items to the evidence that summarizes them, dropping duplicates. */
export function addContent(ctx: Ctx, items: ContentItem[], evidenceId?: string): void {
  for (const it of items) {
    if (!it.url || ctx.content.some(c => c.id === it.id)) continue;
    ctx.content.push({ ...it, evidence: evidenceId });
  }
}

/** Record a handle with where it came from; never overwrites one already known. */
export function setHandle(found: Discovered, key: SocialKey, handle: string, source: HandleSource): boolean {
  if (!handle || found.socials[key]) return false;
  found.socials[key] = handle;
  found.handleSources[key] = source;
  return true;
}

/** Drop a handle that turned out to belong to someone else. */
export function dropHandle(found: Discovered, key: SocialKey): void {
  delete found.socials[key];
  delete found.handleSources[key];
}

export type Collector = (ctx: Ctx) => Promise<void>;

export async function runSource(ctx: Ctx, source: string, fn: Collector): Promise<void> {
  const t0 = Date.now();
  try {
    await fn(ctx);
    ctx.store.runs.push({ source, status: "ok", ms: Date.now() - t0 });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    ctx.store.runs.push({ source, status: "error", reason, ms: Date.now() - t0 });
    ctx.log(`  ! ${source}: ${reason}`);
  }
}

export function skip(ctx: Ctx, source: string, reason: string): void {
  ctx.store.runs.push({ source, status: "skipped", reason, ms: 0 });
}
