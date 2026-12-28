# remember.me — API

Backend of remember.me: frames on a 1000×1000 wall, holds while a buyer pays, payment webhooks and reports.

## Stack

- Node.js 22 running TypeScript directly (type stripping, no build step), Fastify 5
- PostgreSQL 16: a `cells` table with a `(x, y)` primary key makes selling one cell twice impossible; holds and expiry are SQL functions in `db/migrations/001_init.sql`
- Wall rules (zones, prices, the heart, link check): `src/domain/wall.ts`, identical to the web repo's copy

## Endpoints

| Method | Path | |
|---|---|---|
| GET | `/health` | liveness + DB |
| GET | `/wall/stats` | frames and cells left |
| GET | `/wall/cells` | every active frame, light (columns, no notes): what the site loads the wall from |
| GET | `/wall/frames?x0&y0&x1&y1` | active frames in a window (≤ 500×500), whole |
| GET | `/wall/recent?limit` | the newest active frames, newest first (default 12, up to 30); for the "Just immortalized" feed, shared for 3 s |
| GET | `/wall/live?since&recent&top&slow` | what an open wall polls, in one request: `now` (pass back as the next `since`), `pricing` (as `/wall/pricing`), `recent` (as `/wall/recent`), `unwrapped` (gifts unwrapped since `since`, as `/wall/unwrapped`); with `slow=1` also `countries` and `communities` (the top). `no-store` |
| GET | `/price?x&y` | current price of the 1×1 frame on that cell (`priceCents`, `priceUsd`, `nextPriceCents`, `leftAtPrice`) and zone, or `out_of_bounds` / `heart_not_for_sale` / `zone_closed` |
| GET | `/wall/pricing` | frames sold per zone, current price step of each zone, open waves, founders left; shared for 3 s |
| POST | `/reservations` | hold a spot for 15 min and get a checkout link |
| POST | `/webhooks/payments` | payment provider callback: hold → frame |
| GET | `/frames/:id` | one active frame, with its `number` and `storyUrl` |
| GET | `/frames/by-number/:number` | the same, found by the number on its story card (`#4812` → `4812`) |
| GET | `/frames/:id/story.jpg` | the frame's 9:16 story card (1080×1920 JPEG) |
| POST | `/frames/:id/reports` | report a frame |
| GET | `/frames/:id/profile` | the public profile of the frame's owner, which the card links to (`handle`, `name`, `frames`), or 404 `no_profile` |
| GET | `/profiles/:handle` | a public profile: name, bio, photo and every live frame of its owner key (with `beatAt`); never the gifts it gave. Every key has one from its first frame on (migration 017) |
| GET | `/handles/:handle` | is a handle free (`available`, `error`: `handle_taken`, `handle_reserved`, …) |
| GET | `/communities?limit&q` | the communities' top, most members first (default 10, up to 50); with `q`, only those whose name has that text in it, wherever they stand (each with its own `place`; the whole name, then its start, then a word's start, then anywhere). `total`: every community |
| GET | `/ranks/buyers?limit` | the buyers with the most points (`ZONE_POINTS` in `wall.ts`: only the zone of the frames they bought for themselves counts, gifts count for nobody), with their public profile and frames by zone (default 50, up to 100); shared for 15 s |
| GET | `/me/rank` | the owner key's own place in that ranking (`rank: null` before it buys a frame for itself), `of` how many |
| GET | `/communities/:id` | a community's plate: name, description, picture (its own, else the head's photo), members, place of how many, its head frame |
| PUT | `/me/communities` | name or rename the community round one of the owner key's frames (`frameId`, `name`, `description`; the picture: `photoKey` from `POST /photos`, `null` for the head's photo, left out keeps it); the first time only once more than 8 people settled round it. Answers with the plate and `frameIds`, its live frames |
| GET/PUT | `/me/profile` | the owner key's own profile (`profile: null` before its first frame): read or change (`handle`, `name`, `bio`; the picture: `photoKey` from `POST /photos` or `photoFrameId`, neither keeps it). Always public: there is no taking it down |

Not wired yet: photo upload and moderation, the captcha provider, the payment provider. Until a payment provider is configured, `POST /reservations` answers `503 payments_unavailable`.

## The heart

The wall is 1002×1002 cells. The heart is the 12×12 block at the center (cells 495–506). It is not sold on the site: `POST /reservations` refuses any spot that touches it (`heart_not_for_sale`), and the database enforces the same rule (`frames_off_heart` in `db/migrations/007_heart_12x12.sql`). The deal is closed in person, from $10,000.

