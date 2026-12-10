import { describe, expect, it } from "vitest";
import { scorecard } from "../src/analyze/scorecard.js";
import { EvidenceStore } from "../src/evidence.js";
import { collapseRepeats, extractAppIds, extractPeople, extractSocials, extractUtms, pageFacts, pickKeyPages, pricingSignals } from "../src/sources/html.js";
import { analyzeSitemap, blockedStatus, parseRobots, parseSitemap } from "../src/sources/seo.js";
import { detectTags, mergeTags } from "../src/sources/tracking.js";
import { brandFromDomain, parseTarget, sameSite } from "../src/target.js";
import { validateReport } from "../src/report/validate.js";
import { perWeek } from "../src/http.js";
import { checkAccount, linkedHosts, pointsAtOwner, profileSignals, rankMetaPages } from "../src/sources/accounts.js";
import { adAccountHints, isAmbiguous, mergeFounders, nearBrand } from "../src/sources/people.js";
import { scanClaims, scanCopy } from "../src/analyze/compliance.js";
import { pickMedia } from "../src/media.js";
import { compareRuns, renderCompare, compareHighlights } from "../src/report/compare.js";
import { mdToHtml } from "../src/report/dossier.js";
import { mediaTypeFor, shotsFromMedia, visionEvidence } from "../src/analyze/vision.js";
import { languageDirective } from "../src/analyze/synthesize.js";

describe("target", () => {
  it("parses domains, URLs and store links", () => {
    expect(parseTarget("notion.so")).toMatchObject({ kind: "website", domain: "notion.so", url: "https://notion.so", brand: "Notion" });
    expect(parseTarget("https://www.linear.app/pricing")).toMatchObject({ domain: "linear.app", url: "https://www.linear.app" });
    expect(parseTarget("https://apps.apple.com/us/app/cal-ai/id6480417616")).toMatchObject({ kind: "app_store", appleId: "6480417616" });
    expect(parseTarget("https://play.google.com/store/apps/details?id=com.foo.bar")).toMatchObject({ kind: "play_store", playId: "com.foo.bar" });
    expect(() => parseTarget("not a url")).toThrow();
  });
  it("derives a brand from the registrable label", () => {
    expect(brandFromDomain("app.notion.so")).toBe("Notion");
    expect(brandFromDomain("getcal.com")).toBe("Cal");
    expect(brandFromDomain("shop.example.co.uk")).toBe("Example");
  });
  it("compares sites ignoring www and subdomains", () => {
    expect(sameSite("https://www.notion.so/x", "notion.so")).toBe(true);
    expect(sameSite("help.notion.so", "notion.so")).toBe(true);
    expect(sameSite("notion.com", "notion.so")).toBe(false);
  });
});

describe("tracking", () => {
  const html = `
    <script>fbq('init', '123456789012345');</script>
    <script async src="https://www.googletagmanager.com/gtag/js?id=G-ABC123XYZ"></script>
    <script>gtag('config','AW-1234567890');</script>
    <script>ttq.load('C9ABCDEF1234567890');</script>
    <script src="https://r.wdfl.co/rw.js"></script>
    <script src="https://www.googletagmanager.com/gtm.js?id=GTM-ABCD12"></script>`;
  it("finds pixels with ids", () => {
    const tags = detectTags(html);
    const by = Object.fromEntries(tags.map(t => [t.id, t]));
    expect(by.meta_pixel?.ids).toEqual(["123456789012345"]);
    expect(by.google_ads?.ids).toEqual(["AW-1234567890"]);
    expect(by.tiktok_pixel?.ids).toEqual(["C9ABCDEF1234567890"]);
    expect(by.ga4?.ids).toEqual(["G-ABC123XYZ"]);
    expect(by.gtm?.ids).toEqual(["GTM-ABCD12"]);
    expect(by.rewardful?.implies).toBe("affiliate");
  });
  it("merges page and GTM findings", () => {
    const merged = mergeTags(detectTags(html), detectTags("snap.licdn.com/li.lms-analytics/insight.min.js _linkedin_partner_id = '998877';", "GTM-ABCD12"));
    const li = merged.find(t => t.id === "linkedin_insight");
    expect(li?.foundIn).toEqual(["GTM-ABCD12"]);
    expect(li?.ids).toEqual(["998877"]);
  });
});

