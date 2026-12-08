/**
 * The Overview (`GET /admin`, also `/admin/insights`): what needs doing, and how the map is
 * doing. Server-rendered, no script. Aggregates only (InsightsService): the page never shows a
 * contributor, email, IP, Auth0 sub, removal reason or pending payload.
 *
 * Numbers are tiles, tables and CSS bar meters. Every bar is decoration (aria-hidden): the
 * figure beside it is the text.
 */
import type { Context } from "hono";
import {
  ACTIVITY_WINDOW_DAYS,
  type InsightsOverview,
  OUT_OF_DATE_DAYS,
  type WindowCount,
} from "../../../services/insights/insights.service";
import type { AppVariables, Env } from "../../../types";
import { logger } from "../../../utils/logger";
import { Notice, PageHeader, StatTile, VisuallyHidden } from "../../components/ds";
import { Layout } from "../../components/Layout";
import { TimeAgo } from "../../components/TimeAgo";

type AdminContext = Context<{ Bindings: Env; Variables: AppVariables }>;

const numberFormat = new Intl.NumberFormat("en-GB");
const formatCount = (value: number) => numberFormat.format(value);

/**
 * A whole-number share: "42%", "<1%" for a small non-zero share, ">99%" for nearly all but not
 * all, "0%" of nothing.
 */
export const formatShare = (part: number, whole: number): string => {
  if (whole <= 0 || part <= 0) return "0%";
  if (part >= whole) return "100%";
  const share = (part / whole) * 100;
  if (share < 1) return "<1%";
  const rounded = Math.round(share);
  return rounded >= 100 ? ">99%" : `${rounded}%`;
};

/** The bar's width: the share, at least a sliver when it is not zero. */
const barWidth = (part: number, whole: number) =>
  whole > 0 && part > 0 ? Math.max(1, Math.min(100, (part / whole) * 100)) : 0;

/** "Up 3", "Down 2" or "Same", against the window before. */
export const formatChange = ({ current, previous }: WindowCount): string => {
  const difference = current - previous;
  if (difference > 0) return `Up ${formatCount(difference)}`;
  if (difference < 0) return `Down ${formatCount(-difference)}`;
  return "Same";
};

/** The explorer, showing the toilets on the map in one area, least recently updated first. */
export const areaExplorerHref = (name: string) =>
  `/admin/loos?${new URLSearchParams({
    status: "active",
    area: name,
    sortBy: "updated_at",
    sortOrder: "asc",
  }).toString()}`;

const Section = ({
  id,
  title,
  description,
  children,
}: {
  id: string;
  title: string;
  description?: string;
  children: unknown;
}) => (
  <section class="admin-overview__section" aria-labelledby={id}>
    <div>
      <h2 class="admin-overview__title" id={id}>
        {title}
      </h2>
      {description && <p class="admin-muted admin-overview__description">{description}</p>}
    </div>
    {children}
  </section>
);

/**
 * The bar itself. An SVG, so its width is an attribute: the admin's
 * Content-Security-Policy allows no inline styles (`style=""`).
 */
const MeterBar = ({ part, whole }: { part: number; whole: number }) => (
  <svg class="admin-meter__track" aria-hidden="true" focusable="false">
    <rect class="admin-meter__fill" width={`${barWidth(part, whole).toFixed(1)}%`} />
  </svg>
);

const Meter = ({ label, part, whole }: { label: string; part: number; whole: number }) => (
  <li class="admin-meter">
    <span class="admin-meter__name">{label}</span>
    <span class="admin-meter__figure">
      <strong>{formatShare(part, whole)}</strong>{" "}
      <span class="admin-muted">({formatCount(part)})</span>
    </span>
    <MeterBar part={part} whole={whole} />
  </li>
);

const ToDo = ({ todo, now }: { todo: InsightsOverview["todo"]; now: Date }) => (
  <Section id="overview-todo" title="To do">
    <ul class="admin-stats admin-stats--compact">
      <li data-overview="waiting">
        <StatTile
          label="Waiting for review"
          value={formatCount(todo.waiting)}
          meta={
            todo.oldestWaitingAt ? (
              <>
                Oldest sent <TimeAgo date={new Date(todo.oldestWaitingAt)} now={now} />.{" "}
                <a href="/admin/pending">Review changes</a>
              </>
            ) : (
              "Nothing waiting."
            )
          }
        />
      </li>
      <li data-overview="feedback">
        <StatTile
          label={`Feedback in the last ${ACTIVITY_WINDOW_DAYS} days`}
          value={formatCount(todo.feedback)}
          meta={<a href="/admin/feedback">Read feedback</a>}
        />
      </li>
    </ul>
  </Section>
);