To put the owner on the wall, upload their photo with `POST /photos` (it returns a `photoKey`), then run in the database:

```sql
select place_heart('Owner name', 'Their note', '<photoKey>', 12000, 'deal-001');
-- name, note, photo key (or null), price paid in whole USD (stored in cents), your reference for the deal
```

The frame goes live at once and gets its number and story card like any other. A second call raises `heart_sold`.

## Story cards

Every frame that goes live gets a number (`I'm #4,812 on the wall. Forever.`), handed out by a trigger in `db/migrations/003_frame_numbers_and_stories.sql` in the order frames are activated.

`src/domain/story.ts` draws the 9:16 card with sharp: the site's leather folio over the wall, with the number, the photo in pewter (or the initials), the name, and a wax seal for every tag. The neighbours on the wall behind are made up. Where everything goes is in `src/domain/storyCard.ts`, shared with the site; the art is small PNGs in `assets/story`, printed by `npm run story-art` in the web repo. Text is set with the bundled fonts (`assets/fonts`, all SIL OFL: Inter, Texturina, Doto, Pixelify Sans), so cards look the same on every server.

After a payment the server renders the card in the background and keeps it in `frame_stories`. A card that isn't ready yet is rendered when someone asks for it. The queue is the database (paid frames with no card), so a restart loses nothing; it may move to BullMQ with Redis later. With object storage on (below) cards go to the bucket and `/frames/:id/story.jpg` redirects there. `STORY_SITE_LABEL` sets the site name printed on the card (default: `FRONTEND_URL` without the scheme).

## Photos and story cards: object storage

Without `STORAGE` the bytes stay in Postgres (`photos.data`, `frame_stories.data`) and the API serves them: that is how local runs, tests and CI work.

With `STORAGE=s3` they go to an S3-compatible bucket (Cloudflare R2) and browsers read them from its public address, not through Node:

- photos: `photos/<photoKey>`; frame answers give `photoUrl` (and `/wall/cells` its `photoBase`) on `S3_PUBLIC_URL`. Old links `/photos/:key` redirect there (301).
- story cards: `stories/<frameId>-<random>.jpg`, a new name each time a card is drawn. `storyUrl` stays on the API: it checks the frame is still live, then redirects (302).
- Rows stay in Postgres (`data` null, `frame_stories.object_key`): they say a photo exists and which frames have a card.
- On start the server moves whatever is still in Postgres into the bucket (`src/moveToStore.ts`), a few at a time; stopping halfway loses nothing.
- `/health` says `"storage": "s3"` or `"db"`.
- Hiding a frame does not delete its objects yet: photo and card names are random, but whoever has the link can still open it.

| Env | |
|---|---|
| `STORAGE` | empty (Postgres) or `s3` |
| `S3_ENDPOINT` | S3 API address, R2: `https://<account id>.r2.cloudflarestorage.com` |
| `S3_BUCKET` | bucket name |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | an R2 API token with Object Read & Write on this bucket |
| `S3_PUBLIC_URL` | where browsers read the bucket: its `r2.dev` address or a custom domain |
| `S3_REGION` | default `auto` (right for R2) |

Setting up R2: create a bucket; Settings → Public access: turn on the `r2.dev` address (or connect a domain, which also gets Cloudflare's cache); Settings → CORS policy: allow `GET` from the site's origins (`https://ramirkolesnik.github.io`, `http://localhost:3000`): the site downloads story cards with `fetch` to share them; R2 → Manage API tokens: a token with Object Read & Write on the bucket. Then put the env vars on the Render service and redeploy.

## Run locally

```bash
docker compose up            # Postgres + API on :8080
# or, with your own Postgres:
npm install
DATABASE_URL=postgres://... npm start   # applies migrations, then serves
TEST_DATABASE_URL=postgres://postgres@localhost:5432/postgres npm test
```

CI (`.github/workflows/ci.yml`) typechecks, runs the tests against Postgres, boots the server and builds the Docker image.

Render redeploys the test API by itself after every push to `main` whose CI checks pass (`autoDeployTrigger: checksPass` in `render.yaml`, Auto-Deploy “After CI Checks Pass” in the service settings). No secret is needed, but the Render GitHub app must have access to this repository (GitHub → Settings → Applications → Render): without it Render never hears about new commits.