describe("html", () => {
  const links = [
    "https://www.tiktok.com/@acmehq?lang=en",
    "https://instagram.com/acme/",
    "https://www.instagram.com/p/XYZ/",
    "https://twitter.com/intent/tweet?url=x",
    "https://x.com/AcmeHQ",
    "https://www.linkedin.com/company/acme-inc/",
    "https://www.linkedin.com/in/jane-founder/",
    "https://www.youtube.com/@acme",
    "https://apps.apple.com/us/app/acme/id123456789",
    "https://play.google.com/store/apps/details?id=com.acme.app",
    "https://partner.com/?utm_source=acme&utm_medium=referral&utm_campaign=launch",
  ];
  it("extracts socials, people, apps, utms", () => {
    expect(extractSocials(links)).toMatchObject({ tiktok: "acmehq", instagram: "acme", x: "AcmeHQ", linkedin: "acme-inc", youtube: "@acme" });
    expect(extractPeople(links)).toEqual(["https://www.linkedin.com/in/jane-founder"]);
    expect(extractAppIds(links)).toEqual({ apple: ["123456789"], play: ["com.acme.app"] });
    expect(extractUtms(links)[0]).toMatchObject({ source: "acme", medium: "referral", campaign: "launch" });
  });
  it("picks key pages on the same site", () => {
    const pages = pickKeyPages("https://acme.com", ["/pricing", "/about-us", "https://acme.com/affiliates", "https://other.com/pricing", "/blog/post-1", "/vs/rival"]);
    expect(pages).toMatchObject({ pricing: "https://acme.com/pricing", about: "https://acme.com/about-us", affiliate: "https://acme.com/affiliates", blog: "https://acme.com/blog/post-1", compare: "https://acme.com/vs/rival" });
  });
  it("reads page facts and JSON-LD", () => {
    const f = pageFacts(
      `<html lang="en"><head><title>Acme | Do X</title><meta name="description" content="desc"><meta property="og:site_name" content="Acme">
       <script type="application/ld+json">{"@type":"SoftwareApplication","aggregateRating":{"ratingValue":"4.8","ratingCount":"1200"},"sameAs":["https://x.com/acme"]}</script></head>
       <body><h1>Ship faster</h1><a class="btn" href="/signup">Start free trial</a><button>Book a demo</button></body></html>`,
      "https://acme.com",
    );
    expect(f).toMatchObject({ title: "Acme | Do X", siteName: "Acme", h1: ["Ship faster"], lang: "en", rating: { value: 4.8, count: 1200 } });
    expect(f.ctas).toEqual(expect.arrayContaining(["Start free trial", "Book a demo"]));
    expect(f.sameAs).toContain("https://x.com/acme");
  });
  it("collapses animated repeated headlines", () => {
    expect(collapseRepeats("Ship fasterShip fasterShip faster")).toBe("Ship faster");
    expect(collapseRepeats("Go go")).toBe("Go go");
  });
  it("reads pricing signals", () => {
    const p = pricingSignals("Free plan forever. Pro $12/user per month billed annually, save 20%. 14-day free trial. Enterprise: contact sales.");
    expect(p).toMatchObject({ freePlan: true, freeTrial: true, trialDays: 14, perSeat: true, annualDiscount: true, contactSales: true });
    expect(p.prices[0]).toContain("$12");
  });
});

