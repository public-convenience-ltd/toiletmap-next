import type { Context } from "hono";
import { RECENT_WINDOW_DAYS } from "../../../common/constants";
import { createPrismaClient } from "../../../prisma";
import {
  type ContributorReport,
  type ContributorStats,
  type ContributorSuggestion,
  UserInsightsService,
} from "../../../services/contributor";
import type { AppVariables, Env, RequestUser } from "../../../types";
import { extractContributor } from "../../../utils/auth-utils";
import { logger } from "../../../utils/logger";
import {
  Badge,
  Button,
  Icon,
  InputField,
  Notice,
  PageHeader,
  Stack,
  StatTile,
} from "../../components/ds";
import { Layout } from "../../components/Layout";

type AdminContext = Context<{ Bindings: Env; Variables: AppVariables }>;

const numberFormatter = new Intl.NumberFormat("en-GB");
const dateFormatter = new Intl.DateTimeFormat("en-GB", {
  day: "2-digit",
  month: "short",
  year: "numeric",
});
const dateTimeFormatter = new Intl.DateTimeFormat("en-GB", {
  day: "2-digit",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

const formatNumber = (value: number) => numberFormatter.format(value);
const formatDate = (value: string | null) => (value ? dateFormatter.format(new Date(value)) : "—");
const formatDateTime = (value: string | null) =>
  value ? dateTimeFormatter.format(new Date(value)) : "—";

const formatDiffValue = (value: unknown) => {
  if (value === null || value === undefined) return "—";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number") return numberFormatter.format(value);
  if (Array.isArray(value)) return value.join(", ");
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
};

const buildUserName = (user: RequestUser | undefined) =>
  user?.name || user?.nickname || user?.email || user?.sub || "Signed-in user";

const buildAffordanceMessage = (summary: ContributorStats["summary"]): string => {
  if (summary.totalEvents === 0 && summary.totalLoos === 0) {
    return "We have not recorded any edits for this contributor yet.";
  }
  if (!summary.lastSeenAt) {
    return "Edits detected, but we have no timestamp available.";
  }
  return `Latest activity recorded on ${formatDateTime(summary.lastSeenAt)}.`;
};

const buildSuggestionLinks = (
  suggestions: ContributorSuggestion[],
  selectedHandle: string,
  searchTerm: string,
) =>
  suggestions.map((entry) => {
    const link = new URL("/admin/users/statistics", "http://localhost");
    link.searchParams.set("handle", entry.handle);
    if (searchTerm) {
      link.searchParams.set("search", searchTerm);
    }
    return {
      ...entry,
      href: `${link.pathname}${link.search}`,
      isActive: entry.handle === selectedHandle,
    };
  });

const buildReportDiffPreview = (report: ContributorReport) => {
  if (!report.diff) {
    return null;
  }
  const entries = Object.entries(report.diff);
  const preview = entries.slice(0, 4);
  const remaining = Math.max(entries.length - preview.length, 0);
  return { preview, remaining, total: entries.length };
};

const diffLabelMap: Record<string, string> = {
  accessible: "Accessible",
  active: "Active status",
  notes: "Public notes",
  paymentDetails: "Payment details",
  payment_details: "Payment details",
  removalReason: "Removal reason",
  removal_reason: "Removal reason",
  verifiedAt: "Verification date",
  verified_at: "Verification date",
  updated_at: "Last updated",
  openingTimes: "Opening hours",
  opening_times: "Opening hours",
  noPayment: "Free to use",
  no_payment: "Free to use",
  babyChange: "Baby change",
  baby_change: "Baby change",
  radar: "Radar key",
  area_id: "Area",
};

const formatDiffLabel = (field: string) => {
  if (diffLabelMap[field]) return diffLabelMap[field];
  return field
    .replace(/_/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/\b\w/g, (char) => char.toUpperCase());
};

const renderDiffValue = (value: unknown, variant: "previous" | "current") => (
  <span class={variant === "previous" ? "admin-diff__before" : "admin-diff__after"}>
    <span class="visually-hidden">{variant === "previous" ? "Was: " : "Now: "}</span>
    {formatDiffValue(value)}
  </span>
);

export const userStatistics = async (c: AdminContext) => {
  const requestUser = c.get("user");
  const defaultHandle = extractContributor(requestUser, c.env.AUTH0_PROFILE_KEY) ?? "";
  const selectedHandleParam = (c.req.query("handle") ?? "").trim();
  const selectedHandle = selectedHandleParam || defaultHandle;
  const searchTerm = (c.req.query("search") ?? "").trim();
  const connectionString =
    c.env.HYPERDRIVE?.connectionString ?? c.env.TEST_HYPERDRIVE?.connectionString;
  if (!connectionString) {
    throw new Error("No database connection string available");
  }
  const prisma = createPrismaClient(connectionString);
  const insightsService = new UserInsightsService(prisma);

  let suggestions: ContributorSuggestion[] = [];
  let suggestionsError: string | null = null;
  try {
    suggestions = searchTerm
      ? await insightsService.searchContributors(searchTerm, 8)
      : await insightsService.getPopularContributors(8);
  } catch (error) {
    if (error instanceof Error) {
      logger.logError(error, { action: "load contributor suggestions" });
    } else {
      logger.error("Failed to load contributor suggestions in admin page", {
        errorMessage: String(error),
      });
    }
    suggestionsError = error instanceof Error ? error.message : "Unable to load suggestions.";
  }

  let stats: ContributorStats | null = null;
  let statsError: string | null = null;
  if (selectedHandle) {
    try {
      stats = await insightsService.getContributorStats(selectedHandle);
    } catch (error) {
      if (error instanceof Error) {
        logger.logError(error, { action: "load contributor stats" });
      } else {
        logger.error("Failed to load contributor stats in admin page", {
          errorMessage: String(error),
        });
      }
      statsError =
        error instanceof Error ? error.message : "Unable to load contributor statistics.";
    }
  }

  const viewingSelf = Boolean(defaultHandle) && selectedHandle === defaultHandle;
  const suggestionLinks = buildSuggestionLinks(suggestions, selectedHandle, searchTerm);
  const handleDisplay = selectedHandle || "Not configured";

  const statsContext = stats
    ? buildAffordanceMessage(stats.summary)
    : "Select a contributor to see their details.";

  return c.html(
    <Layout title="User Statistics">
      <Stack space="m">
        <PageHeader
          eyebrow="Contributor statistics"
          title="User statistics"
          description={
            <>
              Viewing contributions recorded for <strong>{handleDisplay}</strong>. {statsContext}
            </>
          }
          actions={
            <>
              {defaultHandle && !viewingSelf && (
                <Button
                  variant="secondary"
                  href={`/admin/users/statistics?handle=${encodeURIComponent(defaultHandle)}`}
                >
                  Jump to my stats
                </Button>
              )}
              <Button variant="secondary" href="/admin/loos">
                Back to dataset
              </Button>
            </>
          }
        />

        <details class="admin-card admin-details" open>
          <summary>Find a contributor</summary>
          <Stack space="s">
            <form method="get" data-autosubmit="search" data-allow-empty="true">
              {selectedHandle && <input type="hidden" name="handle" value={selectedHandle} />}
              <div class="admin-field">
                <label class="admin-label" for="user-search">
                  Contributor name or handle
                </label>
                <span class="admin-search">
                  <InputField
                    type="text"
                    id="user-search"
                    name="search"
                    placeholder="e.g. Jess Cooper"
                    value={searchTerm}
                    autocomplete="off"
                  />
                  <Icon icon="magnifying-glass" class="admin-search__icon" />
                  {searchTerm && (
                    <button
                      type="button"
                      class="admin-search__clear"
                      data-clear-search
                      aria-label="Clear search"
                    >
                      <Icon icon="xmark" />
                    </button>
                  )}
                </span>
              </div>
            </form>

            {suggestionsError && (
              <Notice tone="error" title="Suggestions unavailable" announce="off">
                <p>{suggestionsError}</p>
              </Notice>
            )}

            {!suggestionsError && (
              <>
                <div class="admin-split">
                  <strong>
                    {searchTerm ? `Matches for “${searchTerm}”` : "Recently active contributors"}
                  </strong>
                  <span class="admin-muted admin-small">
                    {suggestions.length
                      ? "Select a contributor to load their statistics"
                      : "No contributors to show"}
                  </span>
                </div>
                {suggestions.length ? (
                  <ul class="admin-list admin-list--tight">
                    {suggestionLinks.map((entry) => (
                      <li
                        class="admin-row"
                        key={entry.handle}
                        aria-current={entry.isActive ? "true" : undefined}
                      >
                        <span>
                          <strong>{entry.handle}</strong>{" "}
                          <span class="admin-muted admin-small">
                            {formatNumber(entry.contributions)} edits recorded
                          </span>
                        </span>
                        <Button href={entry.href}>View</Button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p class="admin-muted">
                    {searchTerm
                      ? "No contributors match this search."
                      : "We have not recorded any contributors yet."}
                  </p>
                )}
              </>
            )}
          </Stack>
        </details>

        {statsError && (
          <Notice tone="error" title="Contributor statistics unavailable" announce="off">
            <p>{statsError}</p>
          </Notice>
        )}

        {!stats && !statsError && (
          <div class="admin-empty">
            <Icon icon="magnifying-glass" size="large" />
            <p>Select a contributor to load detailed statistics.</p>
          </div>
        )}

        {stats && (
          <>
            <section class="admin-card">
              <h2 class="admin-card__title">{stats.summary.handle}</h2>
              <p class="admin-muted admin-small">
                Recent activity window: last {RECENT_WINDOW_DAYS} days.
              </p>
              <ul class="admin-stats">
                <li>
                  <StatTile
                    label="Unique loos touched"
                    value={formatNumber(stats.summary.totalLoos)}
                    meta="All-time distinct loos"
                  />
                </li>
                <li>
                  <StatTile
                    label="Total audit events"
                    value={formatNumber(stats.summary.totalEvents)}
                    meta={`First seen: ${formatDate(stats.summary.firstSeenAt)}`}
                  />
                </li>
                <li>
                  <StatTile
                    label="Active loos"
                    value={formatNumber(stats.summary.activeLoos)}
                    meta={`Verified: ${formatNumber(stats.summary.verifiedLoos)}`}
                  />
                </li>
                <li>
                  <StatTile
                    label="Recently updated"
                    value={formatNumber(stats.summary.recentLoos)}
                    meta={`within ${RECENT_WINDOW_DAYS} days`}
                  />
                </li>
              </ul>
              <p class="admin-muted">{buildAffordanceMessage(stats.summary)}</p>
            </section>

            <details class="admin-card admin-details" open>
              <summary>Coverage: top areas touched by this contributor</summary>
              {stats.areas.length ? (
                <ul class="admin-list admin-list--tight">
                  {stats.areas.map((area) => (
                    <li
                      class="admin-split"
                      key={`${area.areaId ?? "unassigned"}-${area.name ?? "unknown"}`}
                    >
                      <span>
                        {area.name || "Unassigned"}{" "}
                        <span class="admin-muted admin-small">
                          ({area.areaId ? `#${area.areaId.slice(-6)}` : "no-area"})
                        </span>
                      </span>
                      <strong>{formatNumber(area.count)}</strong>
                    </li>
                  ))}
                </ul>
              ) : (
                <p class="admin-muted">No areas recorded for this contributor yet.</p>
              )}
            </details>

            <details class="admin-card admin-details">
              <summary>Places they touch: most recently updated loos</summary>
              {stats.loos.length ? (
                <ul class="admin-list admin-list--tight">
                  {stats.loos.map((loo) => (
                    <li class="admin-row" key={loo.id}>
                      <span>
                        <strong>
                          <a href={`/admin/loos/${loo.id}`}>{loo.name || "Unnamed loo"}</a>
                        </strong>
                        <br />
                        <span class="admin-muted admin-small">
                          {loo.areaName || "Area unknown"} • Updated {formatDateTime(loo.updatedAt)}
                        </span>
                      </span>
                      <span class="admin-actions">
                        <Button variant="secondary" href={`/admin/loos/${loo.id}`}>
                          Open admin view
                        </Button>
                        <Button
                          variant="secondary"
                          href={`/api/loos/${loo.id}`}
                          target="_blank"
                          rel="noreferrer"
                        >
                          JSON
                        </Button>
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p class="admin-muted">No loos have been attributed to this contributor yet.</p>
              )}
            </details>

            <details class="admin-card admin-details" open>
              <summary>Audit trail: latest 20 recorded edits</summary>
              {stats.recentReports.length ? (
                <ol class="admin-list admin-list--tight">
                  {stats.recentReports.map((report, index) => {
                    const diffPreview = buildReportDiffPreview(report);
                    const eventTime = formatDateTime(report.occurredAt || report.createdAt);
                    return (
                      <li key={report.id}>
                        <details class="admin-box admin-details" open={index === 0}>
                          <summary>
                            {eventTime}{" "}
                            <span class="admin-muted admin-small">
                              {report.looId ? `Loo #${report.looId.slice(-6)}` : "Snapshot"}
                              {diffPreview &&
                                ` · ${diffPreview.total} field${diffPreview.total > 1 ? "s" : ""} changed`}
                            </span>
                            {diffPreview && (
                              <span class="admin-chips">
                                {diffPreview.preview.map(([field]) => (
                                  <Badge key={field}>{formatDiffLabel(field)}</Badge>
                                ))}
                                {diffPreview.remaining > 0 && (
                                  <Badge>+{diffPreview.remaining} more</Badge>
                                )}
                              </span>
                            )}
                          </summary>
                          <Stack space="xs">
                            {report.looId ? (
                              <a href={`/admin/loos/${report.looId}`}>
                                <strong>{report.looName || "Unnamed loo"}</strong>
                              </a>
                            ) : (
                              <strong>{report.looName || "Unnamed loo"}</strong>
                            )}
                            {report.diff ? (
                              <table class="admin-diff-table">
                                <tbody>
                                  {Object.entries(report.diff).map(([field, value]) => (
                                    <tr key={field}>
                                      <th scope="row">{formatDiffLabel(field)}</th>
                                      <td>{renderDiffValue(value.previous, "previous")}</td>
                                      <td aria-hidden="true">&rarr;</td>
                                      <td>{renderDiffValue(value.current, "current")}</td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            ) : (
                              <p class="admin-muted">Snapshot recorded (no field level diff)</p>
                            )}
                            {report.looId && (
                              <span class="admin-actions admin-small">
                                <a href={`/admin/loos/${report.looId}`}>View in admin</a>
                                <a
                                  href={`/api/loos/${report.looId}`}
                                  target="_blank"
                                  rel="noreferrer"
                                >
                                  Open API response
                                </a>
                              </span>
                            )}
                          </Stack>
                        </details>
                      </li>
                    );
                  })}
                </ol>
              ) : (
                <p class="admin-muted">No audit events recorded for this contributor yet.</p>
              )}
            </details>
          </>
        )}

        <section class="admin-card">
          <div class="admin-split">
            <div>
              <h2 class="admin-card__title">Signed-in administrator</h2>
              <p class="admin-muted admin-small">
                {buildUserName(requestUser)}. Private reference only: lets you confirm how your
                edits are attributed.
              </p>
            </div>
            {defaultHandle && <Badge tone="info">Handle: {defaultHandle}</Badge>}
          </div>
          <dl class="admin-dl">
            <div>
              <dt>Email</dt>
              <dd>{requestUser?.email || "—"}</dd>
            </div>
            <div>
              <dt>Auth0 subject</dt>
              <dd>{requestUser?.sub || "—"}</dd>
            </div>
            <div>
              <dt>Nickname</dt>
              <dd>{requestUser?.nickname || "—"}</dd>
            </div>
          </dl>
          {!defaultHandle && (
            <Notice tone="info" announce="off" compact>
              Set <code>AUTH0_PROFILE_KEY</code> or ensure your Auth0 profile has a nickname to
              automatically attribute your edits.
            </Notice>
          )}
        </section>
      </Stack>
      <script type="module" src="/admin/search-autosubmit.js" />
    </Layout>,
  );
};
