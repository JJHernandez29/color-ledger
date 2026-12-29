# Cloudflare Pages adapter

This optional backend shares its interface and pricing logic with the [web app](../color-ledger/web). The build copies that source, adds device-signed uploads, updates the service worker and bundles the Pages worker with esbuild. Keep the two package directories adjacent.

## Local validation

With Node.js 24, run these commands from this directory.

```sh
npm ci
npm test
npm run build
node scripts/validate.mjs
```

Tests exercise the storage adapter with in-memory SQLite, simulate two independently edited shelves, and verify identity checks and signed report uploads. Local builds require no cloud account.

## Configuration

- Copy [wrangler.example.json](wrangler.example.json) to the ignored `wrangler.json`. Supply your own Pages project, D1 configuration and Access settings. The [schema](schema.sql) defines tables and indexes for summary storage, upload limits and product revisions.
- Configure the public-facing access policy before exposing a deployment. The worker handles the shelf and archive routes separately from calculator access. Shelves use an independent bearer credential. The archive checks a dedicated service credential.
- The optional `PUBLIC_CALCULATOR` setting changes how visitors reach the calculator and upload summaries. Review [the worker](src/worker.js) and the gateway configuration before enabling it.
- The [PC archive](../color-ledger/pc-archive) uses a separate origin and credential on Windows. Keep all service credentials outside the web bundle and repository.

The deployment command publishes the contents of `dist/` to the configured project. Building and testing do not publish anything.