describe("seo", () => {
  it("parses robots AI stance", () => {
    const r = parseRobots("User-agent: GPTBot\nDisallow: /\n\nUser-agent: *\nDisallow: /admin\nSitemap: https://a.com/sitemap.xml");
    expect(r.aiBots.GPTBot).toBe("blocked");
    expect(r.aiBots.ClaudeBot).toBe("unspecified");
    expect(r.sitemaps).toEqual(["https://a.com/sitemap.xml"]);
  });
  it("parses sitemap indexes and url sets", () => {
    expect(parseSitemap("<sitemapindex><sitemap><loc>https://a.com/s1.xml</loc></sitemap></sitemapindex>").children).toEqual(["https://a.com/s1.xml"]);
    expect(parseSitemap("<urlset><url><loc>https://a.com/a</loc><lastmod>2026-10-01</lastmod></url></urlset>").urls).toEqual([{ loc: "https://a.com/a", lastmod: "2026-10-01" }]);
  });
  it("spots programmatic families and comparison pages", () => {
    const now = Date.parse("2026-10-18");
    const urls = [
      ...Array.from({ length: 120 }, (_, i) => ({ loc: `https://a.com/integrations/app-${i}` })),
      ...Array.from({ length: 30 }, (_, i) => ({ loc: `https://a.com/compare/a-vs-tool${i}` })),
      ...Array.from({ length: 10 }, (_, i) => ({ loc: `https://a.com/blog/post-${i}`, lastmod: "2026-10-10" })),
      { loc: "https://a.com/de/pricing/x" },
    ];
    const a = analyzeSitemap(urls, now);
    expect(a.sections.find(s => s.path === "/integrations")?.programmatic).toBe(true);
    expect(a.patterns.comparison).toBe(30);
    expect(a.blogPostsLast30d).toBe(10);
    expect(a.locales).toEqual(["de"]);
  });
});

describe("scorecard + validator", () => {
  it("never treats a missing source as 'none'", () => {
    const store = new EvidenceStore();
    store.add({ source: "tracking", kind: "observation", title: "Ad/attribution pixels: Meta Pixel", data: { pixels: [{ id: "meta_pixel", name: "Meta Pixel" }] } });
    store.unknown({ channel: "paid_google", reason: "SCRAPECREATORS_API_KEY not set" });
    const card = Object.fromEntries(scorecard(store).map(c => [c.channel, c]));
    expect(card.paid_meta).toMatchObject({ status: "likely", strength: 1 });
    expect(card.paid_google).toMatchObject({ status: "unknown" });
  });
  it("flags dangling citations and invented spend", () => {
    const bundle = { evidence: [{ id: "E1" }, { id: "E2" }] as any, unknowns: [] };
    const md = "# How X\n## TL;DR\n- a [E1]\n- b [E9]\n- c [E2]\n## Paid\nThey spend $50k/month in ad spend [E1]";
    const v = validateReport(md, bundle);
    expect(v.ok).toBe(false);
    expect(v.checks.find(c => c.name === "citations resolve")?.detail).toContain("E9");
    expect(v.checks.find(c => c.name === "no invented spend")?.ok).toBe(false);
  });
});

