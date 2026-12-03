# Security policy

Thank you for helping keep the Toilet Map and the people who use it safe.

## Report a vulnerability

Please report security problems privately, through GitHub:

1. Go to the [Security tab](https://github.com/public-convenience-ltd/toiletmap-next/security) of this repository.
2. Choose **Report a vulnerability** ([direct link](https://github.com/public-convenience-ltd/toiletmap-next/security/advisories/new)).
3. Tell us what you found, how to reproduce it, and what an attacker could do with it.

Only the maintainers can see the report. You will need a free GitHub account.

Please do **not** open a public issue, pull request or discussion about a vulnerability.
If you are not sure whether something is a security problem, report it privately anyway.

## What is in scope

The code in this repository, and the services built from it:

| Part | Where it runs | Code |
| --- | --- | --- |
| Website (map, add and edit forms, sign-in) | www.toiletmap.org.uk, and `toiletmap-client.gbtoiletmap.workers.dev` | `apps/toiletmap-client` |
| API (REST, and the legacy GraphQL endpoint) | `/api` on the website, and `toiletmap-server.gbtoiletmap.workers.dev` | `apps/toiletmap-server` |
| Admin dashboard | `/admin` on the API worker | `apps/toiletmap-server/src/admin` |
| Mobile app (Android and iOS) | the Toilet Map app in the app stores | `apps/toiletmap-app` |
| Daily dataset export | `/dataset` on the website | `apps/toiletmap-server/src/services/export` |
| Build and deploy workflows | GitHub Actions | `.github/workflows` |

www.toiletmap.org.uk is moving from an older codebase to this one. Report problems with
the current site here too.

Out of scope:

- Problems in services we use (Auth0, Cloudflare, Supabase, GitHub, OpenStreetMap,
  Nominatim, postcodes.io). Please report those to the provider. Tell us too if our
  setup makes it worse.
- Denial of service by sheer volume, and findings that need a large number of requests.
- Social engineering, phishing and physical attacks.
- Reports from automated scanners with no working example of the impact.
- Wrong or out-of-date toilet information. Use **Report a problem** on the toilet, or
  the feedback form on the website.

## Testing rules

- Test against your own local copy where you can. The [README](README.md) explains how
  to run the whole stack on your machine, with a test sign-in server.
- On the live service, use your own account only. Do not access or change other
  people's data.
- Do not edit, move or remove real toilets. Thousands of people rely on the map. If you
  must show a write problem live, change one toilet and tell us which one in your report.
- Do not run load tests or high-volume scanners against the live service.
- Stop and tell us if you come across personal data. Do not keep or share it.

We will not take legal action against anyone who follows these rules and reports in
good faith.

## Supported versions

The website, API and admin are deployed from the `main` branch, so only the current
deployment is supported. Fixes go out with the next deploy; there are no back-ports.

For the mobile app, only the latest release in each store is supported.

## What to expect

- We are a small team, mostly volunteers. We aim to acknowledge your report within
  7 days.
- We will tell you whether we can reproduce the problem and what we plan to do.
- We will keep you updated in the private advisory until it is fixed.
- When the fix is live we may publish the advisory. We will credit you by name unless
  you ask us not to.
- We cannot pay bug bounties.
