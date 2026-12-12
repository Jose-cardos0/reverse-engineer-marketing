// Heuristic scan of ad/landing copy for health and weight-loss claims that draw
// FTC/FDA scrutiny (disease treatment, guaranteed loss, "detox", "miracle"…).
// This is a signal for an analyst, NOT legal advice: a match is a phrase worth a
// human look, not a ruling. Patterns are intentionally broad; false positives are
// fine because every hit shows the exact quote it fired on.
export interface ClaimHit {
  category: string;
  /** The matched phrase, for the evidence quote. */
  quote: string;
}

export interface ClaimFinding {
  category: string;
  why: string;
  count: number;
  examples: string[];
}

interface Rule {
  category: string;
  why: string;
  re: RegExp;
}

const RULES: Rule[] = [
  { category: "disease treatment", why: "Claiming to treat, cure, prevent or reverse a disease turns a supplement into an unapproved drug (FDA).", re: /\b(cure|cures|curing|treat|treats|treating|prevent|prevents|preventing|reverse|reverses|reversing|heal|heals|healing)\b[^.?!]{0,40}\b(cancer|diabetes|alzheimer'?s|arthritis|hypertension|blood pressure|cholesterol|heart disease|depression|anxiety|infection|virus|covid|disease|illness|condition|tumou?rs?)\b/i },
  { category: "parasites / detox", why: "Parasite/detox/cleanse claims are classic FTC targets for supplements.", re: /\b(parasites?|detox(?:es|ify|ifying)?|cleanse[sd]?|flush out|toxins?|purge)\b/i },
  { category: "weight / size loss", why: "Quantified or rapid weight/size-loss promises need competent, reliable scientific evidence (FTC).", re: /\b(lose|drop|shed|melt(?:s|ed)?|burn)\b[^.?!]{0,24}\b(\d+\s*(?:lbs?|pounds?|kgs?|kilos?|inches|sizes?|dress sizes?)|belly fat|body fat|weight)\b|\b\d+\s*(?:lbs?|pounds?|kgs?)\s*(?:in|per)\s*\d*\s*(?:days?|weeks?|month)/i },
  { category: "guarantee / absolute", why: "Guaranteed results and absolute-safety claims are presumptively deceptive for health products.", re: /\b(guaranteed?|100%\s*(?:safe|effective|natural|guaranteed)|no side ?effects|zero side ?effects|completely safe|risk[- ]free results)\b/i },
  { category: "miracle / hype", why: "“Miracle/breakthrough” framing signals an over-claim an analyst should verify.", re: /\b(miracle|miraculous|magic|breakthrough|secret (?:cure|remedy)|doctors? hate|one weird trick|melts? away)\b/i },
  { category: "false authority", why: "“FDA approved / clinically proven” on a supplement is usually unsubstantiated (supplements aren’t FDA-approved).", re: /\b(fda[- ]approved|clinically proven|scientifically proven|doctor[- ]approved|patented formula)\b/i },
  { category: "immune / big-organ claims", why: "Strong immune/heart/brain/blood-sugar effect claims edge toward disease claims.", re: /\b(boosts?|supercharges?|restores?|repairs?|unclogs?)\b[^.?!]{0,30}\b(immune system|arteries|heart|brain|liver|blood sugar|metabolism)\b/i },
];

/** Scan one string; returns every rule that fired, with the matched phrase. */
export function scanClaims(text: string): ClaimHit[] {
  const t = (text ?? "").replace(/\s+/g, " ").trim();
  if (!t) return [];
  const hits: ClaimHit[] = [];
  for (const r of RULES) {
    const m = t.match(r.re);
    if (m) hits.push({ category: r.category, quote: m[0].trim().slice(0, 120) });
  }
  return hits;
}

/** Aggregate findings across many copy strings (ad bodies, titles, landing text). */
export function scanCopy(texts: string[]): ClaimFinding[] {
  const by = new Map<string, { why: string; count: number; examples: Set<string> }>();
  for (const text of texts) {
    for (const hit of scanClaims(text)) {
      const rule = RULES.find(r => r.category === hit.category)!;
      const f = by.get(hit.category) ?? { why: rule.why, count: 0, examples: new Set<string>() };
      f.count++;
      if (f.examples.size < 4) f.examples.add(hit.quote);
      by.set(hit.category, f);
    }
  }
  return [...by.entries()]
    .map(([category, f]) => ({ category, why: f.why, count: f.count, examples: [...f.examples] }))
    .sort((a, b) => b.count - a.count);
}