const MapHealth = ({ health }: { health: InsightsOverview["health"] }) => {
  const years = Math.round(OUT_OF_DATE_DAYS / 365);
  return (
    <Section
      id="overview-health"
      title="Map health"
      description="Shares are of the toilets on the map. Removed toilets are not counted."
    >
      <ul class="admin-stats admin-stats--compact">
        <li data-overview="active">
          <StatTile label="On the map" value={formatCount(health.active)} />
        </li>
        <li data-overview="removed">
          <StatTile label="Removed" value={formatCount(health.removed)} />
        </li>
        <li data-overview="confirmed">
          <StatTile
            label="Checked in the last 12 months"
            value={formatShare(health.confirmedRecently, health.active)}
            meta={`${formatCount(health.confirmedRecently)} of ${formatCount(health.active)}`}
          />
        </li>
        <li data-overview="out-of-date">
          <StatTile
            label="May be out of date"
            value={formatCount(health.mayBeOutOfDate)}
            meta={`Not checked or changed in ${years} years`}
          />
        </li>
      </ul>
      <ul class="admin-meters" aria-label="Toilets on the map with each detail">
        <Meter label="Opening hours known" part={health.openingHours} whole={health.active} />
        <Meter label="Accessible" part={health.accessible} whole={health.active} />
        <Meter label="RADAR key" part={health.radar} whole={health.active} />
        <Meter label="Free to use" part={health.noPayment} whole={health.active} />
        <Meter label="Baby change" part={health.babyChange} whole={health.active} />
      </ul>
    </Section>
  );
};

const ACTIVITY_ROWS: Array<{ key: keyof InsightsOverview["activity"]; label: string }> = [
  { key: "added", label: "Toilets added" },
  { key: "edits", label: "Edits" },
  { key: "removals", label: "Removed from the map" },
  { key: "restores", label: "Put back on the map" },
  { key: "confirmations", label: "Confirmed still there" },
  { key: "approved", label: "Changes approved" },
  { key: "rejected", label: "Changes rejected" },
];

const Activity = ({ activity }: { activity: InsightsOverview["activity"] }) => (
  <Section id="overview-activity" title="Activity">
    <div class="admin-table-wrap">
      <table class="admin-table admin-overview__table">
        <caption class="visually-hidden">
          Activity in the last {ACTIVITY_WINDOW_DAYS} days and the {ACTIVITY_WINDOW_DAYS} days
          before
        </caption>
        <thead>
          <tr>
            <th scope="col">
              <VisuallyHidden>What</VisuallyHidden>
            </th>
            <th scope="col" class="admin-number">
              Last {ACTIVITY_WINDOW_DAYS} days
            </th>
            <th scope="col" class="admin-number">
              {ACTIVITY_WINDOW_DAYS} days before
            </th>
            <th scope="col" class="admin-number admin-overview__change">
              Change
            </th>
          </tr>
        </thead>
        <tbody>
          {ACTIVITY_ROWS.map(({ key, label }) => {
            const count = activity[key];
            return (
              <tr data-overview={`activity-${key}`}>
                <th scope="row">{label}</th>
                <td class="admin-number" data-window="current">
                  {formatCount(count.current)}
                </td>
                <td class="admin-number" data-window="previous">
                  {formatCount(count.previous)}
                </td>
                <td class="admin-number admin-muted admin-overview__change">
                  {formatChange(count)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  </Section>
);

const Areas = ({ areas }: { areas: InsightsOverview["areas"] }) => (
  <Section
    id="overview-areas"
    title="Areas needing attention"
    description="Areas with the most toilets that may be out of date. Open one to see its toilets, least recently updated first."
  >
    {areas.length === 0 ? (
      <p class="admin-empty">No area has toilets that may be out of date.</p>
    ) : (
      <div class="admin-table-wrap">
        <table class="admin-table admin-overview__table">
          <caption class="visually-hidden">Areas needing attention</caption>
          <thead>
            <tr>
              <th scope="col">Area</th>
              <th scope="col" class="admin-number">
                On the map
              </th>
              <th scope="col" class="admin-number">
                Out of date
              </th>
              <th scope="col" class="admin-overview__share">
                Share
              </th>
            </tr>
          </thead>
          <tbody>
            {areas.map((area) => (
              <tr data-overview="area">
                <th scope="row">
                  <a href={areaExplorerHref(area.name)}>{area.name}</a>
                </th>
                <td class="admin-number">{formatCount(area.active)}</td>
                <td class="admin-number">{formatCount(area.outOfDate)}</td>
                <td class="admin-overview__share">
                  <span class="admin-meter admin-meter--inline">
                    <span class="admin-meter__figure">
                      {formatShare(area.outOfDate, area.active)}
                    </span>
                    <MeterBar part={area.outOfDate} whole={area.active} />
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )}
  </Section>
);

export const OverviewView = ({
  overview,
  now,
}: {
  overview: InsightsOverview | null;
  now: Date;
}) => (
  <Layout title="Overview">
    <PageHeader
      title="Overview"
      description={`What needs doing, and how the map is doing. Activity compares the last ${ACTIVITY_WINDOW_DAYS} days with the ${ACTIVITY_WINDOW_DAYS} before.`}
    />
    {overview ? (
      <>
        <ToDo todo={overview.todo} now={now} />
        <MapHealth health={overview.health} />
        <Activity activity={overview.activity} />
        <Areas areas={overview.areas} />
      </>
    ) : (
      <Notice tone="error" title="The numbers could not be loaded" announce="off">
        <p>Try again in a minute.</p>
      </Notice>
    )}
  </Layout>
);

export const insightsOverview = async (c: AdminContext) => {
  const now = new Date();
  let overview: InsightsOverview | null = null;
  try {
    overview = await c.get("insightsService").getOverview(now);
  } catch (error) {
    logger.error("Failed to load the admin overview", {
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
  }
  return c.html(<OverviewView overview={overview} now={now} />, overview ? 200 : 503);
};
