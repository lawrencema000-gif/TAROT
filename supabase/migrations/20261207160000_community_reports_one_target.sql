/*
  # A report names one item and starts pending (WP-P0-20-FF1)

  Pre-release hardening of WP-P0-20 (20261128233000_community_member_reports_queue),
  per plan/fixforward/WP-P0-20-FF1.md. P0-20 promises that every member report
  reaches a moderator, and that an item hidden by reports stays hidden only
  until a moderator looks. That holds only when the count trigger,
  community_reported_queue() and community_resolve_reports() agree on which
  item a report is about and on which reports are still open.
  community_reports held 0 rows on 2026-12-07, so nothing here rewrites data.

  1. community_reports_one_target: a report names exactly one post or one
     comment, for every role, so the count trigger, the queue and resolve
     always classify a report the same way. The older community_reports_check
     ("a post or a comment") is subsumed by it and stays.
  2. community_reports_new_pending (BEFORE INSERT): every new report starts
     'pending', stamped now(), whoever inserts it, so every report that counts
     toward hiding an item is one the queue shows, in the order it came in.
     Only a moderator's decision (community_resolve_reports) moves a report on.
     The function is SECURITY INVOKER and role-blind on purpose: it needs no
     caller test (inside SECURITY DEFINER a role test sees the owner, as
     20260807130000 explains).
  3. community_update_report_count(): P0-20's body with two changes:
     a. the comment test comes first, as in the queue
        (CASE WHEN r.comment_id IS NOT NULL THEN 'comment') and in resolve
        (post_id = p_id AND comment_id IS NULL);
     b. a report that is not pending counts toward nothing (defence in depth
        behind 2).

  community_reported_queue(), community_resolve_reports(), the policies and
  the unique indexes are unchanged.
*/

-- ── 1. One item per report ──────────────────────────────────────────────────

ALTER TABLE public.community_reports
  ADD CONSTRAINT community_reports_one_target CHECK (num_nonnulls(post_id, comment_id) = 1);

-- ── 2. A new report starts pending, stamped now ─────────────────────────────

CREATE OR REPLACE FUNCTION public.community_reports_new_pending()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
BEGIN
  NEW.status := 'pending';
  NEW.created_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS community_reports_new_pending ON public.community_reports;
CREATE TRIGGER community_reports_new_pending
  BEFORE INSERT ON public.community_reports
  FOR EACH ROW EXECUTE FUNCTION public.community_reports_new_pending();

-- ── 3. One classification everywhere ────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.community_update_report_count()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_hide_at constant integer := 5;
BEGIN
  IF NEW.status IS DISTINCT FROM 'pending' THEN
    RETURN NEW;
  END IF;
  IF NEW.comment_id IS NOT NULL THEN
    UPDATE public.community_comments
    SET is_hidden = true
    WHERE id = NEW.comment_id
      AND (
        SELECT count(DISTINCT r.reporter_id)
        FROM public.community_reports r
        WHERE r.comment_id = NEW.comment_id AND r.status = 'pending'
      ) >= v_hide_at;
  ELSIF NEW.post_id IS NOT NULL THEN
    UPDATE public.community_posts
    SET reported_count = reported_count + 1,
        is_hidden = CASE WHEN reported_count + 1 >= v_hide_at THEN true ELSE is_hidden END
    WHERE id = NEW.post_id;
  END IF;
  RETURN NEW;
END;
$$;
