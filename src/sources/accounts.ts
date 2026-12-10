// Which accounts really belong to the target. Brand names collide: "Resilia" is
// a supplement brand, a post-hardcore band, a nonprofit SaaS and a dozen other
// Meta pages. Anything found by name alone is checked against the site (its
// domain or app ids) before it feeds the report; what can't be checked becomes
// an Unknown instead of someone else's numbers.
import { setHandle, type Ctx, type MetaPage, type SocialKey } from "../context.js";
import { clip } from "../http.js";
import { sameSite } from "../target.js";

/** What the target owns: a link to any of these proves an account is theirs. */
export interface Owner {
  domain?: string;
  aliases?: string[];
  appStoreIds?: string[];
  playIds?: string[];
}

export const ownerOf = (ctx: Ctx): Owner => ({ domain: ctx.target.domain, aliases: ctx.target.aliases, appStoreIds: [...new Set([ctx.target.appleId, ...ctx.found.appStoreIds].filter(Boolean) as string[])], playIds: [...new Set([ctx.target.playId, ...ctx.found.playIds].filter(Boolean) as string[])] });

const norm = (s: unknown) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
const URLISH = /(?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s"'<>)]*)?/gi;

/** The first URL (or bare domain in a bio) that points at the target's site or apps; null if none. */
export function pointsAtOwner(values: unknown[], owner: Owner): string | null {
  const domains = [owner.domain, ...(owner.aliases ?? [])].filter(Boolean) as string[];
  for (const raw of values) {
    if (typeof raw !== "string" || !raw) continue;
    for (const m of raw.match(URLISH) ?? []) {
      if (domains.some(d => sameSite(m, d))) return m;
      if ((owner.appStoreIds ?? []).some(id => /(?:apps|itunes)\.apple\.com\//i.test(m) && new RegExp(`/id${id}(?:\\D|$)`).test(m))) return m;
      if ((owner.playIds ?? []).some(id => /play\.google\.com\//i.test(m) && m.includes(`id=${id}`))) return m;
    }
  }
  return null;
}

/** Hosts an account links to, for the "it points somewhere else" explanation. */
export function linkedHosts(values: unknown[]): string[] {
  const out = new Set<string>();
  for (const raw of values) {
    if (typeof raw !== "string") continue;
    for (const m of raw.match(URLISH) ?? []) {
      try {
        out.add(new URL(/^https?:/i.test(m) ? m : `https://${m}`).hostname.replace(/^www\./, "").toLowerCase());
      } catch {
        // not a URL after all
      }
    }
  }
  return [...out].slice(0, 4);
}

// ---------------------------------------------------------------- Meta page

export interface PageCandidate {
  page_id: string;
  name?: string;
  ig_username?: string | null;
  page_alias?: string | null;
  likes?: number | null;
  ig_followers?: number | null;
  page_is_deleted?: boolean;
}

export interface RankedPage {
  page: PageCandidate;
  score: number;
  reason: string;
  /** Linked from the site (or given by the user): no need to check its ads. */
  strong: boolean;
}

/**
 * Order Meta ad-library search hits: the page whose Instagram/Facebook the site
 * links wins outright; then exact name matches, biggest first. Pages that share
 * nothing with the brand are dropped.
 */
export function rankMetaPages(cands: PageCandidate[], t: { brand: string; domain?: string; ig?: string; igSource?: string; fb?: string; fbSource?: string }): RankedPage[] {
  const label = norm(t.domain?.split(".")[0]);
  const out: RankedPage[] = [];
  for (const p of cands) {
    if (!p?.page_id || p.page_is_deleted) continue;
    const handles = [p.ig_username, p.page_alias].filter(Boolean).map(h => String(h));
    let r: Omit<RankedPage, "page"> | null = null;
    if (t.ig && norm(p.ig_username) === norm(t.ig)) r = { score: 1000, reason: `Instagram @${t.ig} ${t.igSource ?? "linked from the site"}`, strong: true };
    else if (t.fb && (p.page_alias?.toLowerCase() === t.fb.toLowerCase() || norm(p.page_alias) === norm(t.fb))) r = { score: 1000, reason: `Facebook page ${t.fb} ${t.fbSource ?? "linked from the site"}`, strong: true };
    else if (norm(p.name) === norm(t.brand)) r = { score: 20, reason: `page name is "${p.name}"`, strong: false };
    else if (t.domain && handles.some(h => sameSite(h, t.domain!))) r = { score: 15, reason: `page handle "${handles.find(h => sameSite(h, t.domain!))}" is the domain`, strong: false };
    else if (label.length >= 4 && handles.some(h => norm(h) === label)) r = { score: 10, reason: `page handle matches "${label}"`, strong: false };
    if (r) out.push({ page: p, ...r, score: r.score + Math.log10(1 + Number(p.likes ?? 0) + Number(p.ig_followers ?? 0)) });
  }
  return out.sort((a, b) => b.score - a.score);
}

/** Search the ad library for the brand and pick the page that is provably theirs. Sets found.metaPage (null = none confirmed). */
export async function resolveMetaPage(ctx: Ctx): Promise<MetaPage | null> {
  const { found, target, store } = ctx;
  const sc = ctx.sc;
  if (!sc) return null;
  if (found.metaPage !== undefined) return found.metaPage;
  const brand = found.brandName ?? target.brand ?? target.domain ?? "";
  const owner = ownerOf(ctx);
  const src = (k: SocialKey) => (found.handleSources[k] === "override" ? "given with --handle" : found.handleSources[k] === "site" ? "linked from the site" : `(${found.handleSources[k] ?? "?"})`);
  const t = { brand, domain: target.domain, ig: found.socials.instagram, igSource: src("instagram"), fb: found.socials.facebook, fbSource: src("facebook") };
  const manual = `https://www.facebook.com/ads/library/?active_status=all&ad_type=all&country=ALL&q=${encodeURIComponent(brand)}&search_type=keyword_unordered`;

  const queries = [...new Set([brand, found.socials.instagram, target.domain?.split(".")[0]].filter(Boolean) as string[])].slice(0, 2);
  const seen = new Map<string, PageCandidate>();
  for (const q of queries) {
    if (!sc.can(1)) break;
    const search = await sc.get<any>("/v1/facebook/adLibrary/search/companies", { query: q });
    for (const p of (search?.searchResults ?? []) as PageCandidate[]) if (p?.page_id && !seen.has(p.page_id)) seen.set(p.page_id, p);
  }
  const ranked = rankMetaPages([...seen.values()], t);
  const elsewhere: string[] = [];
  let pick: { r: RankedPage; matchedBy: string; confirmed: boolean } | null = null;
  // Proof beats a name: the page whose live ads send traffic to the target domain/app is
  // theirs, even when its connected Instagram differs from the brand's main handle. So we
  // check the top candidates' active ads first (that call is cached, so paid.ts reuses it),
  // and only fall back to a site-linked handle or an exact name when nothing can be proven.
  let checked = 0;
  for (const r of ranked) {
    if (checked >= 4 || !sc.can(1)) break;
    checked++;
    const active = await sc.get<any>("/v1/facebook/adLibrary/company/ads", { pageId: r.page.page_id, status: "ACTIVE" }).catch(() => null);
    const ads = (active?.results ?? []) as any[];
    const urls = ads.flatMap(a => [a.snapshot?.link_url, ...(a.snapshot?.extra_links ?? [])]);
    const hit = pointsAtOwner(urls, owner);
    if (hit) {
      pick = { r, matchedBy: `${r.reason}; its active ads link to ${linkedHosts([hit])[0] ?? hit}`, confirmed: true };
      break;
    }
    if (ads.length) elsewhere.push(`${r.page.page_id}: "${r.page.name}" (ads link to ${linkedHosts(urls).join(", ") || "no URL"})`);
  }
  // No ad proof: trust a handle the site itself links, then an exact-name page (flagged unconfirmed).
  if (!pick) {
    const strong = ranked.find(r => r.strong);
    const fallback = ranked.find(r => !elsewhere.some(e => e.startsWith(`${r.page.page_id}:`)) && norm(r.page.name) === norm(brand));
    if (strong) pick = { r: strong, matchedBy: `${strong.reason} (couldn't confirm via ads, but the site links this account)`, confirmed: true };
    else if (fallback) pick = { r: fallback, matchedBy: `${fallback.reason} (name only — no live ads to confirm it's theirs)`, confirmed: false };
  }
  found.namesakes = [...seen.values()].filter(p => norm(p.name) === norm(brand) && p.page_id !== pick?.r.page.page_id).length;
  if (!pick) {
    store.unknown({
      channel: "paid_meta",
      reason: `No Meta page provably belongs to ${target.domain ?? brand}${elsewhere.length ? `; same-name pages advertise elsewhere: ${elsewhere.slice(0, 3).map(e => e.split(": ")[1]).join("; ")}` : ranked.length ? "" : " (no page matched the name)"}. If you know their page, pass --handle facebook=<page alias> or --handle instagram=<handle>`,
      manualCheck: manual,
    });
    found.metaPage = null;
    return null;
  }
  const p = pick.r.page;
  found.metaPage = { id: p.page_id, name: String(p.name ?? brand), alias: p.page_alias || undefined, ig: p.ig_username || undefined, igFollowers: p.ig_followers ?? undefined, likes: p.likes ?? undefined, matchedBy: pick.matchedBy, confirmed: pick.confirmed };
  // The confirmed page names its Instagram: better than any search hit.
  if (pick.confirmed && p.ig_username) setHandle(found, "instagram", p.ig_username, "meta_page");
  if (pick.confirmed && p.page_alias) setHandle(found, "facebook", p.page_alias, "meta_page");
  ctx.log(`  meta page: ${found.metaPage.name} (${found.metaPage.id}) — ${clip(pick.matchedBy, 120)}`);
  return found.metaPage;
}

/** Advertiser names on the domain's Google ads (same call paid.ts makes, so it's cached for it). */
export async function resolveAdvertisers(ctx: Ctx): Promise<string[]> {
  const sc = ctx.sc;
  if (!sc || !ctx.target.domain || !sc.can(1)) return [];
  const res = await sc.get<any>("/v1/google/company/ads", { domain: ctx.target.domain }).catch(() => null);
  const names = [...new Set(((res?.ads ?? []) as any[]).map(a => String(a.advertiserName ?? "").trim()).filter(Boolean))].slice(0, 10);
  ctx.found.advertisers = names;
  return names;
}

// ------------------------------------------------------- social verification

/** Links and bio text an account publishes about itself, per platform response shape (read defensively). */
export function profileSignals(platform: "x" | "instagram" | "linkedin" | "youtube" | "tiktok", res: any): { links: string[]; bio: string } {
  const s = (x: unknown) => (typeof x === "string" ? x : "");
  switch (platform) {
    case "x": {
      const l = res?.legacy ?? {};
      return { links: [...(l.entities?.url?.urls ?? []), ...(l.entities?.description?.urls ?? [])].map((u: any) => s(u?.expanded_url)).concat(s(l.url)).filter(Boolean), bio: s(l.description) };
    }
    case "instagram": {
      const u = res?.data?.user ?? res?.user ?? {};
      return { links: [s(u.external_url), ...((u.bio_links ?? []) as any[]).map(b => s(b?.url))].filter(Boolean), bio: s(u.biography) };
    }
    case "linkedin":
      // Only the website field: descriptions say things like "not affiliated with acme.com".
      return { links: [s(res?.website)].filter(Boolean), bio: "" };
    case "youtube":
      return { links: ((res?.links ?? []) as any[]).map(x => s(typeof x === "string" ? x : x?.url ?? x?.link)).filter(Boolean), bio: s(res?.description) };
    case "tiktok":
      return { links: [s(res?.user?.bioLink?.link)].filter(Boolean), bio: s(res?.user?.signature) };
  }
}

export interface AccountCheck {
  ok: boolean;
  /** Human-readable reason, quoted in evidence or the Unknown. */
  why: string;
}

/** Does this profile point at the owner? Links first, then a bare domain in the bio. */
export function checkAccount(platform: Parameters<typeof profileSignals>[0], res: any, owner: Owner): AccountCheck {
  if (!res) return { ok: false, why: "profile could not be fetched to confirm it" };
  const { links, bio } = profileSignals(platform, res);
  const hit = pointsAtOwner([...links, ...(platform === "linkedin" ? [] : [bio])], owner);
  const target = owner.domain ?? (owner.appStoreIds?.[0] ? `app id${owner.appStoreIds[0]}` : "the site");
  if (hit) return { ok: true, why: `profile links to ${linkedHosts([hit])[0] ?? hit}` };
  const hosts = linkedHosts(links);
  return { ok: false, why: `profile doesn't link to ${target}${hosts.length ? ` (links to ${hosts.join(", ")})` : ""}${bio ? `; bio: "${clip(bio, 90)}"` : ""}` };
}