describe("identity", () => {
  it("extracts founder names from prose and rejects non-names", async () => {
    const { extractFounderNames, looksLikeName } = await import("../src/sources/html.js");
    expect(extractFounderNames("Cal AI was founded by Zach Yadegari, Henry Langmack and Blake Anderson in 2024.", "Cal AI").map(f => f.name)).toEqual(["Zach Yadegari", "Henry Langmack", "Blake Anderson"]);
    expect(extractFounderNames("Ivan Zhao, Co-founder & CEO. Read More", "Notion")).toEqual([{ name: "Ivan Zhao", role: "Co-founder & CEO" }]);
    expect(looksLikeName("Our Team")).toBe(false);
    expect(looksLikeName("I's Teen")).toBe(false);
    expect(extractFounderNames("Cal AI's Teen Founder Zach Yadegari", "Cal AI").map(f => f.name)).not.toContain("I's Teen");
    expect(looksLikeName("Cal AI", "Cal AI")).toBe(false);
  });
  it("reads logos and JSON-LD founders", () => {
    const f = pageFacts(
      `<head><link rel="apple-touch-icon" sizes="180x180" href="/apple.png"><link rel="icon" href="/favicon.ico"><meta property="og:image" content="https://a.com/og.png">
       <script type="application/ld+json">{"@type":"Organization","logo":"https://a.com/logo.png","founder":[{"@type":"Person","name":"Jane Doe"}]}</script></head><body></body>`,
      "https://a.com",
    );
    expect(f.logos.map(l => l.source)).toEqual(expect.arrayContaining(["apple-touch-icon", "icon", "og-image", "jsonld"]));
    expect(f.jsonLdFounders).toEqual([{ name: "Jane Doe", role: "Founder", url: undefined }]);
  });
  it("ranks square marks above banners and merges founder sources", async () => {
    const { rankLogos } = await import("../src/sources/identity.js");
    const { mergeFounders } = await import("../src/sources/people.js");
    const ranked = rankLogos([{ url: "og", source: "og-image" }, { url: "touch", source: "apple-touch-icon", size: 180 }, { url: "li", source: "linkedin" }], "a.com");
    expect(ranked.map(l => l.source)).toEqual(["apple-touch-icon", "linkedin", "og-image", "favicon"]);
    const merged = mergeFounders([
      { name: "Zach Yadegari", source: "google_snippet", role: "Founder" },
      { name: "Zach Yadegari", source: "linkedin_search", role: "Co-Founder & CEO", linkedin: "https://linkedin.com/in/z" },
      { name: "Some Person", source: "website_text" },
    ]);
    expect(merged[0]).toMatchObject({ name: "Zach Yadegari", role: "Co-Founder & CEO", confidence: "high", linkedin: "https://linkedin.com/in/z" });
    expect(merged[1]?.confidence).toBe("low");
  });
});

describe("reddit", () => {
  it("matches the brand on word boundaries and flags affiliated posts", async () => {
    const { mentions, classifyPost } = await import("../src/sources/reddit.js");
    expect(mentions("I tried Cal AI for a month", "Cal AI")).toBe(true);
    expect(mentions("local airport delays", "Cal AI")).toBe(false);
    expect(mentions("check calai.app", "Cal AI", "calai.app")).toBe(true);
    const p = classifyPost({ id: "1", subreddit: "SideProject", title: "I built Cal AI, an app that counts calories from a photo", selftext: "", author: "zach", score: 40, num_comments: 12, url: "https://reddit.com/r/x/1" }, "Cal AI");
    expect(p).toMatchObject({ selfPromo: true, affiliated: true });
    expect(classifyPost({ id: "2", subreddit: "x", title: "MyFitnessPal vs Cal AI?", selftext: "", author: "u", url: "u" }, "Cal AI")).toMatchObject({ comparison: true, affiliated: false });
    expect(classifyPost({ id: "3", subreddit: "x", title: "unrelated", selftext: "", author: "u", url: "u" }, "Cal AI")).toBeNull();
  });
});

describe("security", () => {
  it("blocks private, loopback and non-http targets", async () => {
    const { assertPublicUrl } = await import("../src/http.js");
    for (const bad of ["http://localhost:4321/api/status", "http://127.0.0.1/", "http://10.0.0.5/", "http://192.168.1.1/", "http://169.254.169.254/latest/meta-data", "http://[::1]/", "http://172.20.0.1/", "file:///etc/passwd", "http://router.local/", "http://intranet/"])
      expect(() => assertPublicUrl(bad), bad).toThrow();
    expect(assertPublicUrl("https://notion.so/").hostname).toBe("notion.so");
    expect(() => parseTarget("localhost:4321")).toThrow();
  });
  it("rejects model names that look like CLI flags", async () => {
    const { writeReport } = await import("../src/engines.js");
    await expect(writeReport("claude-code", {} as any, { model: "--dangerously-skip-permissions" })).rejects.toThrow("Invalid model name");
  });
});

