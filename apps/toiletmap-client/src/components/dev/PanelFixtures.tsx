import type { ComponentChildren } from "preact";
import { type LooDetail, primeLooDetail } from "../../api/loos";
import { rememberPendingChange } from "../../api/reports";
import ToiletDetailsPanel, { type PanelMode } from "../ToiletDetailsPanel";
import styles from "./PanelFixtures.module.css";

/**
 * Every state of the toilet details panel on one page (/dev/panel, dev and preview builds
 * only), for design review and screenshot tests. Each fixture is the real panel in a frame the
 * size of a map, with a fixed "now" (Wednesday 2 December 2026, 2pm) so the open-now badge
 * and the freshness line don't drift.
 */

export const FIXTURE_NOW = new Date("2026-12-02T14:00:00Z");
const DAY = 86_400_000;
const ago = (days: number) => new Date(FIXTURE_NOW.getTime() - days * DAY).toISOString();
/** Near the fixtures' toilets, for "350 m away". */
const VIEWER = { lat: 51.5432, lng: -0.0553 };

const hex = (n: number) => n.toString(16).padStart(24, "0");

const BASE: LooDetail = {
  id: hex(1),
  name: "London Fields toilets",
  location: { lat: 51.5427, lng: -0.0598 },
  area: [{ name: "Hackney", type: "London borough" }],
  accessible: true,
  allGender: false,
  men: true,
  women: true,
  children: null,
  babyChange: true,
  radar: true,
  automatic: false,
  urinalOnly: false,
  attended: null,
  noPayment: false,
  paymentDetails: "20p, contactless",
  openingTimes: [
    ["08:00", "18:00"],
    ["08:00", "18:00"],
    ["08:00", "18:00"],
    ["08:00", "18:00"],
    ["08:00", "18:00"],
    ["09:00", "17:00"],
    [],
  ],
  notes: "Round the back of the lido, past the café. Ask at the café if the door is locked.",
  updatedAt: ago(40),
  verifiedAt: ago(12),
  active: true,
};

const LONG_NOTES = Array.from(
  { length: 6 },
  (_, i) => `Line ${i + 1}: the entrance is round the back, past the bike racks and the café.`,
).join("\n");

const loo = (n: number, changes: Partial<LooDetail>): LooDetail => ({
  ...BASE,
  id: hex(n),
  ...changes,
});

const SPARSE: LooDetail = {
  id: hex(20),
  name: null,
  location: { lat: 51.55, lng: -0.07 },
  accessible: null,
  allGender: null,
  men: null,
  women: null,
  children: null,
  babyChange: null,
  radar: null,
  automatic: null,
  noPayment: null,
  paymentDetails: null,
  openingTimes: null,
  updatedAt: ago(365 * 6),
  active: true,
};

const REMOVED = loo(30, {
  active: false,
  removalCategory: "permanently_closed",
  removalReason: "Knocked down to make room for the new library.",
  updatedAt: ago(20),
});

const DUPLICATE = loo(31, {
  name: "Mare Street toilet",
  active: false,
  removalCategory: "duplicate",
  removalReason: null,
  duplicateOf: hex(1),
});

const PENDING = loo(40, { name: "Broadway Market toilets" });

const ABROAD = loo(90, {
  name: "Sanisette, Place de la République",
  location: { lat: 48.8676, lng: 2.3631 },
  area: [],
  radar: false,
  noPayment: true,
});

interface Fixture {
  id: string;
  title: string;
  toilet: LooDetail;
  mode: PanelMode;
  expanded?: boolean;
  notice?: string;
  tall?: boolean;
}

