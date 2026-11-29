# Quartu

A minimal [SvelteKit](https://svelte.dev/docs/kit) starter that runs on
[Cloudflare Workers](https://developers.cloudflare.com/workers/), with automatic deployments from Git.

## Stack

- SvelteKit 3 + Svelte 5, TypeScript, SSR
- `@sveltejs/adapter-cloudflare` (Workers target)
- Wrangler for local previews and manual deploys
- Prettier + ESLint

## What's included

- `/` — starter page with a client-side counter and a server-loaded API message
- `/api/hello` — example server endpoint returning JSON
- Cloudflare Workers build configuration in `wrangler.jsonc`

## Local development

Requires Node.js 22.12 or newer (see `.nvmrc`).

```sh
npm install
npm run dev
```

The dev server runs on <http://localhost:5173>.

## Build and preview

```sh
npm run build
npm run preview
```

`npm run preview` serves the built app with `wrangler dev`, so it runs in the same
Workers runtime as Cloudflare.

## Checks

```sh
npm run check   # type checking
npm run lint    # prettier + eslint
npm run format  # format files
```

## Security

See [SECURITY.md](SECURITY.md) for the vulnerability disclosure policy and the security controls
in place.

## Deploying to Cloudflare Workers

Deployment is handled by Cloudflare's Git integration (Workers Builds), so every push deploys automatically.

1. Push this repository to GitHub.
2. In the Cloudflare dashboard, go to **Workers & Pages → Create → Workers → Connect to Git**
   and select the repository.
3. Use these build settings:

   | Setting          | Value                 |
   | ---------------- | --------------------- |
   | Framework preset | SvelteKit             |
   | Build command    | `npm run build`       |
   | Deploy command   | `npx wrangler deploy` |
   | Root directory   | `/`                   |
   | `NODE_VERSION`   | `24`                  |

   `NODE_VERSION` is only needed if the build image's default Node version is older than 22.12.

4. Save and deploy. Cloudflare installs dependencies, runs the build, and deploys the Worker on
   every push. The Worker name comes from `name` in `wrangler.jsonc`.

Once connected:

- Pushes to the production branch (`main`) deploy to the production URL.
- Pushes to any other branch, and pull requests, create preview deployments with their own URLs.

No repository secrets or workflow files are required.

### Manual deploy

To deploy from your machine instead, log in once with `npx wrangler login`, then run:

```sh
npm run deploy
```

This builds the app and deploys the Worker named `quartu`. Change the name in `wrangler.jsonc` if
your Worker uses a different name.

## Project structure

```text
src/
  app.css                   global styles
  lib/                      shared code and assets
  routes/
    +layout.svelte          root layout
    +page.svelte            home page
    +page.server.ts         server-side data loading
    api/hello/+server.ts    example API endpoint
static/                     static assets served as-is
vite.config.ts              Vite + SvelteKit + Cloudflare adapter
wrangler.jsonc              Cloudflare Workers configuration
```

## Adding features

Use the Svelte CLI to add common tooling:

```sh
npx sv add
```

For example, `npx sv add tailwindcss` or `npx sv add vitest`.