describe("app store link forensics", () => {
  it("counts custom product pages and campaign tokens", async () => {
    const { appStoreLinkStats } = await import("../src/sources/paid.js");
    const st = appStoreLinkStats([
      "https://apps.apple.com/app/id123?ppid=aaa-111&ct=meta_ugc_q4&pt=999",
      "http://itunes.apple.com/app/id123?ppid=aaa-111",
      "https://apps.apple.com/app/id123?ppid=bbb-222&trybe=x1",
      "https://example.com/?utm_source=fb",
      null,
    ]);
    expect(st.linksToAppStore).toBe(3);
    expect(st.customProductPages).toEqual({ "aaa-111": 2, "bbb-222": 1 });
    expect(st.campaignTokens).toEqual({ meta_ugc_q4: 1 });
    expect(st.otherParams).toEqual({ trybe: 1 });
  });
});

describe("diff", () => {
  it("reports metric deltas, channel changes, repositioning and new content", async () => {
    const { diffRuns } = await import("../src/report/diff.js");
    const base = (at: string, total: number, live: number, h1: string, ids: string[], status: string) =>
      ({
        generatedAt: at,
        brand: "Acme",
        harness: { version: "2", sha: "x" },
        evidence: [
          { id: "E1", source: "meta_ads", kind: "observation", title: "Meta ads", data: { totalInLibrary: total, activeNow: live } },
          { id: "E2", source: "website", kind: "observation", title: "Homepage positioning: x", data: { h1: [h1] } },
        ],
        scorecard: [{ channel: "paid_meta", status, strength: 2, signal: "", evidence: [] }],
        content: ids.map(id => ({ id, platform: "meta_ads", kind: "ad", url: `https://x/${id}` })),
      }) as any;
    const d = diffRuns(base("2026-10-01", 100, 10, "old pitch", ["a", "b"], "dormant"), base("2026-10-18", 130, 25, "new pitch", ["b", "c", "d"], "active"));
    expect(d.metrics.find(m => m.name === "Meta ads in library")).toMatchObject({ before: 100, after: 130, delta: 30 });
    expect(d.channels[0]).toMatchObject({ before: "dormant 2/3", after: "active 2/3" });
    expect(d.positioning).toEqual({ before: "old pitch", after: "new pitch" });
    expect(d.content[0]).toMatchObject({ platform: "meta_ads", removed: 1 });
    expect(d.content[0]!.added.map(a => a.url)).toEqual(["https://x/c", "https://x/d"]);
  });
});

describe("sitemap freshness reliability", () => {
  it("flags a uniform lastmod (deploy stamp) and stops trusting cadence", () => {
    const now = Date.parse("2026-12-10");
    const urls = [
      ...Array.from({ length: 60 }, (_, i) => ({ loc: `https://a.com/pages/p-${i}`, lastmod: "2026-11-30" })),
      ...Array.from({ length: 5 }, (_, i) => ({ loc: `https://a.com/blog/real-${i}`, lastmod: `2026-12-0${i + 1}` })),
    ];
    const a = analyzeSitemap(urls, now);
    expect(a.freshnessReliable).toBe(false);
    expect(a.uniformLastmod).toMatchObject({ date: "2026-11-30", count: 60 });
    expect(a.blogPostsLast90d).toBe(0);
    expect(a.sections.every(s => s.freshLast90d === 0)).toBe(true);
  });
  it("trusts spread-out lastmods", () => {
    const now = Date.parse("2026-12-10");
    const urls = Array.from({ length: 40 }, (_, i) => ({ loc: `https://a.com/blog/post-${i}`, lastmod: `2026-${String(1 + (i % 11)).padStart(2, "0")}-15` }));
    const a = analyzeSitemap(urls, now);
    expect(a.freshnessReliable).toBe(true);
    expect(a.uniformLastmod).toBeUndefined();
  });
});

describe("blockedStatus", () => {
  it("treats bot walls as blocked, real pages as not", () => {
    expect(blockedStatus({ status: 429, body: "" })).toBe(429);
    expect(blockedStatus({ status: 403, body: "" })).toBe(403);
    expect(blockedStatus({ status: 200, body: "<html>Just a moment...<div class=cf-chl></div>" })).toBe("challenge");
    expect(blockedStatus({ status: 200, body: "Vercel Security Checkpoint" })).toBe("challenge");
    expect(blockedStatus({ status: 200, body: "<urlset><url><loc>https://a.com/</loc></url></urlset>" })).toBeNull();
  });
});

