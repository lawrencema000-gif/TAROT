// @vitest-environment node
/**
 * Blog links lead to real pages (public-seo-02, WP-P3-09).
 *
 * The daily blog's prompt once named seven /more/* paths that were never
 * routes; readers landed on "Page not found". The generator now lists only
 * real pages (internal-links.ts APP_LINKS + blogLinks.ts BLOG_TAB_LINKS), every article passes
 * fixLegacyLinks then fixInternalLinks, the stored posts are cleaned by the
 * migration, and the old URLs answer 301 to their pages.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { BLOG_TAB_LINKS, LEGACY_FEATURE_PATHS, LEGACY_FALLBACK_PATH, READINGS_TAB_WORDS, fixLegacyLinks } from '../../../supabase/functions/_shared/blogLinks';
import { APP_LINKS, fixInternalLinks } from '../../../supabase/functions/daily-seo-blog-generator/internal-links';

const ROOT = join(__dirname, '..', '..', '..');
const read = (...p: string[]) => readFileSync(join(ROOT, ...p), 'utf8');
const APP = read('src', 'App.tsx');
const READINGS = read('src', 'pages', 'ReadingsPage.tsx');
const GENERATOR = read('supabase', 'functions', 'daily-seo-blog-generator', 'index.ts');
const MIGRATION_NAME = readdirSync(join(ROOT, 'supabase', 'migrations')).find((f) => f.endsWith('_blog_links_to_real_pages.sql'));
const MIGRATION = MIGRATION_NAME ? read('supabase', 'migrations', MIGRATION_NAME) : '';

const PROMPT_LINKS = [...APP_LINKS, ...BLOG_TAB_LINKS];

const LINKABLE = (() => {
  const m = READINGS.match(/const LINKABLE[^=]*=\s*new Set<[^>]*>\(\[([\s\S]*?)\]\)/);
  return new Set([...(m?.[1] ?? '').matchAll(/'([^']+)'/g)].map((x) => x[1]));
})();
const routeExists = (pathname: string) => APP.includes(`path: '${pathname}'`) || APP.includes(`path="${pathname}"`);

describe('the pages a post may link to are real', () => {
  it('every prompt link is a route; every ?tab= is linkable from outside', () => {
    expect(LINKABLE.size).toBeGreaterThan(5);
    for (const [path] of PROMPT_LINKS) {
      const [pathname, query] = path.split('?');
      expect(routeExists(pathname), path).toBe(true);
      if (query) {
        const tab = new URLSearchParams(query).get('tab');
        expect(tab && LINKABLE.has(tab), path).toBe(true);
      }
    }
  });

  it('the More systems and Feng Shui tabs are in the prompt; no premium system is linkable', () => {
    const paths = PROMPT_LINKS.map(([p]) => p);
    expect(paths).toContain('/readings?tab=systems');
    expect(paths).toContain('/readings?tab=fengshui');
    for (const premium of ['bazi', 'human-design', 'partner']) expect(LINKABLE.has(premium), premium).toBe(false);
  });

  it('every legacy target is a page the prompt offers; the keys are the seven old paths', () => {
    expect(Object.keys(LEGACY_FEATURE_PATHS).sort()).toEqual(
      ['/more/bazi', '/more/dream', '/more/feng-shui', '/more/human-design', '/more/partner', '/more/quick', '/more/soulmate'],
    );
    const offered = new Set(PROMPT_LINKS.map(([p]) => p));
    for (const target of [...Object.values(LEGACY_FEATURE_PATHS), LEGACY_FALLBACK_PATH]) expect(offered.has(target), target).toBe(true);
  });
});

describe('the generator', () => {
  const code = GENERATOR.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  it('names no /more/ path, not even in a comment, and asks for plain text, not JSON', () => {
    // The whole file, as production check 1 reads the deployed index.ts.
    expect(GENERATOR).not.toContain('/more/');
    expect(GENERATOR).not.toContain('JSON object only');
  });
  it('lists APP_LINKS and BLOG_TAB_LINKS in the prompt and passes every article through both link fixes, legacy first', () => {
    expect(code).toMatch(/INTERNAL LINKS:[^\n]*\n\$\{\[\.\.\.APP_LINKS, \.\.\.BLOG_TAB_LINKS\]\.map/);
    expect(code).toContain('Never write a path as the link text or in the prose');
    const legacy = code.indexOf('fixLegacyLinks(await marked.parse(');
    const internal = code.indexOf('fixInternalLinks(legacy.html)');
    expect(legacy).toBeGreaterThan(0);
    expect(internal).toBeGreaterThan(legacy);
    expect(code).toContain('`<article class="blog-post">\\n${linked.html}\\n</article>`');
    expect(code).toContain('"daily_seo.links_fixed"');
  });
});

/** [input, expected, counts] — sentences from the published posts. */
const GOLDENS: Array<[string, string, { rewritten: number; removed: number }]> = [
  ['<p>Try a <a href="/more/quick">quick AI reading</a> today.</p>', '<p>Try a <a href="/ai/quick">quick AI reading</a> today.</p>', { rewritten: 1, removed: 0 }],
  ['<p>Ask the <a href="/more/dream">AI Dream Interpreter</a>.</p>', '<p>Ask the <a href="/readings?tab=systems">AI Dream Interpreter</a>.</p>', { rewritten: 1, removed: 0 }],
  ['<a href="/more/feng-shui">Feng Shui tool</a>', '<a href="/readings?tab=fengshui">Feng Shui tool</a>', { rewritten: 1, removed: 0 }],
  ['<a href="/more/soulmate">soulmate score</a>', '<a href="/soulmate-score">soulmate score</a>', { rewritten: 1, removed: 0 }],
  ['<a href="/more/unknown">x</a>', '<a href="/readings">x</a>', { rewritten: 1, removed: 0 }],
  [
    'Human Design tools at <a href="/more/human-design">/more/human-design</a> and your daily transits in <a href="/horoscope">horoscope</a>.',
    'Human Design tools and your daily transits in <a href="/horoscope">horoscope</a>.',
    { rewritten: 0, removed: 1 },
  ],
  // The same sentence after 20261122000000 moved the href but kept the text.
  [
    'Human Design tools at <a href="/readings">/more/human-design</a> and your daily transits in <a href="/horoscope">horoscope</a>.',
    'Human Design tools and your daily transits in <a href="/horoscope">horoscope</a>.',
    { rewritten: 0, removed: 1 },
  ],
  ['<strong>quick AI reading</strong> via <a href="/more/quick">/more/quick</a> to reset', '<strong>quick AI reading</strong> to reset', { rewritten: 0, removed: 1 }],
  ['<strong>quick AI reading</strong> via <a href="/ai/quick">/more/quick</a> to reset', '<strong>quick AI reading</strong> to reset', { rewritten: 0, removed: 1 }],
  ['to test next steps <a href="/more/quick">/more/quick</a> or run', 'to test next steps or run', { rewritten: 0, removed: 1 }],
  ['or use the [/more/quick] quick AI reading to reflect.', 'or use the quick AI reading to reflect.', { rewritten: 0, removed: 1 }],
  ['decode and evolve the pattern [/more/dream].', 'decode and evolve the pattern.', { rewritten: 0, removed: 1 }],
  ['synthesize themes over time at /more/dream.', 'synthesize themes over time.', { rewritten: 0, removed: 1 }],
  ['on Arcana at /more/dream—and let', 'on Arcana—and let', { rewritten: 0, removed: 1 }],
  ['Arcana’s Feng Shui tool at /more/feng-shui</p>', 'Arcana’s Feng Shui tool</p>', { rewritten: 0, removed: 1 }],
  // "from" goes with the path too: /blog/personal-kua-number-feng-shui-directions
  // would otherwise read "or get a fast nudge from. For broader self-mapping".
  [
    'Explore Arcana’s Feng Shui tool at <a href="/readings">/more/feng-shui</a>, or get a fast nudge from <a href="/ai/quick">/more/quick</a>. For broader self-mapping',
    'Explore Arcana’s Feng Shui tool, or get a fast nudge. For broader self-mapping',
    { rewritten: 0, removed: 2 },
  ],
  // The same sentence with the path bare in the prose.
  ['or get a fast nudge from [/more/quick]. For broader self-mapping', 'or get a fast nudge. For broader self-mapping', { rewritten: 0, removed: 1 }],
  // 3b: links 20261122000000 sent to plain /readings; the text names the feature.
  ['try <a href="/readings">partner compatibility</a> next', 'try <a href="/readings?tab=systems">partner compatibility</a> next', { rewritten: 1, removed: 0 }],
  ['<a href="/readings">Feng Shui tool</a>', '<a href="/readings?tab=fengshui">Feng Shui tool</a>', { rewritten: 1, removed: 0 }],
  ['<a href="/readings">Dream Interpreter</a> and <a href="/readings">BaZi chart</a>', '<a href="/readings?tab=systems">Dream Interpreter</a> and <a href="/readings?tab=systems">BaZi chart</a>', { rewritten: 2, removed: 0 }],
  ['<a href="/readings">Human Design</a>, <a href="/readings">Four Pillars</a>', '<a href="/readings?tab=systems">Human Design</a>, <a href="/readings?tab=systems">Four Pillars</a>', { rewritten: 2, removed: 0 }],
  ['<a href="/more/feng-shui">feng shui</a> and <a href="/more/xyz">dream journal</a>', '<a href="/readings?tab=fengshui">feng shui</a> and <a href="/readings?tab=systems">dream journal</a>', { rewritten: 3, removed: 0 }],
];
const UNTOUCHED = [
  '<a href="/tarot-meanings/the-fool">The Fool</a>',
  '<a href="/readings?tab=systems">More systems</a>',
  '<a href="/">home</a>',
  '<a href="/horoscope">/horoscope</a>',
  '<a href="https://tarotlife.app">Arcana</a>',
  '<a href="https://example.com/more/dream">external</a>',
  'read more/dream journals',
  '<a href="/readings">tarot readings</a>',
  '<a href="/readings?tab=systems">dream interpreter</a>',
  '<a href="/ai/quick">quick dream reading</a>',
  // "from" goes only with a bare path, never with a descriptive link.
  'or get a fast nudge from <a href="/ai/quick">a quick AI reading</a>.',
];

