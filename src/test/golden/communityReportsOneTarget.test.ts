import { describe, expect, it } from 'vitest';
import { migrationStatements } from './sqlReplay';

/*
 * A report names one item and starts pending (WP-P0-20-FF1, hardening of
 * WP-P0-20 before its release).
 *
 * WP-P0-20 promises that every member report reaches a moderator, and that an
 * item hidden by reports stays hidden only until a moderator looks. That holds
 * only while community_update_report_count, community_reported_queue() and
 * community_resolve_reports() agree on which item a report is about and on
 * which reports are still open. This reads the migrations as Postgres applies
 * them (the newest CREATE OR REPLACE wins) and checks:
 *  - every report names exactly one post or one comment, and no later
 *    migration drops that CHECK;
 *  - a BEFORE INSERT trigger makes every new report 'pending', stamped now(),
 *    with no role test (SECURITY INVOKER, pinned search_path);
 *  - the count trigger tests the comment first, as the queue and resolve do,
 *    counts only pending reports, and keeps P0-20's two branches word for word.
 * How it behaves for a member (role authenticated, production's RLS and
 * grants) is checked by the PGlite replay in the release folder
 * (releases/WP-P0-20-FF1/pglite-check.mjs).
 */

const FF1 = '20261207160000_community_reports_one_target.sql';
const P020 = '20261128233000_community_member_reports_queue.sql';

const ALL = migrationStatements();
const flat = (s: string) => s.replace(/--[^\n]*/g, ' ').replace(/\s+/g, ' ').trim();

/** Every CREATE [OR REPLACE] FUNCTION public.<name>, in the order the migrations apply them. */
function definitions(name: string) {
  const re = new RegExp(`^CREATE\\s+(OR\\s+REPLACE\\s+)?FUNCTION\\s+public\\.${name}\\s*\\(`, 'i');
  return ALL.filter((s) => re.test(s.sql));
}

function newest(name: string) {
  const found = definitions(name);
  expect(found.length, `no migration defines public.${name}`).toBeGreaterThan(0);
  return found[found.length - 1];
}

/** The text between the function's dollar quotes. */
function body(sql: string): string {
  const m = /AS\s+(\$[A-Za-z_]*\$)([\s\S]*)\1/i.exec(sql);
  expect(m, 'no dollar-quoted body').not.toBeNull();
  return (m as RegExpExecArray)[2];
}

/** Everything before the body: RETURNS, LANGUAGE, SECURITY, SET. */
const header = (sql: string) => sql.slice(0, sql.search(/AS\s+\$/i));

/** The two branches of community_update_report_count, by what they test. */
function branches(src: string): { post: string; comment: string } {
  const s = flat(src);
  const post = /IF NEW\.post_id IS NOT NULL THEN (.*?) (?:ELSIF|END IF;)/.exec(s);
  const comment = /IF NEW\.comment_id IS NOT NULL THEN (.*?) (?:ELSIF|END IF;)/.exec(s);
  expect(post, 'no post branch').not.toBeNull();
  expect(comment, 'no comment branch').not.toBeNull();
  return { post: (post as RegExpExecArray)[1], comment: (comment as RegExpExecArray)[1] };
}

describe('WP-P0-20-FF1 changes only what it says', () => {
  it('its migration holds the constraint, the pending trigger and the count function, nothing else', () => {
    const label = (sql: string): string => {
      const s = flat(sql);
      if (/^ALTER TABLE public\.community_reports ADD CONSTRAINT community_reports_one_target CHECK /.test(s)) return 'constraint';
      if (/^CREATE OR REPLACE FUNCTION public\.community_reports_new_pending\(\)/.test(s)) return 'pending function';
      if (s === 'DROP TRIGGER IF EXISTS community_reports_new_pending ON public.community_reports') return 'drop trigger';
      if (/^CREATE TRIGGER community_reports_new_pending /.test(s)) return 'trigger';
      if (/^CREATE OR REPLACE FUNCTION public\.community_update_report_count\(\)/.test(s)) return 'count function';
      return `other: ${s.slice(0, 60)}`;
    };
    expect(ALL.filter((s) => s.file === FF1).map((s) => label(s.sql)))
      .toEqual(['constraint', 'pending function', 'drop trigger', 'trigger', 'count function']);
  });
});