describe("perWeek", () => {
  it("returns null for a one-day burst (the API returns only the latest ~12 posts)", () => {
    const day = 1_700_000_000;
    expect(perWeek(Array.from({ length: 12 }, (_, i) => day + i * 60))).toBeNull();
  });
  it("counts intervals, not posts, over the real span", () => {
    const day = 86_400;
    // 5 posts, one a week apart: 4 intervals over 28 days → exactly 1/week.
    expect(perWeek([0, 7 * day, 14 * day, 21 * day, 28 * day])).toBe(1);
  });
  it("needs at least two posts", () => {
    expect(perWeek([1_700_000_000])).toBeNull();
    expect(perWeek([])).toBeNull();
  });
});

describe("account ownership", () => {
  const owner = { domain: "resilia.shop", appStoreIds: ["6480417616"] };
  it("matches a link or bare domain to the owner, and apple ids", () => {
    expect(pointsAtOwner(["https://resilia.shop/products/oregano"], owner)).toBeTruthy();
    expect(pointsAtOwner(["check out resilia.shop today"], owner)).toBeTruthy();
    expect(pointsAtOwner(["https://apps.apple.com/us/app/x/id6480417616"], owner)).toBeTruthy();
    expect(pointsAtOwner(["https://linktr.ee/resiliaband"], owner)).toBeNull();
  });
  it("lists the hosts an account links to", () => {
    expect(linkedHosts(["https://linktr.ee/resiliaband", "https://www.resilia.com/x"])).toEqual(["linktr.ee", "resilia.com"]);
  });
  it("reads self-published links per platform shape", () => {
    expect(profileSignals("x", { legacy: { entities: { url: { urls: [{ expanded_url: "https://resilia.shop" }] } }, description: "wellness" } }).links).toContain("https://resilia.shop");
    expect(profileSignals("tiktok", { user: { signature: "Post-hardcore from Orlando FL", bioLink: { link: "https://linktr.ee/resiliaband" } } }).bio).toContain("Post-hardcore");
    expect(profileSignals("linkedin", { website: "https://www.resilia.com" }).links).toEqual(["https://www.resilia.com"]);
  });
  it("accepts an account that points home and rejects a namesake", () => {
    const real = checkAccount("x", { legacy: { entities: { url: { urls: [{ expanded_url: "https://resilia.shop" }] } } } }, owner);
    expect(real.ok).toBe(true);
    const band = checkAccount("x", { legacy: { entities: { url: { urls: [{ expanded_url: "https://linktr.ee/resiliaband" }] } }, description: "Post-Hardcore band from FL" } }, owner);
    expect(band.ok).toBe(false);
    expect(band.why).toContain("linktr.ee");
    expect(checkAccount("instagram", null, owner).ok).toBe(false);
  });
});

describe("meta page resolution", () => {
  const cands = [
    { page_id: "1", name: "Resilia", ig_username: "resilia101", page_alias: "resilia101", likes: 64102 },
    { page_id: "2", name: "Resilia", ig_username: "resiliaoregano", page_alias: "", likes: 8982 },
    { page_id: "3", name: "Resilia", ig_username: "resilia", page_alias: "resilia.shop", likes: 264 },
    { page_id: "4", name: "Resilia Energia", ig_username: "resiliaenergia", likes: 1440 },
  ];
  it("prefers the page whose Instagram the site links, over bigger same-name pages", () => {
    const r = rankMetaPages(cands, { brand: "Resilia", domain: "resilia.shop", ig: "resilia", igSource: "linked from the site" });
    expect(r[0]!.page.page_id).toBe("3");
    expect(r[0]!.strong).toBe(true);
  });
  it("without a linked handle, ranks exact-name pages (none strong) and drops unrelated ones", () => {
    const r = rankMetaPages(cands, { brand: "Resilia", domain: "resilia.shop" });
    expect(r.every(x => !x.strong)).toBe(true);
    expect(r.map(x => x.page.page_id)).not.toContain("4");
    expect(r.length).toBe(3);
  });
});

