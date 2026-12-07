import { type Context, Hono } from "hono";
import { requireAuth as apiRequireAuth } from "../../../auth/middleware";
import { services as injectServices } from "../../../middleware/services";
import { loosRouter } from "../../../routes/loos";
import type { LooResponse, ReportResponse } from "../../../services/loo/types";
import type { AppVariables, Env } from "../../../types";
import { logger } from "../../../utils/logger";
import {
  Badge,
  Button,
  Icon,
  type IconName,
  Notice,
  PageHeader,
  Stack,
  VisuallyHidden,
} from "../../components/ds";
import { Layout } from "../../components/Layout";
import { OpeningHours } from "../../components/OpeningHours";
import { formatDiffLabel, formatDiffValue } from "../../utils/diff-format";
import { siteUrl } from "../../utils/site-url";

type ApiResult<T> = {
  status: number;
  data: T | null;
};

type ReportsApiResponse = {
  data: ReportResponse[];
  count: number;
};

// Minimal API app so admin pages can reuse /api/loos route handlers without network hops.
const looApiApp = new Hono<{ Bindings: Env; Variables: AppVariables }>();
looApiApp.use("*", injectServices);
looApiApp.use("/api/*", apiRequireAuth);
looApiApp.route("/api/loos", loosRouter);

const formatDate = (dateString: string | null | undefined) => {
  if (!dateString) return "Unknown";
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(dateString));
};

const Section = (props: { title: string; children: unknown; flush?: boolean }) => (
  <section class="admin-card">
    <h2 class="admin-card__title">{props.title}</h2>
    {props.children}
  </section>
);

const Property = (props: { label: string; value: unknown }) => (
  <div>
    <dt>{props.label}</dt>
    <dd>{props.value}</dd>
  </div>
);

const yesNo = (value: boolean | null) =>
  value === true ? (
    <Badge tone="success" icon="check">
      Yes
    </Badge>
  ) : value === false ? (
    <Badge icon="xmark">No</Badge>
  ) : (
    <Badge icon="question">Unknown</Badge>
  );

/**
 * One facility: its icon and name, then Yes, No or Unknown. Facilities with no fitting icon
 * in the sprite get an empty space of the same size, so the names line up.
 */
const Facility = (props: { icon?: IconName; label: string; value: boolean | null }) => (
  <li>
    <span class="admin-facilities__name">
      {props.icon ? (
        <Icon icon={props.icon} size="medium" />
      ) : (
        <span class="icon" aria-hidden="true">
          <span class="medium" />
        </span>
      )}
      {props.label}
    </span>
    {yesNo(props.value)}
  </li>
);

const requestApiJson = async <T,>(
  c: Context<{ Bindings: Env }>,
  path: string,
): Promise<ApiResult<T>> => {
  const url = new URL(path, c.req.url);
  const headers = new Headers();

  const cookie = c.req.header("cookie");
  if (cookie) headers.set("cookie", cookie);

  const authorization = c.req.header("authorization") ?? c.req.header("Authorization");
  if (authorization) headers.set("authorization", authorization);

  const request = new Request(url.toString(), {
    method: "GET",
    headers,
  });

  let executionCtx: ExecutionContext | undefined;
  try {
    executionCtx = c.executionCtx as ExecutionContext;
  } catch (_error) {
    executionCtx = undefined;
  }

  const fallbackExecutionCtx = {
    waitUntil: (_promise: Promise<unknown>) => {
      // No-op fallback
    },
    passThroughOnException: () => {
      // No-op fallback
    },
  } as ExecutionContext;

  const response = await looApiApp.fetch(request, c.env, executionCtx ?? fallbackExecutionCtx);

  if (response.status === 404) {
    return { status: 404, data: null };
  }

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(
      `API route ${url.pathname}${url.search} failed (${response.status}): ${errorText || response.statusText}`,
    );
  }

  const json = (await response.json()) as T;
  return { status: response.status, data: json };
};

