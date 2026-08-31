# XIV Legacy Rotations

Openers, consumables and cast statistics for FFXIV legacy ultimates (UCoB, UWU, TEA, DSR, TOP),
extracted by aggregating the top-ranked FF Logs parses — consensus across many logs, not one lucky
rank 1. (Gear isn't recorded in FFXIV combat logs, so the site doesn't pretend to know it.)

Single Cloudflare Worker: a weekly cron crawls the FF Logs v2 API into D1, aggregates into KV,
and serves a no-build vanilla JS SPA from static assets.

## Setup

1. **FF Logs API client** — create one at <https://www.fflogs.com/api/clients> (any redirect URL
   works; only client credentials are used). Put the ID/secret in `.dev.vars`:

   ```
   FFLOGS_CLIENT_ID=...
   FFLOGS_CLIENT_SECRET=...
   ADMIN_TOKEN=<long random hex>
   ```

2. **Cloudflare resources** (once, requires `npx wrangler login`):

   ```
   npx wrangler kv namespace create PUB
   npx wrangler d1 create xiv-legacy-rotations
   ```

   Copy the printed IDs into `wrangler.jsonc`, then apply the schema:

   ```
   npx wrangler d1 execute xiv-legacy-rotations --local  --file schema.sql
   npx wrangler d1 execute xiv-legacy-rotations --remote --file schema.sql
   ```

3. **Secrets** (production):

   ```
   npx wrangler secret put FFLOGS_CLIENT_ID
   npx wrangler secret put FFLOGS_CLIENT_SECRET
   npx wrangler secret put ADMIN_TOKEN
   ```

## Develop

```
npm run dev          # wrangler dev on :8787 (add --test-scheduled to curl the crons)
npm run smoke        # unit-test consensus/aggregation, writes scripts/fixtures/
```

Drive the crawler by hand (same handlers the crons call):

```
curl -X POST localhost:8787/admin/discover    -H "Authorization: Bearer $ADMIN_TOKEN"  # find encounter IDs/partitions
curl -X POST localhost:8787/admin/crawl       -H "Authorization: Bearer $ADMIN_TOKEN"  # seed a run
curl -X POST localhost:8787/admin/tick        -H "Authorization: Bearer $ADMIN_TOKEN"  # process ~12 tasks
curl -X POST localhost:8787/admin/budget      -H "Authorization: Bearer $ADMIN_TOKEN"  # FF Logs points spent
curl -X POST localhost:8787/admin/reaggregate -H "Authorization: Bearer $ADMIN_TOKEN"  # re-run aggregation only
```

## How it works

- **Weekly seed cron** (`0 3 * * 1`) creates a run with one `rankings` task per encounter×job (105).
- **Drain cron** (`*/5 * * * *`) processes ~12 tasks per tick, self-throttling off FF Logs'
  `rateLimitData` (backs off above 80% of hourly points). A full crawl takes ~2 days.
- `rankings` → top 50 parses (gear embedded) → `extract` tasks (per-player cast/buff tables;
  actor IDs resolved once per report and cached) → `opener` tasks for the top 20 (first 45s of
  cast events).
- `aggregate` runs pure functions ([src/consensus.js](src/consensus.js),
  [src/aggregate.js](src/aggregate.js)) over the stored extracts and publishes JSON to KV —
  re-runnable without spending API points via `/admin/reaggregate`.
- Opener consensus: casts are split into a GCD track and woven oGCDs (classified via XIVAPI
  ActionCategory, cached in D1; timing heuristic as fallback), then a majority-prefix walk over
  the GCD track (agreement % decays honestly) with the commonly-woven oGCDs attached per slot,
  plus the top 3 exact GCD-sequence variants.

## Attribution

All data comes from [FF Logs](https://www.fflogs.com). Non-commercial fan project;
FINAL FANTASY XIV © SQUARE ENIX CO., LTD.
