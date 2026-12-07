-- ============================================================================
-- Blog links lead to real pages (public-seo-02, WP-P3-09).
-- ============================================================================
-- The daily blog's prompt named seven /more/* paths that were never routes;
-- 127 posts carried 487 of them in four forms:
--   <a href="/more/quick">quick AI reading</a>           (descriptive link)
--   at <a href="/more/quick">/more/quick</a>             (the path as its text)
--   [/more/quick]                                        (bare, bracketed)
--   at /more/quick                                       (bare)
-- 20261122000000 repointed the hrefs (quick and soulmate to their pages, the
-- rest to /readings) but left every path printed as text. This migration:
--   1. removes a link whose text is a bare /more/ path (whatever its href),
--      with the " at", " via" or " from" before it; the sentence already
--      names the feature ("Arcana's Feng Shui tool at /more/feng-shui",
--      "get a fast nudge from /more/quick." becomes "get a fast nudge.");
--   2. removes a bare /more/ path in the prose the same way;
--   3. moves any /more/ href still left to its page (the map below), any
--      other /more/ href to /readings;
--   3b. gives a plain /readings link whose text names a More systems or Feng
--      Shui feature that tab: 20261122000000 sent every dream, partner, Human
--      Design, BaZi and Feng Shui link to plain /readings (the Tarot tab), but
--      the anchor text still says which feature it meant;
--   4. refuses to finish if any post still contains /more/.
-- supabase/functions/_shared/blogLinks.ts holds the same map, the same two
-- patterns and the same 3b words (READINGS_TAB_WORDS) for new posts;
-- public/_redirects and netlify.toml 301 the old URLs.
-- Rollback: restore content and updated_at from the backup table by id.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.blog_posts_more_links_backup (
  id uuid PRIMARY KEY,
  content text NOT NULL,
  updated_at timestamptz,
  backed_up_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.blog_posts_more_links_backup ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.blog_posts_more_links_backup FROM PUBLIC, anon, authenticated;
COMMENT ON TABLE public.blog_posts_more_links_backup IS
  'blog_posts.content before 20261207175858 blog_links_to_real_pages (WP-P3-09). Service role only; drop once the rewrite is confirmed.';

INSERT INTO public.blog_posts_more_links_backup (id, content, updated_at)
SELECT id, content, updated_at FROM public.blog_posts
 WHERE content LIKE '%/more/%'
    OR content ~* '<a href="/readings">[^<]*(?:dream|partner|compatib|human design|bazi|ba zi|four pillars|feng shui)[^<]*</a>'
ON CONFLICT (id) DO NOTHING;

DO $$
DECLARE
  m record;
  left_over integer;
BEGIN
  -- 1 and 2: bare paths, as a link's text or in the prose.
  UPDATE public.blog_posts
     SET content = regexp_replace(
           regexp_replace(content,
             '(\s+(at|via|from))?\s*<a href="[^"]*">\s*/more/[a-z-]+\s*</a>', '', 'g'),
           '(\s+(at|via|from))?\s+\[?/more/[a-z-]+\]?(?=[\s.,;:!?)' || chr(8212) || chr(8211) || '<]|$)', '', 'g'),
         updated_at = now()
   WHERE content LIKE '%/more/%';

  -- 3: descriptive links to their pages.
  FOR m IN
    SELECT * FROM (VALUES
      (1, '/more/quick',        '/ai/quick'),
      (2, '/more/soulmate',     '/soulmate-score'),
      (3, '/more/feng-shui',    '/readings?tab=fengshui'),
      (4, '/more/dream',        '/readings?tab=systems'),
      (5, '/more/partner',      '/readings?tab=systems'),
      (6, '/more/human-design', '/readings?tab=systems'),
      (7, '/more/bazi',         '/readings?tab=systems')
    ) AS t(ord, old_path, new_path) ORDER BY ord
  LOOP
    UPDATE public.blog_posts
       SET content = replace(content, 'href="' || m.old_path || '"', 'href="' || m.new_path || '"'),
           updated_at = now()
     WHERE content LIKE '%href="' || m.old_path || '"%';
  END LOOP;
  UPDATE public.blog_posts
     SET content = regexp_replace(content, 'href="/more/[^"]*"', 'href="/readings"', 'g'),
         updated_at = now()
   WHERE content LIKE '%href="/more/%';

  -- 3b: a plain /readings link whose text names a feature gets its tab
  -- (systems first, as in blogLinks.ts READINGS_TAB_WORDS).
  UPDATE public.blog_posts
     SET content = regexp_replace(content, '<a href="/readings">([^<]*(?:dream|partner|compatib|human design|bazi|ba zi|four pillars)[^<]*)</a>', '<a href="/readings?tab=systems">\1</a>', 'gi'),
         updated_at = now()
   WHERE content ~* '<a href="/readings">[^<]*(?:dream|partner|compatib|human design|bazi|ba zi|four pillars)[^<]*</a>';
  UPDATE public.blog_posts
     SET content = regexp_replace(content, '<a href="/readings">([^<]*(?:feng shui)[^<]*)</a>', '<a href="/readings?tab=fengshui">\1</a>', 'gi'),
         updated_at = now()
   WHERE content ~* '<a href="/readings">[^<]*(?:feng shui)[^<]*</a>';

  -- 4: nothing may be left.
  SELECT count(*) INTO left_over FROM public.blog_posts WHERE content LIKE '%/more/%';
  IF left_over > 0 THEN
    RAISE EXCEPTION 'blog_links_to_real_pages: % posts still contain /more/', left_over;
  END IF;
END $$;
