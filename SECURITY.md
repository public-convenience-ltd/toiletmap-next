# Security policy

## Report a vulnerability

Please report it privately through GitHub: open the
[Security tab](https://github.com/public-convenience-ltd/toiletmap-next/security) and choose
**Report a vulnerability**. Only the maintainers see the report. Say what you found, how to
reproduce it and what an attacker could do with it.

Please do not open a public issue or pull request about a vulnerability.

## Scope

In scope: the code in this repository and what is built from it.

- The website (`apps/toiletmap-client`), which replaces the legacy site at www.toiletmap.org.uk.
- The API, including the legacy GraphQL endpoint (`apps/toiletmap-server`).
- The admin dashboard at `/admin` on the API (`apps/toiletmap-server/src/admin`).
- The Toilet Map mobile app (`apps/toiletmap-app`).
- The GitHub Actions workflows (`.github/workflows`).

Out of scope: problems in services we use (such as Auth0, Cloudflare, Supabase and GitHub;
report those to the provider), volume-based denial of service, social engineering, and wrong
toilet information (use **Report a problem** on the toilet).

When testing, use a local copy where you can (see the [README](README.md)). On the live
service, use only your own account, do not change real toilets, and do not run load tests or
bulk scanners.

## What to expect

We are a small team. We aim to reply within 7 days, keep you updated in the private report
until it is fixed, and credit you when we publish the fix, unless you would rather we did not.
We cannot pay bug bounties.