export const FIXTURES: Fixture[] = [
  {
    id: "card",
    title: "Desktop card (also /loos/:id on desktop)",
    toilet: BASE,
    mode: "card",
    tall: true,
  },
  {
    id: "card-collapsed",
    title: "Desktop card, collapsed",
    toilet: BASE,
    mode: "card",
    expanded: false,
  },
  {
    id: "sheet-expanded",
    title: "Mobile sheet, expanded (also /loos/:id on a phone)",
    toilet: BASE,
    mode: "sheet",
  },
  {
    id: "sheet-collapsed",
    title: "Mobile sheet, collapsed",
    toilet: BASE,
    mode: "sheet",
    expanded: false,
  },
  { id: "removed", title: "Removed, with the reason", toilet: REMOVED, mode: "card" },
  { id: "duplicate", title: "Removed as a duplicate", toilet: DUPLICATE, mode: "card" },
  { id: "pending", title: "A pending change", toilet: PENDING, mode: "card", expanded: false },
  {
    id: "offline",
    title: "Offline (the map's stale-data notice)",
    toilet: loo(41, { name: "Victoria Park toilets" }),
    mode: "card",
    expanded: false,
    notice: "You're offline. Toilets may be out of date.",
  },
  {
    id: "sparse",
    title: "Sparse legacy data (no name, nothing known)",
    toilet: SPARSE,
    mode: "card",
    tall: true,
  },
  {
    id: "long-notes",
    title: "Long notes (cut to three lines)",
    toilet: loo(50, { notes: LONG_NOTES }),
    mode: "card",
    tall: true,
  },
  {
    id: "no-hours",
    title: "No opening hours",
    toilet: loo(60, { openingTimes: null, radar: false, noPayment: true }),
    mode: "card",
    tall: true,
  },
  {
    id: "open-24",
    title: "Open 24 hours, free, urinals only",
    toilet: loo(61, {
      openingTimes: Array.from({ length: 7 }, (): [string, string] => ["00:00", "00:00"]),
      noPayment: true,
      urinalOnly: true,
      radar: false,
      accessible: false,
      attended: true,
    }),
    mode: "card",
    tall: true,
  },
  {
    id: "long-name",
    title: "A name that runs to three lines",
    toilet: loo(70, {
      name: "Hackney Central Station Forecourt Public Conveniences (Lower Ground Floor, Near Platform 2)",
    }),
    mode: "sheet",
  },
  {
    id: "stale",
    title: "Not checked for over a year",
    toilet: loo(80, { verifiedAt: null, updatedAt: ago(800) }),
    mode: "card",
    tall: true,
  },
  {
    id: "abroad",
    title: "Outside UK time (Paris): hours, no open / closed verdict",
    toilet: ABROAD,
    mode: "card",
    expanded: false,
  },
  {
    id: "abroad-sheet",
    title: "Outside UK time, mobile sheet, expanded",
    toilet: ABROAD,
    mode: "sheet",
  },
];

/**
 * States S3b lists that the map doesn't have yet, so there is nothing to show for them: the
 * panel opens once the toilet's details have loaded.
 */
export const NOT_BUILT_YET = [
  "Loading after a marker tap (a skeleton from the marker's filter mask)",
  "A failed load, with an inline Retry",
];

// The panel reads a pending suggestion from this browser's storage, and a removed toilet's
// record from the detail cache.
rememberPendingChange(PENDING.id, "edit", "fixture");
primeLooDetail(REMOVED);
primeLooDetail(DUPLICATE);

function Frame({ fixture, children }: { fixture: Fixture; children: ComponentChildren }) {
  return (
    <section class={styles.fixture} aria-labelledby={`${fixture.id}-title`} id={fixture.id}>
      <h2 id={`${fixture.id}-title`} class={styles.title}>
        <a href={`#${fixture.id}`}>{fixture.title}</a>
      </h2>
      <div
        class={styles.frame}
        data-mode={fixture.mode}
        data-tall={fixture.tall ? "" : undefined}
        data-fixture={fixture.id}
      >
        {children}
      </div>
    </section>
  );
}

export default function PanelFixtures() {
  return (
    <div class={styles.page}>
      <header class={styles.intro}>
        <h1>Details panel states</h1>
        <p>
          The real <code>ToiletDetailsPanel</code> in each state, in map-sized frames, with "now"
          fixed at Wednesday 2 December 2026, 2pm. This page only exists in dev and preview builds.
        </p>
        <p>Not here yet, because the map doesn't have these states:</p>
        <ul>
          {NOT_BUILT_YET.map((state) => (
            <li key={state}>{state}.</li>
          ))}
        </ul>
      </header>
      <div class={styles.grid}>
        {FIXTURES.map((fixture) => (
          <Frame key={fixture.id} fixture={fixture}>
            <ToiletDetailsPanel
              toilet={fixture.toilet}
              onClose={() => undefined}
              mode={fixture.mode}
              initialExpanded={fixture.expanded ?? true}
              now={FIXTURE_NOW}
              notice={fixture.notice}
              userLocation={VIEWER}
              cardTop={16}
            />
          </Frame>
        ))}
      </div>
    </div>
  );
}