describe('fixLegacyLinks', () => {
  it.each(GOLDENS)('%s', (input, expected, counts) => {
    const out = fixLegacyLinks(input);
    expect(out.html).toBe(expected);
    expect({ rewritten: out.rewritten, removed: out.removed }).toEqual(counts);
    const again = fixLegacyLinks(out.html);
    expect(again).toEqual({ html: out.html, rewritten: 0, removed: 0 });
  });
  it.each(UNTOUCHED)('leaves %s alone', (html) => {
    expect(fixLegacyLinks(html)).toEqual({ html, rewritten: 0, removed: 0 });
  });
  it('the output then passes the generator guard untouched (every target is a page)', () => {
    for (const [input] of GOLDENS) {
      const legacy = fixLegacyLinks(input).html;
      expect(fixInternalLinks(legacy).rewritten, input).toEqual([]);
    }
  });
});

describe('the migration', () => {
  // Not "sorts last": later packages add later migrations. The run guide's
  // migration rule and `db push --dry-run` keep the order against main.
  it('exists and sorts after 20261122000000, whose links it repairs', () => {
    expect(MIGRATION_NAME).toBeTruthy();
    expect((MIGRATION_NAME ?? '') > '20261122000000_seo_blog_topics_refill_minor_arcana_cartomancy.sql').toBe(true);
  });
  it('maps exactly LEGACY_FEATURE_PATHS', () => {
    const pairs = Object.fromEntries([...MIGRATION.matchAll(/\(\d+, '(\/more\/[a-z-]+)',\s*'([^']+)'\)/g)].map((m) => [m[1], m[2]]));
    expect(pairs).toEqual(LEGACY_FEATURE_PATHS);
    expect(MIGRATION).toContain(`'href="/more/[^"]*"', 'href="${LEGACY_FALLBACK_PATH}"'`);
  });
  it('keeps a backup closed to clients and raises when /more/ is left', () => {
    expect(MIGRATION).toContain('ALTER TABLE public.blog_posts_more_links_backup ENABLE ROW LEVEL SECURITY;');
    expect(MIGRATION).toContain('REVOKE ALL ON public.blog_posts_more_links_backup FROM PUBLIC, anon, authenticated;');
    expect(MIGRATION).toMatch(/INSERT INTO public\.blog_posts_more_links_backup[\s\S]*UPDATE public\.blog_posts/);
    expect(MIGRATION).toMatch(/WHERE content LIKE '%\/more\/%';\s*IF left_over > 0 THEN\s*RAISE EXCEPTION/);
  });

  /** The migration's two patterns, run as JS regexes (PostgreSQL ARE reads these the same way). */
  const sqlPatterns = () => {
    const ms = [...MIGRATION.matchAll(/'(\(\\s\+\(at\|via\|from\)\)\?[^\n]*?)', '', 'g'\)/g)].map((m) =>
      m[1].replace(`' || chr(8212) || chr(8211) || '`, '—–'),
    );
    return ms.map((p) => new RegExp(p, 'g'));
  };
  /** Step 3b: [pattern, target href], in the migration's order. */
  const tabPasses = () =>
    [...MIGRATION.matchAll(/regexp_replace\(content, '(<a href="\/readings">[^']*)', '<a href="([^"]+)">\\1<\/a>', 'gi'\)/g)].map(
      (m) => [new RegExp(m[1], 'gi'), m[2]] as const,
    );
  it('3b uses the same words, targets and order as READINGS_TAB_WORDS, and backs up every post it touches', () => {
    const words = [...MIGRATION.matchAll(/regexp_replace\(content, '<a href="\/readings">\(\[\^<\]\*\(\?:([^)]+)\)\[\^<\]\*\)<\/a>', '<a href="([^"]+)">/g)].map(
      (m) => [m[2], m[1]],
    );
    expect(words).toEqual(READINGS_TAB_WORDS.map(([h, w]) => [h, w]));
    const all = READINGS_TAB_WORDS.map(([, w]) => w).join('|');
    expect(MIGRATION).toContain(`OR content ~* '<a href="/readings">[^<]*(?:${all})[^<]*</a>'`);
    // 3b runs inside the DO block, before the guard.
    expect(MIGRATION.indexOf('tab=fengshui">\\1')).toBeGreaterThan(MIGRATION.indexOf('DO $$'));
    expect(MIGRATION.indexOf('tab=fengshui">\\1')).toBeLessThan(MIGRATION.indexOf('IF left_over > 0'));
  });
  it('removes bare paths with the same two patterns as fixLegacyLinks, then tabs plain /readings links the same way', () => {
    const [linkText, prose] = sqlPatterns();
    expect(linkText && prose).toBeTruthy();
    const passes = tabPasses();
    expect(passes.map(([, href]) => href)).toEqual(['/readings?tab=systems', '/readings?tab=fengshui']);
    const sqlChain = (html: string) => {
      let out = html.replace(linkText, '').replace(prose, '');
      for (const [from, to] of Object.entries(LEGACY_FEATURE_PATHS)) out = out.split(`href="${from}"`).join(`href="${to}"`);
      out = out.replace(/href="\/more\/[^"]*"/g, `href="${LEGACY_FALLBACK_PATH}"`);
      for (const [pattern, href] of passes) out = out.replace(pattern, `<a href="${href}">$1</a>`);
      return out;
    };
    for (const [input, expected] of GOLDENS) expect(sqlChain(input), input).toBe(expected);
    for (const html of UNTOUCHED) expect(sqlChain(html)).toBe(html);
  });
});

describe('the old URLs answer 301 to their pages, above the SPA fallback', () => {
  const expected = { ...LEGACY_FEATURE_PATHS, '/more/*': LEGACY_FALLBACK_PATH };

  it('public/_redirects', () => {
    const lines = read('public', '_redirects').split(/\r?\n/).map((l) => l.trim().split(/\s+/));
    const fallback = lines.findIndex((l) => l[0] === '/*');
    expect(fallback).toBeGreaterThan(0);
    for (const [from, to] of Object.entries(expected)) {
      const i = lines.findIndex((l) => l[0] === from);
      expect(i, from).toBeGreaterThan(-1);
      expect(i, from).toBeLessThan(fallback);
      expect(lines[i].slice(1), from).toEqual([to, '301!']);
    }
  });

  it('netlify.toml', () => {
    const blocks = read('netlify.toml').split('[[redirects]]').slice(1).map((b) => ({
      from: b.match(/from = "([^"]+)"/)?.[1],
      to: b.match(/to = "([^"]+)"/)?.[1],
      status: b.match(/status = (\d+)/)?.[1],
      force: /force = true/.test(b),
    }));
    const fallback = blocks.findIndex((b) => b.from === '/*');
    expect(fallback).toBeGreaterThan(0);
    for (const [from, to] of Object.entries(expected)) {
      const i = blocks.findIndex((b) => b.from === from);
      expect(i, from).toBeGreaterThan(-1);
      expect(i, from).toBeLessThan(fallback);
      expect(blocks[i], from).toEqual({ from, to, status: '301', force: true });
    }
  });
});
