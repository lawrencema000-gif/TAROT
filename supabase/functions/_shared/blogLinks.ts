/**
 * Legacy blog links (public-seo-02, WP-P3-09).
 *
 * Until 2026-11 the daily blog's prompt named seven "/more/..." paths that were
 * never pages. Posts carry them in four forms: a descriptive link
 * (<a href="/more/quick">quick AI reading</a>), a link whose text is the bare
 * path (at <a href="/more/quick">/more/quick</a>), "[/more/x]" and
 * "at /more/x" in the prose. Each sentence around a bare path already names
 * the feature, so a bare path is removed with the "at", "via" or "from" that
 * leads into it; a descriptive link gets its page, and a plain /readings link
 * whose text names a More systems or Feng Shui feature gets that tab.
 *
 * Pure (no imports): the generator (Deno) and the vitest goldens share it. The
 * migration 20261207175858_blog_links_to_real_pages.sql and the /more/* 301s in
 * public/_redirects and netlify.toml hold the same map. Unknown same-site links
 * are left to daily-seo-blog-generator/internal-links.ts (they become /readings).
 */

/** The paths the generator's prompt named until 2026-11 (none is a route), and where each now goes. */
export const LEGACY_FEATURE_PATHS: Readonly<Record<string, string>> = {
  "/more/quick": "/ai/quick",
  "/more/soulmate": "/soulmate-score",
  "/more/feng-shui": "/readings?tab=fengshui",
  "/more/dream": "/readings?tab=systems",
  "/more/partner": "/readings?tab=systems",
  "/more/human-design": "/readings?tab=systems",
  "/more/bazi": "/readings?tab=systems",
};

/** Where any other /more/* path goes (the redirects only). */
export const LEGACY_FALLBACK_PATH = "/readings";

/**
 * The Readings tabs a post may link to, listed in the generator's prompt next
 * to internal-links.ts APP_LINKS (fixInternalLinks drops the query before its
 * check, so these pass). Only tabs in ReadingsPage LINKABLE; no premium system.
 */
export const BLOG_TAB_LINKS: ReadonlyArray<readonly [string, string]> = [
  ["/readings?tab=systems", "the More systems tab: the dream interpreter, BaZi, Human Design, partner compatibility, I Ching and runes"],
  ["/readings?tab=fengshui", "the Feng Shui tools"],
];

/** A legacy path as a reader could see it printed in a post. */
const BARE_PATH = "/more/[a-z-]+";
/**
 * The word that leads into a bare path, removed with it: "tool at /more/x",
 * "via /more/x", "a fast nudge from /more/x" (left behind, "from" would end
 * the sentence: "a fast nudge from."). The migration's two patterns use the
 * same three words.
 */
const LEAD_IN = "(?:\\s+(?:at|via|from))?";

/**
 * 1. A link whose text is a bare legacy path, whatever its href (the
 *    2026-11-22 repair moved the hrefs but kept the text), with its lead-in.
 */
const PATH_AS_LINK_TEXT = new RegExp(`${LEAD_IN}\\s*<a href="[^"]*">\\s*${BARE_PATH}\\s*</a>`, "g");
/** 2. A bare legacy path in the prose: " [/more/x]", " at /more/x", " via /more/x", " from /more/x", " /more/x". */
const PATH_IN_PROSE = new RegExp(`${LEAD_IN}\\s+\\[?${BARE_PATH}\\]?(?=[\\s.,;:!?)\\u2014\\u2013<]|$)`, "g");
/** 3. A legacy href (with an optional query or hash). */
const LEGACY_HREF = /href="(\/more\/[a-z-]+)([?#][^"]*)?"/g;

/**
 * 3b. Words in a link's text that name a More systems or Feng Shui feature.
 * 20261122000000 sent every dream, partner, Human Design, BaZi and Feng Shui
 * link to plain /readings (the Tarot tab); the anchor text still says which
 * feature it meant, so a plain /readings link naming one gets its tab. The
 * migration uses the same words (the golden test checks it). Systems first.
 */
export const READINGS_TAB_WORDS: ReadonlyArray<readonly [string, string]> = [
  ["/readings?tab=systems", "dream|partner|compatib|human design|bazi|ba zi|four pillars"],
  ["/readings?tab=fengshui", "feng shui"],
];
const TAB_BY_TEXT = READINGS_TAB_WORDS.map(([href, words]) =>
  [href, new RegExp(`<a href="/readings">([^<]*(?:${words})[^<]*)</a>`, "gi")] as const
);

export interface LegacyLinkFix {
  html: string;
  /** Links whose href moved from a legacy path to its page, or from plain /readings to the tab its text names. */
  rewritten: number;
  /** Bare legacy paths taken out of the prose (as a link's text, "[/more/x]", "at /more/x"). */
  removed: number;
}

/**
 * A generated or stored article with its legacy /more/* links fixed. External
 * links and every other link are untouched. Running it twice changes nothing more.
 */
export function fixLegacyLinks(html: string): LegacyLinkFix {
  let rewritten = 0;
  let removed = 0;
  let out = html.replace(PATH_AS_LINK_TEXT, () => {
    removed++;
    return "";
  });
  out = out.replace(PATH_IN_PROSE, () => {
    removed++;
    return "";
  });
  out = out.replace(LEGACY_HREF, (_whole, path: string) => {
    rewritten++;
    return `href="${LEGACY_FEATURE_PATHS[path] ?? LEGACY_FALLBACK_PATH}"`;
  });
  for (const [href, pattern] of TAB_BY_TEXT) {
    out = out.replace(pattern, (_whole, text: string) => {
      rewritten++;
      return `<a href="${href}">${text}</a>`;
    });
  }
  return { html: out, rewritten, removed };
}