describe("founders: ambiguity + ad account", () => {
  it("downgrades name-search hits when the brand name is shared", () => {
    const hints = [
      { name: "Sevetri Wilson", role: "Founder", source: "google_snippet" as const, url: "u1" },
      { name: "Sevetri Wilson", role: "Founder", source: "linkedin_search" as const, url: "u2" },
    ];
    expect(mergeFounders(hints)[0]!.confidence).toBe("high");
    expect(mergeFounders(hints, { ambiguous: true })[0]!.confidence).toBe("medium");
  });
  it("corroborates a founder whose surname is the ad account name", () => {
    const hints = [{ name: "Johnathan Sack", role: "Founder", source: "linkedin_search" as const }];
    const extra = adAccountHints(hints, ["Sack Consulting Inc", "Random LLC"], "adurl");
    expect(extra).toHaveLength(1);
    expect(extra[0]).toMatchObject({ name: "Johnathan Sack", source: "ad_account" });
    expect(adAccountHints(hints, ["Unrelated Media"], "adurl")).toHaveLength(0);
  });
  it("keeps names near a brand mention, drops far-away ones", () => {
    const far = "x".repeat(140);
    const text = `Resilia was founded by Sevetri Wilson. ${far} Separately, the scheduling platform was founded by Tope Awotona, who has nothing to do with it.`;
    expect(nearBrand(text, "Sevetri Wilson", "Resilia")).toBe(true);
    expect(nearBrand(text, "Tope Awotona", "Resilia")).toBe(false);
  });
  it("flags ambiguity from the namesake count", () => {
    expect(isAmbiguous(0)).toBe(false);
    expect(isAmbiguous(2)).toBe(true);
  });
});

describe("compliance radar", () => {
  it("flags disease, detox, weight-loss, guarantee and false-authority claims with the quote", () => {
    const hits = scanClaims("This miracle softgel helps flush out parasites, lose 20 lbs in 2 weeks, and is FDA-approved with guaranteed results.");
    const cats = hits.map(h => h.category);
    expect(cats).toContain("parasites / detox");
    expect(cats).toContain("weight / size loss");
    expect(cats).toContain("false authority");
    expect(cats).toContain("guarantee / absolute");
    expect(cats).toContain("miracle / hype");
    expect(hits.find(h => h.category === "weight / size loss")!.quote.toLowerCase()).toContain("lose 20 lbs");
  });
  it("does not flag ordinary wellness copy", () => {
    expect(scanClaims("A daily ritual to support your everyday wellness.")).toHaveLength(0);
    expect(scanClaims("")).toHaveLength(0);
  });
  it("aggregates across many strings, counting and sampling", () => {
    const found = scanCopy(["cures cancer", "cures diabetes fast", "just a nice tea"]);
    const disease = found.find(f => f.category === "disease treatment")!;
    expect(disease.count).toBe(2);
    expect(disease.examples.length).toBeLessThanOrEqual(4);
  });
});

describe("report language", () => {
  it("asks for a translated body but English headings, or nothing for en/unknown", () => {
    const d = languageDirective("pt-br");
    expect(d).toContain("Brazilian Portuguese");
    expect(d).toContain("## TL;DR");
    expect(languageDirective("en")).toBeNull();
    expect(languageDirective(undefined)).toBeNull();
    expect(languageDirective("xx")).toBeNull();
  });
});