describe('every report names exactly one post or one comment', () => {
  it('community_reports_one_target is CHECK (num_nonnulls(post_id, comment_id) = 1)', () => {
    const add = ALL.filter((s) => /\bADD\s+CONSTRAINT\s+community_reports_one_target\b/i.test(s.sql));
    expect(add.map((s) => [s.file, flat(s.sql)])).toEqual([[
      FF1,
      'ALTER TABLE public.community_reports ADD CONSTRAINT community_reports_one_target CHECK (num_nonnulls(post_id, comment_id) = 1)',
    ]]);
  });

  it('no migration drops it, or the older "a post or a comment" CHECK it subsumes', () => {
    const drops = ALL.filter((s) => /\bDROP\s+CONSTRAINT\s+(IF\s+EXISTS\s+)?community_reports_(one_target|check)\b/i.test(s.sql));
    expect(drops.map((s) => s.file)).toEqual([]);
  });
});

describe('a new report starts pending, stamped now, whoever inserts it', () => {
  it('a BEFORE INSERT trigger runs community_reports_new_pending() for each row, and nothing drops or disables it later', () => {
    const touches = ALL.filter((s) => /\b(CREATE|DROP)\s+TRIGGER\s+(IF\s+EXISTS\s+)?community_reports_new_pending\b/i.test(s.sql));
    expect(touches.length).toBeGreaterThan(0);
    expect(flat(touches[touches.length - 1].sql)).toBe(
      'CREATE TRIGGER community_reports_new_pending BEFORE INSERT ON public.community_reports '
      + 'FOR EACH ROW EXECUTE FUNCTION public.community_reports_new_pending()',
    );
    const disabled = ALL.filter((s) => /\bcommunity_reports\b[\s\S]*\bDISABLE\s+TRIGGER\b/i.test(s.sql));
    expect(disabled.map((s) => s.file)).toEqual([]);
  });

  it('its function returns trigger, runs as the caller (SECURITY INVOKER) and pins search_path', () => {
    const head = header(newest('community_reports_new_pending').sql);
    expect(head).toMatch(/RETURNS\s+trigger\b/i);
    expect(head).toMatch(/SECURITY\s+INVOKER/i);
    expect(head).not.toMatch(/SECURITY\s+DEFINER/i);
    expect(head).toMatch(/SET\s+search_path\s*=\s*pg_catalog\s*,\s*public/i);
  });

  it('sets status and created_at on every row, with no role test or other condition', () => {
    expect(flat(body(newest('community_reports_new_pending').sql)))
      .toBe("BEGIN NEW.status := 'pending'; NEW.created_at := now(); RETURN NEW; END;");
  });
});

describe('the count trigger classifies a report as the queue and resolve do', () => {
  const def = newest('community_update_report_count');
  const src = flat(body(def.sql));

  it('is the WP-P0-20-FF1 migration’s version', () => {
    expect(def.file).toBe(FF1);
  });

  it('counts only pending reports: the first thing it does', () => {
    expect(src).toMatch(/^DECLARE v_hide_at constant integer := 5; BEGIN IF NEW\.status IS DISTINCT FROM 'pending' THEN RETURN NEW; END IF; IF /);
  });

  it('tests the comment first, then the post', () => {
    expect(src).toMatch(/END IF; IF NEW\.comment_id IS NOT NULL THEN UPDATE public\.community_comments .* ELSIF NEW\.post_id IS NOT NULL THEN UPDATE public\.community_posts .* END IF; RETURN NEW; END;$/);
  });

  it('which is how the queue and resolve read a report', () => {
    expect(flat(body(newest('community_reported_queue').sql)))
      .toContain("CASE WHEN r.comment_id IS NOT NULL THEN 'comment' ELSE 'post' END");
    const resolve = flat(body(newest('community_resolve_reports').sql));
    expect(resolve).toContain('WHERE post_id = p_id AND comment_id IS NULL AND status = \'pending\'');
    expect(resolve).toContain('WHERE comment_id = p_id AND status = \'pending\'');
  });

  it('keeps WP-P0-20’s two branches word for word, SECURITY DEFINER and its search_path', () => {
    const p020 = definitions('community_update_report_count').filter((s) => s.file === P020);
    expect(p020).toHaveLength(1);
    expect(branches(body(def.sql))).toEqual(branches(body(p020[0].sql)));
    expect(flat(header(def.sql))).toBe(flat(header(p020[0].sql)));
  });
});
