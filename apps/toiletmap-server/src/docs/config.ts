/** The compatibility policy: the server README's "Compatibility" section. */
const COMPATIBILITY_POLICY_URL =
  "https://github.com/public-convenience-ltd/toiletmap-next/blob/main/apps/toiletmap-server/README.md#compatibility";

export const openApiInfo = {
  title: "Toilet Map API",
  version: "1.0.0",
  description: `Programmatic access to Toilet Map loos and administrative areas.

**Who it is for.** Other applications may use the read-only operations marked \`stable\`. You cannot add or change toilets through this API: adding, editing, reporting, restoring and verifying toilets are \`internal\` operations for the Toilet Map's own site, not for other applications.

**Compatibility.** Each operation's \`x-stability\` says how far you may rely on it. \`stable\` operations are for anyone to use: they change only by adding things, and a breaking change gets 90 days' notice with the new shape served beside the old one. During a notice period the operation sends \`Deprecation\`, \`Link\` and \`Sunset\` headers; none is running now. \`internal\` operations serve the Toilet Map site and may change in any release. \`frozen\` operations stay as they are for the installed Toilet Map app and are not for new uses. Ignore response fields you do not know. Input may be tightened at once to stop abuse or to protect privacy or the database. For bulk or offline use, download the dataset instead. [The full policy](${COMPATIBILITY_POLICY_URL}).`,
};

/**
 * How far third parties may rely on an operation: its `x-stability` in the OpenAPI
 * document. The policy is the server README's "Compatibility" section.
 * - `stable`: public reads, changed only compatibly. `test/unit/api-compatibility.test.ts`
 *   holds them to `test/fixtures/api-compat/stable-surface.json`.
 * - `internal`: the site's own (and the health checks); may change in any release.
 * - `frozen`: kept unchanged for the installed Toilet Map app.
 */
export type OperationStability = "stable" | "internal" | "frozen";

/**
 * Every documented operation's stability, keyed `METHOD /path` as in the document. A new
 * operation needs an entry (the compatibility test fails without one).
 */
export const operationStability: Record<string, OperationStability> = {
  "GET /": "internal",
  "GET /health/live": "internal",
  "GET /health/ready": "internal",
  "GET /api/areas": "stable",
  "GET /api/loos": "stable",
  "GET /api/loos/{id}": "stable",
  "GET /api/loos/geohash/{geohash}": "stable",
  "GET /api/loos/proximity": "stable",
  "GET /api/loos/search": "stable",
  "GET /api/loos/statistics": "stable",
  "POST /api/loos": "internal",
  "PUT /api/loos/{id}": "internal",
  "POST /api/loos/{id}/report": "internal",
  "POST /api/loos/{id}/restore": "internal",
  "POST /api/loos/{id}/verify": "internal",
  "GET /api/loos/{id}/reports": "internal",
  "GET /api/loos/dump": "internal",
  "GET /api/loos/updates": "internal",
  "GET /api/loos/write-access": "internal",
  "GET /api/contributions": "internal",
  "GET /api/pending-changes/status": "internal",
  // It relays to Nominatim, whose usage policy does not allow offering it on as a geocoder.
  "GET /api/geocode": "internal",
  "POST /api/feedback": "frozen",
  "GET /api/graphql": "frozen",
  "POST /api/graphql": "frozen",
};

/** The sentence a non-stable operation's description starts with. */
export const stabilityNotes: Record<Exclude<OperationStability, "stable">, string> = {
  internal: "Internal: serves the Toilet Map site and may change without notice.",
  frozen: "Frozen: kept unchanged for the installed Toilet Map app.",
};

export const openApiTags = [
  { name: "Meta", description: "General service endpoints." },
  { name: "Areas", description: "Administrative area operations." },
  { name: "Loos", description: "Operations relating to loos." },
  {
    name: "Legacy GraphQL",
    description: "Deprecated read-only compatibility endpoint for the old GraphQL API.",
  },
  { name: "Feedback", description: "Messages to the Toilet Map team." },
  { name: "Geocoding", description: "Place and postcode search in Great Britain." },
];

export const openApiServers = [
  {
    url: "https://toiletmap-server.gbtoiletmap.workers.dev",
    description: "Production",
  },
  { url: "http://localhost:8787", description: "Local development" },
];
