# remember-me-api

Backend of remember.me ("The Living Wall"): frames on the wall, holds while a buyer pays, payment webhooks, story cards, profiles, gifts, communities, reports. Workspace overview, cross-repo rules and the project docs (`../docs/`: brief, backlog, …): `../CLAUDE.md`. Endpoint table and how to place the heart's owner: `README.md`.

## Rules that matter

- **Never merge to `main` without the owner's explicit yes.** Render redeploys after green CI and runs new migrations on start against the test database; there is no rollback of a migration.
- **Never edit an applied migration.** Add the next numbered file in `db/migrations/` (now up to `017_…`). Each file runs once, in one transaction (`src/db/migrate.ts`, table `schema_migrations`).
- Anything that must be atomic (holds, activation, expiry, gifts, communities, numbering) lives in SQL functions in the migrations, not in TypeScript. To change such a function, `create or replace` it in a new migration.
- The server is the source of truth for prices, zones and who may buy what. Never trust a price, zone or community sent by a client.
- `src/domain/wall.ts`, `profile.ts`, `community.ts`, `api.ts` are byte-identical to the web repo's `app/shared/` copies. Change both, test both. `api.ts` is the contract: every answer is typed by it (`satisfies`, typed `frameView`), every error goes through `fail(code)` (`src/http/errors.ts`) with a code from `ApiErrorCode`; times as ISO strings.
- Only erasable TypeScript: no enums, namespaces or parameter properties; `import type` for types; `.ts` extensions in relative imports. No build step.

## Commands

```bash
npm install
docker compose up                       # Postgres + API on :8080
DATABASE_URL=postgres://... npm start   # migrations, then serve (npm run dev: --watch)
npm run migrate                         # migrations only
npm run typecheck
TEST_DATABASE_URL=postgres://postgres@localhost:5432/postgres npm test   # DB tests are skipped without it
```

Before a PR: `npm run typecheck` and `npm test`. CI (`.github/workflows/ci.yml`) runs the DB and route tests on Postgres, then boots the real server for a short smoke test (no payments, one sandbox purchase) and builds the Docker image. A changed endpoint is tested in `test/routes.test.ts`; update the smoke test only if it uses that endpoint.

## Where things are