export const looDetail = async (c: Context<{ Bindings: Env }>) => {
  const { id } = c.req.param();

  let loo: LooResponse | null = null;
  let reports: ReportResponse[] = [];

  try {
    const looResult = await requestApiJson<LooResponse>(c, `/api/loos/${id}`);
    loo = looResult.data;

    if (!loo) {
      return c.html(
        <Layout title="Loo not found">
          <PageHeader
            title="Loo not found"
            actions={<Button href="/admin/loos">Back to dataset</Button>}
          />
        </Layout>,
      );
    }

    const reportsResult = await requestApiJson<ReportsApiResponse>(
      c,
      `/api/loos/${id}/reports?hydrate=true`,
    );
    reports = reportsResult.data?.data ?? [];
  } catch (error) {
    if (error instanceof Error) {
      logger.logError(error, { looId: id });
    } else {
      logger.error("Failed to load loo detail data in admin page", {
        looId: id,
        errorMessage: String(error),
      });
    }
    const message = error instanceof Error ? error.message : "Unknown error";
    return c.html(
      <Layout title="Error loading loo">
        <Stack space="m">
          <PageHeader
            eyebrow="Loo details"
            title="Unable to load loo"
            actions={<Button href="/admin/loos">Back to dataset</Button>}
          />
          <Notice tone="error" title="Something went wrong" announce="off">
            <p>We could not retrieve the loo details. Please try again or return to the dataset.</p>
            <p class="admin-muted admin-small">{message}</p>
          </Notice>
        </Stack>
      </Layout>,
    );
  }

  const mapUrl = loo.location
    ? `https://www.openstreetmap.org/export/embed.html?bbox=${loo.location.lng - 0.002}%2C${loo.location.lat - 0.002}%2C${loo.location.lng + 0.002}%2C${loo.location.lat + 0.002}&layer=mapnik&marker=${loo.location.lat}%2C${loo.location.lng}`
    : null;

  // Toilets are changed on the public site, with the same flow as everyone
  // else. Each link is null (and hidden) when PUBLIC_SITE_URL is not set.
  const sitePath = `/loos/${encodeURIComponent(loo.id)}`;
  const siteLinks = {
    edit: siteUrl(c, `${sitePath}/edit`),
    open: siteUrl(c, sitePath),
    // The site's rules: it removes only `active === true` and restores only
    // `active === false`. A stored NULL is neither, so it gets no link.
    remove: loo.active === true ? siteUrl(c, `${sitePath}/remove`) : null,
    // ?restore=1 opens the site's restore prompt straight away.
    restore: loo.active === false ? siteUrl(c, `${sitePath}?restore=1`) : null,
  };
  const hasSiteLinks = Boolean(siteLinks.edit || siteLinks.open);
  const activeUnset = loo.active !== true && loo.active !== false;

  return c.html(
    <Layout title={`Loo ${loo.name || id}`}>
      <Stack space="m">
        <PageHeader
          eyebrow="Loo details"
          title={loo.name || "Unnamed Loo"}
          description={
            <>
              ID: <code>{loo.id}</code>
            </>
          }
          actions={
            <>
              <Button href="/admin/loos" variant="secondary">
                Back
              </Button>
              {siteLinks.open && (
                <Button href={siteLinks.open} variant="secondary" newTab>
                  Open on the site
                </Button>
              )}
              {siteLinks.remove && (
                <Button href={siteLinks.remove} variant="secondary" newTab>
                  Remove on the site
                </Button>
              )}
              {siteLinks.restore && (
                <Button href={siteLinks.restore} variant="secondary" newTab>
                  Restore on the site
                </Button>
              )}
              {siteLinks.edit && (
                <Button href={siteLinks.edit} newTab>
                  Edit on the site
                </Button>
              )}
            </>
          }
        />

        <div class="admin-actions">
          {loo.active === true ? (
            <Badge tone="success" icon="check">
              Active
            </Badge>
          ) : loo.active === false ? (
            <Badge tone="error" icon="xmark">
              Inactive
            </Badge>
          ) : (
            <Badge icon="question">Active status unknown</Badge>
          )}
          {loo.verifiedAt ? (
            <Badge tone="success" icon="check">
              Verified
            </Badge>
          ) : (
            <Badge>Unverified</Badge>
          )}
        </div>

        {hasSiteLinks && (
          <p class="admin-muted" data-testid="site-links-note">
            Changes are made on the site. You may need to sign in there too.
          </p>
        )}
        {hasSiteLinks && activeUnset && (
          <p class="admin-muted" data-testid="active-unset-note">
            This toilet has no active status, so the site cannot remove or restore it.
          </p>
        )}

        <div class="admin-columns">
          <Stack space="m">
            <Section title="Facilities">
              <ul class="admin-facilities">
                <Facility icon="wheelchair-move" label="Accessible" value={loo.accessible} />
                <Facility icon="key" label="RADAR key" value={loo.radar} />
                <Facility icon="sterling-sign" label="Free to use" value={loo.noPayment} />
                <Facility icon="baby" label="Baby change" value={loo.babyChange} />
                <Facility icon="person-dress" label="Women" value={loo.women} />
                <Facility icon="person" label="Men" value={loo.men} />
                <Facility icon="toilet" label="All gender" value={loo.allGender} />
                <Facility icon="child" label="Children" value={loo.children} />
                <Facility label="Urinal only" value={loo.urinalOnly} />
                <Facility icon="gear" label="Automatic" value={loo.automatic} />
                <Facility label="Attended" value={loo.attended} />
              </ul>
              <dl class="admin-dl">
                <Property
                  label="Fee"
                  value={loo.noPayment ? "Free" : loo.paymentDetails || "Unknown"}
                />
              </dl>
            </Section>

            <Section title="Notes">
              <dl class="admin-dl admin-dl--single">
                <Property
                  label="Public notes"
                  value={
                    loo.notes ? (
                      <span class="admin-pre">{loo.notes}</span>
                    ) : (
                      <span class="admin-muted">No notes</span>
                    )
                  }
                />
                <Property
                  label="Removal reason (admin only)"
                  value={loo.removalReason || <span class="admin-muted">N/A</span>}
                />
              </dl>
            </Section>

            <Section title="History">
              {reports.length === 0 ? (
                <p class="admin-muted">No history recorded.</p>
              ) : (
                <ol class="admin-history">
                  {reports.map((report) => (
                    <li key={report.id}>
                      <div class="admin-history__head">
                        <strong>
                          {report.contributor ? (
                            <a
                              href={`/admin/users/statistics?handle=${encodeURIComponent(report.contributor)}`}
                            >
                              {report.contributor}
                            </a>
                          ) : (
                            "Hidden (admin only)"
                          )}
                        </strong>
                        <span class="admin-muted admin-small">{formatDate(report.createdAt)}</span>
                      </div>
                      {report.diff ? (
                        <ul class="admin-history__changes">
                          {Object.entries(report.diff).map(([key, value]) => (
                            <li key={key}>
                              <span class="admin-muted">{formatDiffLabel(key)}:</span>{" "}
                              <span class="admin-diff__before">
                                <VisuallyHidden>Was: </VisuallyHidden>
                                {formatDiffValue(value.previous)}
                              </span>{" "}
                              <span aria-hidden="true">&rarr;</span>{" "}
                              <span class="admin-diff__after">
                                <VisuallyHidden>Now: </VisuallyHidden>
                                {formatDiffValue(value.current)}
                              </span>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p class="admin-muted admin-small">
                          No changes recorded (Creation or legacy report)
                        </p>
                      )}
                    </li>
                  ))}
                </ol>
              )}
            </Section>
          </Stack>

          <Stack space="m">
            {mapUrl && (
              <div class="admin-card admin-card--flush">
                <iframe class="admin-map" src={mapUrl} title="Toilet location map" />
              </div>
            )}

            <Section title="Location">
              <dl class="admin-dl">
                <Property label="Latitude" value={loo.location?.lat ?? "Unknown"} />
                <Property label="Longitude" value={loo.location?.lng ?? "Unknown"} />
                <Property label="Geohash" value={loo.geohash ?? "Unknown"} />
                <Property
                  label="Area"
                  value={loo.area?.map((a) => a.name).join(", ") || "Unknown"}
                />
              </dl>
            </Section>

            <Section title="Opening hours">
              <OpeningHours openingTimes={loo.openingTimes} />
            </Section>

            <Section title="Metadata">
              <dl class="admin-dl">
                <Property label="Created" value={formatDate(loo.createdAt)} />
                <Property label="Last updated" value={formatDate(loo.updatedAt)} />
                <Property label="Verified" value={formatDate(loo.verifiedAt)} />
                <Property label="Contributors" value={loo.contributorsCount} />
              </dl>
              <Button href={`/api/loos/${loo.id}`} variant="secondary">
                View API Response
              </Button>
            </Section>
          </Stack>
        </div>
      </Stack>
    </Layout>,
  );
};