describe("media picks", () => {
  it("ranks proven long-running ads first, then by platform and views", () => {
    const content: any[] = [
      { id: "a", platform: "youtube", url: "u", thumb: "t", metrics: { views: 999 } },
      { id: "b", platform: "meta_ads", url: "u", video: "v", tags: ["proven (60d+)"], metrics: { runningDays: 90 } },
      { id: "c", platform: "meta_ads", url: "u", video: "v", metrics: { runningDays: 10 } },
      { id: "d", platform: "x", url: "u" },
    ];
    const picks = pickMedia(content, 3).map(p => p.id);
    expect(picks[0]).toBe("b");
    expect(picks).not.toContain("d");
    expect(picks).toHaveLength(3);
  });
});

describe("compare", () => {
  const mk = (brand: string, domain: string, card: any[]) => ({ brand, target: { domain }, generatedAt: "2026-12-10T00:00:00Z", scorecard: card } as any);
  it("builds a union scorecard and marks the leader per channel", () => {
    const a = mk("Cal AI", "calai.app", [{ channel: "paid_meta", status: "unknown", strength: 0, signal: "-" }, { channel: "app_store", status: "active", strength: 3, signal: "1M downloads" }]);
    const b = mk("Resilia", "resilia.shop", [{ channel: "paid_meta", status: "active", strength: 3, signal: "210 live" }, { channel: "seo", status: "active", strength: 3, signal: "2k urls" }]);
    const t = compareRuns([a, b]);
    expect(t.rows.map(r => r.channel)).toEqual(["paid_meta", "app_store", "seo"]);
    const meta = t.rows.find(r => r.channel === "paid_meta")!;
    expect(meta.cells[1]!.strength).toBe(3);
    const md = renderCompare(t);
    expect(md).toContain("Cal AI vs Resilia");
    const hi = compareHighlights(t);
    expect(hi.some(h => h.includes("Resilia leads"))).toBe(true);
    expect(hi.some(h => h.includes("Cal AI leads"))).toBe(true);
  });
});

describe("dossier markdown", () => {
  it("renders headings, lists, tables, links and citations to HTML", () => {
    const html = mdToHtml("# Title\n\nSome **bold** and a [link](https://x.com) and a cite [E12].\n\n- one\n- two\n\n| A | B |\n| --- | --- |\n| 1 | 2 |");
    expect(html).toContain("<h1>Title</h1>");
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain('<a href="https://x.com"');
    expect(html).toContain('<sup class="cite">[E12]</sup>');
    expect(html).toContain("<li>one</li>");
    expect(html).toContain("<table><thead>");
    expect(html).toContain("<td>1</td>");
  });
  it("escapes HTML in content", () => {
    expect(mdToHtml("a <script>alert(1)</script> b")).toContain("&lt;script&gt;");
  });
});

describe("vision helpers", () => {
  it("maps media types and builds shots with frame sheets first", () => {
    expect(mediaTypeFor("x-frames.jpg")).toBe("image/jpeg");
    expect(mediaTypeFor("y.png")).toBe("image/png");
    const bundle: any = { content: [
      { id: "meta:1", url: "u1", platform: "meta_ads", text: "buy now", metrics: { runningDays: 90 } },
      { id: "meta:2", url: "u2", platform: "meta_ads", metrics: { runningDays: 10 } },
    ] };
    const media = [
      { id: "meta:2", thumb: "meta-2-thumb.jpg" },
      { id: "meta:1", frames: "meta-1-frames.jpg", video: "meta-1-video.mp4" },
    ];
    const shots = shotsFromMedia(bundle, media, "/md");
    expect(shots[0]!.id).toBe("meta:1"); // frame sheet before a plain thumb
    expect(shots[0]!.imagePath.replace(/\\/g, "/")).toBe("/md/meta-1-frames.jpg");
    expect(shots[0]!.text).toBe("buy now");
  });
  it("shapes the vision evidence item with a not-watched note", () => {
    const e = visionEvidence([{ id: "meta:1", url: "u", platform: "meta_ads", description: "A UGC testimonial." }], 18);
    expect(e.id).toBe("E18");
    expect(e.source).toBe("vision");
    expect((e.data as any).note).toMatch(/did not hear audio/i);
    expect((e.data as any).creatives).toHaveLength(1);
  });
});
