import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/*
 * Blog posts link `/readings?tab=systems` and `/readings?tab=fengshui`
 * (WP-P3-09: the old /more/* paths 301 there). The page opens the tab the
 * query names, then clears it; premium systems stay out of reach of a link,
 * so a link never skips the paywall the grid shows.
 */

/*
 * The systems a link must not open are the `premium: true` rows of
 * ReadingsPage's `allSystems`, read as text (as blogLinks.test.ts reads
 * LINKABLE). A change of price there updates this list by itself: under
 * answers.md D15 A, Dreams opens with Moonstones (WP-P1-10 drops its
 * `premium: true` and makes it linkable), and Human Design and Partner follow
 * at step A4.
 */
const PAGE = readFileSync(join(__dirname, '..', 'ReadingsPage.tsx'), 'utf8');
const SYSTEM_IDS = [...(PAGE.match(/const SYSTEM_IDS\b[^=]*=\s*new Set<[^>]*>\(\[([^\]]*)\]\)/)?.[1] ?? '').matchAll(/'([^']+)'/g)].map((m) => m[1]);
const SYSTEM_ROWS = [...(PAGE.match(/const allSystems: SystemDef\[\] = \[([\s\S]*?)\n\s*\];/)?.[1] ?? '').matchAll(/\{ id: '([^']+)'[^}]*\}/g)].map((m) => ({
  id: m[1],
  premium: /\bpremium: true\b/.test(m[0]),
}));
const PREMIUM_SYSTEMS = SYSTEM_ROWS.filter((s) => s.premium).map((s) => s.id);

const paywall = vi.hoisted(() => ({ opened: 0 }));

vi.mock('../../components/readings', () => ({
  TarotSection: () => <p>tarot section</p>,
  HoroscopeSection: () => <p>horoscope section</p>,
  CompatibilitySection: () => <p>compatibility section</p>,
  LibrarySection: () => <p>library section</p>,
}));
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ profile: { isPremium: false } }) }));
vi.mock('../../context/FeatureFlagContext', () => ({ useFeatureFlag: () => true }));
vi.mock('../../components/premium/PaywallSheet', () => ({
  PaywallSheet: ({ open }: { open: boolean }) => {
    if (open) paywall.opened++;
    return open ? <div role="dialog" aria-label="paywall" /> : null;
  },
}));
vi.mock('../FengShuiPage', () => ({ FengShuiPage: () => <p>feng shui page</p> }));
vi.mock('../DreamInterpreterPage', () => ({ DreamInterpreterPage: () => <p>dream page</p> }));
vi.mock('../PartnerCompatPage', () => ({ PartnerCompatPage: () => <p>partner page</p> }));

import i18n from '../../i18n/config';
import { ReadingsPage } from '../ReadingsPage';

beforeAll(async () => {
  await i18n.changeLanguage('en');
});
afterEach(() => {
  cleanup();
  paywall.opened = 0;
});

function LocationProbe() {
  const location = useLocation();
  return <output aria-label="search">{location.search}</output>;
}

type Entry = string | { pathname: string; search?: string; state?: unknown };

const mountAt = (entry: Entry) =>
  render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route
          path="/readings"
          element={
            <>
              <ReadingsPage />
              <LocationProbe />
            </>
          }
        />
      </Routes>
    </MemoryRouter>,
  );

const selectedTab = () => screen.getAllByRole('tab').find((t) => t.getAttribute('aria-selected') === 'true')?.textContent;
const LEDE = 'Other ways of asking: oracles and systems from East and West.';

describe('Readings opens the tab a ?tab= link names', () => {
  it('?tab=systems opens the More systems grid, then clears the query', async () => {
    mountAt('/readings?tab=systems');
    expect(selectedTab()).toBe('More systems');
    expect(screen.getByText(LEDE)).toBeTruthy();
    expect(screen.queryByText('tarot section')).toBeNull();
    expect(screen.getByLabelText('search').textContent).toBe('');
  });

  it('?tab=fengshui opens Feng Shui under More systems', async () => {
    mountAt('/readings?tab=fengshui');
    expect(selectedTab()).toBe('More systems');
    expect(await screen.findByText('feng shui page')).toBeTruthy();
    expect(screen.getByLabelText('search').textContent).toBe('');
  });

  it('reads every system row of ReadingsPage, and some are Premium-only', () => {
    expect(SYSTEM_IDS.length).toBeGreaterThan(5);
    expect(SYSTEM_ROWS.map((s) => s.id).sort()).toEqual([...SYSTEM_IDS].sort());
    expect(PREMIUM_SYSTEMS.length).toBeGreaterThan(0);
  });

  it.each(PREMIUM_SYSTEMS)('a premium system (?tab=%s) cannot be opened by a link', async (tab) => {
    mountAt(`/readings?tab=${tab}`);
    expect(selectedTab()).toBe('Tarot');
    expect(screen.getByText('tarot section')).toBeTruthy();
    expect(screen.queryByText('dream page')).toBeNull();
    expect(screen.queryByText('partner page')).toBeNull();
    expect(screen.queryByRole('dialog', { name: 'paywall' })).toBeNull();
    expect(paywall.opened).toBe(0);
  });

  it('an unknown ?tab= opens Tarot', () => {
    mountAt('/readings?tab=bogus');
    expect(selectedTab()).toBe('Tarot');
    expect(screen.getByText('tarot section')).toBeTruthy();
  });

  it('router state still opens its tab, and wins over a query', () => {
    mountAt({ pathname: '/readings', search: '?tab=systems', state: { tab: 'horoscope' } });
    expect(selectedTab()).toBe('Horoscope');
    expect(screen.getByText('horoscope section')).toBeTruthy();
  });

  it('no query, no state: Tarot, and the URL is left alone', () => {
    mountAt('/readings');
    expect(selectedTab()).toBe('Tarot');
    expect(screen.getByLabelText('search').textContent).toBe('');
  });
});
