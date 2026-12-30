<img src="color-ledger/web/icon.svg" alt="" width="72" height="72">

# Color Ledger

An offline-first web app for calculating salon material costs. Enter package prices and the amount of each product used in a formula. Color Ledger calculates the cost of the mix and shows how much of the service charge remains after materials.

To reproduce the example below, choose **1.5 oz** of each sample product and enter a **$50** service price. The mix costs **$9.45**. Billing materials separately brings the total to **$59.45**. Including them in the service price leaves **$40.55** before other expenses. The [pricing tests](color-ledger/tests/core.test.mjs) cover both cases.

<p align="center">
  <img src="docs/color-ledger.png" alt="Calculate a mix" width="280">
  <img src="docs/color-products.png" alt="Browse the product shelf" width="280">
</p>

## Run locally

Use Node.js 24 with npm. From the repository root, run

```sh
cd color-ledger
npm ci
npm run dev
```

Open [the local preview](http://127.0.0.1:8787/). Add a product, save a calculation, change its price and reopen the saved entry. The entry retains its original cost while a reused formula picks up the latest price.

The preview serves the app on loopback and keeps submitted summaries in memory. The browser stores the shelf, in-progress draft and saved calculations in IndexedDB. Cross-device shelf sync requires the separate Pages backend.

For an offline example that resets on reload, [build the standalone calculator](cloudflare-pages/README.md#standalone-calculator). It uses the two sample products shown above and keeps edits in memory.

## Features

- Mix up to 100 product rows, including repeat uses of the same product.
- Convert grams and weighed ounces or milliliters and US fluid ounces. Weight and volume stay separate.
- Compare the price a client pays and the amount left after materials for each pricing option.
- Catch missing quantities and invalid service prices before saving a report.
- Search products by name, type or category. Choose **Show more** to browse the next 50 matches.
- Reuse a saved formula at current prices while keeping the original report intact.
- Reopen the app offline after its service worker has cached the assets.
- Export and restore a validated JSON backup. Keep backups private because they can include names and service notes.

## Project layout

| Directory | Purpose |
| --- | --- |
| [Web app](color-ledger/web) | Calculator, pricing rules, IndexedDB, service worker and shelf sync |
| [Worker](color-ledger/worker) | Embedded app assets and bounded daily summaries |
| [Cloudflare Pages](cloudflare-pages) | Optional D1 storage, signed uploads and shared product shelves |
| [PC archive](color-ledger/pc-archive) | Optional Windows utility for local copies of summary reports |

Daily summaries are enabled by default. Turn them off under **Settings > Daily sync**. They omit client names, notes and individual formulas. Each summary describes an overlapping 30-day period. Use the JSON export for a complete device backup. A [shared shelf](cloudflare-pages/SHARED_PRODUCTS.md) transfers product details separately. Anyone with the shelf link can edit it.

## Test and build

In the inner `color-ledger` package, run

```sh
npm test
npm run build
node scripts/validate-artifact.mjs
```

The web suite covers pricing, rounding, saved history, offline caching, reporting, retry behavior and user interactions. A placeholder manifest supports local builds. Hosting requires your own configuration. For the additional storage and synchronization tests, see the [Pages guide](cloudflare-pages/README.md).

## Development history

The original November 5, 2026 web commits covered the calculator, offline cache, summary scheduling and PC archive. Source files dated November 6 added the shared-shelf API, synchronization client and conflict tests. The web and Pages packages share the same calculator code.

The December 29, 2026 source update brings the calculator to version 1.5.0. It adds side-by-side pricing and input validation, checks the app shell before marking offline setup complete, and preserves product links when an interrupted shelf merge resumes.
