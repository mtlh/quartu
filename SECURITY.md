# Security Policy

## Supported versions

Security fixes are applied to the latest commit on `main`. Older commits and Cloudflare preview
deployments are not supported.

## Reporting a vulnerability

Please do not open a public issue for a security vulnerability.

Email [matthewtlharvey@gmail.com](mailto:matthewtlharvey@gmail.com) with the subject
`quartu security`. If GitHub private vulnerability reporting becomes available for this repository,
you can also use the **Security** tab (**Report a vulnerability**).

Include:

- what the issue is and its impact
- steps to reproduce or a proof of concept
- affected routes, headers, or dependencies
- any suggested fix

Do not include live secrets, tokens, or personal data. We aim to acknowledge reports within 7 days
and to fix and disclose accepted issues within 90 days, coordinating disclosure and credit with you.

## Scope

In scope:

- the SvelteKit app and server routes in `src/`
- HTTP security headers (`src/hooks.server.ts`, `_headers`)
- the Cloudflare Worker configuration (`wrangler.jsonc`)
- dependencies declared in `package.json` and `package-lock.json`

Out of scope:

- findings that require a compromised maintainer or Cloudflare account
- Cloudflare or GitHub platform issues
- scanner output without a reproducible impact

## Security controls

- Nonce-based Content Security Policy for production page responses
- Security headers for server-rendered responses and static assets
- HSTS on HTTPS responses
- Dependency audit in CI and weekly Dependabot updates
- Wrangler local secret files (`.dev.vars*`) are gitignored
- HTTP-job request headers and request bodies are stored in D1 because the `quartu-cron` Worker
  must send them; both are treated as secrets — redacted on every API/UI/CLI read path (only a
  "set" indicator is shown) and jobs carrying either require an `https://` URL