- `src/server.ts` — start: migrations, pool, story queue, sweeper (`expire_reservations()` every minute), graceful shutdown.
- `src/app.ts` — `buildApp`: CORS, `/health`, registers the route plugins; `RouteDeps.feeds`.
- `src/feeds.ts` — what open walls poll, each answer shared a few seconds: prices (`wall`, also used by `/price`), newest frames, unwrapped gifts, countries, communities' top. Used by the single endpoints and by `/wall/live` (all of them in one request).
- `src/ranks.ts` — the buyers' ranking: points by zone (`ZONE_POINTS` in `domain/wall.ts`) of the frames people bought for themselves, gifts for nobody; the whole board is worked out at most every 15 s, profiles are read only for the rows asked for. Nothing is stored.
- `src/routes/` — one Fastify plugin per topic, each gets `RouteDeps`: `wall.ts` (stats, the light wall `/wall/cells`, frames in a window, recent, unwrapped, countries, pricing, live, holds), `frames.ts` (card by id / number, story.jpg, reports), `photos.ts`, `reservations.ts` (`/price`, `/reservations`, payment webhook), `me.ts` (`/me/frames`, `/me/country`), `profiles.ts` (public profiles, handles, `/frames/:id/profile`, `/me/profile`), `communities.ts` (top, plate, `/me/communities`), `ranks.ts` (`/ranks/buyers`, `/me/rank`), `gifts.ts`, `sandbox.ts`.
- `src/http/` — helpers for routes: `owner.ts` (`OWNER_HEADER`, `ownerOf`: the `x-owner-key` header → sha256 → `owner_of()`), `frames.ts` (`FRAME_COLUMNS`, `frameView`, `photoExists`), `cache.ts` (`cached(ttl, load)`: one answer per key shared a few seconds, for polled endpoints), `schemas.ts` (shared JSON schemas), `errors.ts` (`fail(code, more)`: an error answer with a code from the contract).
- `src/config.ts` — env vars: `DATABASE_URL`, `CORS_ORIGINS`, `RESERVATION_MINUTES`, `CAPTCHA_SECRET` (empty = skipped), `PAYMENT_PROVIDER` (empty = 503 `payments_unavailable`, `sandbox` = fake checkout), `API_PUBLIC_URL` / `RENDER_EXTERNAL_URL`, `FRONTEND_URL`, `STORY_SITE_LABEL`, `STORAGE` + `S3_*` (object storage, see README).
- `src/domain/` — pure rules with tests: `wall.ts` (zones, prices, waves, heart, tags), `story.ts` (the 9:16 story card, SVG + sharp + bundled Inter in `assets/fonts`), `photo.ts`, `profile.ts`, `community.ts`, `country.ts`.
- `src/stories.ts` — story-card render queue (the queue is the DB: paid frames without a card; a row in `frame_stories` per card, its bytes there or in the bucket).
- `src/moveToStore.ts` — on start with object storage on: moves photos and cards still in Postgres to the bucket.
- `src/milestones.ts` — sales per zone and milestones (`wallNow`).
- `src/geo.ts` — country by IP (fast-geoip / MaxMind GeoLite2; attribution is required before launch).
- `src/adapters/` — `storage.ts` (S3/R2 bucket via `aws4fetch`; null without `STORAGE`: bytes stay in Postgres; `RouteDeps.photoBase` is where photo links point), `payments.ts` (only `sandbox` exists; the real provider is not chosen), `captcha.ts`, `moderation.ts` (stubs).
- `src/routes/sandbox.ts` — fake checkout pages and `/sandbox/countries/fill` (test data). Registered only with `PAYMENT_PROVIDER=sandbox`.
- `db/migrations/` — the schema and the SQL functions: `reserve_frame`, `activate_frame`, `release_hold`, `expire_reservations`, `assign_frame_number` (trigger), `place_heart`, `unwrap_gift`, `owner_of`, `ensure_profile` (trigger `frames_profile`: a key gets its profile when its first frame goes live), heart helpers (`is_heart_cell`, `heart_cells`, `heart_art`).
- `test/` — `node --test`. `db.test.ts` (SQL functions, through `psql`) and `routes.test.ts` (every route through `app.inject()`, a bare app and a sandbox app on one wall, scenarios in order) each create a throwaway database from `TEST_DATABASE_URL`; without it they are skipped.

## Data model in short

- `cells (x, y)` primary key: one cell can never be sold twice. `frames` with `status` `reserved` → `active` (or `hidden` by moderation, `expired` hold). Frames are forever: hidden frames keep their cells and still count as sold.
- The heart: 12×12 block in the centre, never sold on the site (`heart_not_for_sale`, DB constraint `frames_off_heart`); placed by hand with `place_heart(...)`.
- `owners` (key hashes), `profiles` (one per key with a live frame, made by the database; every frame of the key is on it), `communities`, gifts on `frames` (`gift_state`, unwrap token), `frames.source` / `source_frame` (where a buyer came from: `nearby`, `community`), `frames.community_root` (the group's head) and `frames.community` (its named community, kept by triggers from 015: read it, never set it), `photos` (bytea ≤ 400 KB in Postgres, or `data` null and the bytes in the bucket), `reports`.

After a deploy, add a few lines to the matching doc in `../docs/` and tick the item off in `../docs/backlog.md`.

## Known open items

- `story.ts` `ZONE_COLOR` still has the old zone colours. New ones (web `app/shared/tiers.ts`): Chambers `#CF312A`, Arteries `#4D8BFF`, Veins `#3FBF7A`, Capillaries `#C9C3C6`. Deploy only with the owner's yes.
- Not wired: real payment provider, captcha provider, photo moderation. Object storage is coded but off until R2 is set up on Render (README). Hiding a frame does not delete its bucket objects yet.
