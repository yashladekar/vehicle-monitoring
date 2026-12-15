# Vehicle Operation Control (VOC)

A software-only connected-vehicle digital twin: a fleet operations console and a driver app on top of one live simulation. Open the app and use the Demo Director bar at the bottom to run a scenario:

- **CAN spoof attack**: an unknown node floods `0x0C0`, the gateway quarantines the car (U0100), a moving OTA is refused with UDS NRC `0x22`, the release is signed off, and a canary rollout patches the zone once the car is in Park.
- **Cooling valve drift**: P0118 drops the driver's health score. The driver approves the replacement, the part is found ([see Parts replacement](#parts-replacement)), they book a garage and recover. Run it three times to see the part come from a garage, then the warehouse, then a manufacturing ticket.
- **Tunnel dead zone**: a platoon loses the cloud, brakes over V2V, buffers its telemetry and syncs it at the exit.
- **Junction collision**: the driver's car crashes at a signalled junction (B0001) and places an automatic eCall. The cars behind stop on its V2V brake warning (EEBL), other traffic takes another road, and the scene is cleared after 45 seconds.
- **Waterlogged road**: a car hits a hole under water. The shock and wheel slip show in its signals, the area is shared as a V2X hazard message (DENM), and the driver app warns the car behind.
- **Flyover breakdown**: a tyre loses pressure, or on the next run the inverter overheats, on a raised road. The car limits its speed, leaves the flyover before it stops, and a garage visit is booked.
- **Red light violation**: a car runs a red light. Every car is checked at every stop line, and violations are listed under Zones.

Fleet Command also has:

- **Security**: an intrusion detection system that reads only CAN frames. Run a flood, fuzzing or replay exercise on the selected car, isolate it, then evict the node or patch it.
- **Zones**: speed and low emission geofences drawn on the map, and signal priority for two V2X corridors with the average speed before and after.
- **Upkeep**: parts due in the next 90 days. Each car's Forecast tab adds its own ranges and, for electric cars, battery cell balance.
- **Releases**: two different people must sign a release before it can be deployed. The record can be exported.
- **Terminal and Black box** (in the vehicle inspector): send UDS requests to the gateway, and replay the 30 seconds before and 10 seconds after a fault, intrusion or emergency stop.

## Parts replacement

When a fault needs a new part, the driver is asked to approve the replacement in the companion app. Once they say yes, the part comes from the first place that has it:

1. **A garage within 10 km** of the car. It holds the part, and the driver books a drop-off there.
2. **The central warehouse.** It sends the part to the garage nearest the car. The courier takes 2 minutes in the demo, so you can watch it arrive.
3. **Manufacturing.** A ticket is raised (`MFG-…`) with a 10-day due date. When manufacturing marks it delivered, the part travels to the garage the same way.

- Each request is a row in Postgres that moves through fixed states: waiting for the driver, declined, expired, on order, in transit, held at a garage, booked, replaced, cancelled. Every move is checked against the allowed transitions and adds a step to the request's history. Nothing has to keep running while a request waits for the driver or a delivery, which suits serverless functions.
- Waiting on time happens when the list is read: a request with no answer after 48 hours lapses, and a part in transit becomes held when its arrival time has passed.
- Stock is counted per session. Only one garage stocks the cooling valve and the warehouse has one, so the first two approvals use them up. Reset clears the count.
- Two approvals for the last unit at the same moment are serialised by a lock per part family, so only one gets it.
- Closing the fault cancels its request and any open manufacturing ticket. A breakdown booked straight from Fleet Command skips the approval.
- Fleet Command's **Parts** tab groups every request by what it is waiting for. An operator can stand in for manufacturing with **Mark delivered**.
- Other applications get `parts.*` events in the event log and by webhook. Manufacturing can read `GET /api/v1/part-requests` and close a ticket with `POST /api/v1/manufacturing-tickets/{ticketId}/fulfil`.

## Your own streets

The app asks for your location and then runs the fleet on the real roads around you, with 3D buildings and bridges and a live "You" marker. The 3D button switches to a flat map. If you refuse, or there are too few roads nearby, it stays in the synthetic demo city.

- Your exact position stays in the browser, also when you save the fleet as a [workspace](#workspaces). The road query uses a point rounded to about 1 km, sent to a public Overpass server: [ovp.dresel.systems](https://ovp.dresel.systems) for your part of the world, or [private.coffee](https://overpass.private.coffee) when that fails. Map tiles come from [OpenFreeMap](https://openfreemap.org), which sees which area you look at. Neither needs a key.
- These servers are free, allow use by apps and come without guarantees. Do not use `overpass-api.de`: it is for OpenStreetMap mappers and has banned this app.
- They can be slow, so the first visit to an area can take up to a minute. The browser then keeps its roads for 14 days.
- Each area keeps its own saved history.
- Cars slow for bends, stop at lights that go green, yellow, red, and climb ramps onto flyovers. Deck heights are estimated from the OpenStreetMap `layer` tag, at 6.5 m per level.
- Where OpenStreetMap has fewer than eight mapped traffic lights, the busiest junctions get one too. The dead zone scenario marks a stretch of real road as having no coverage; that gap is simulated.
- Location needs HTTPS or localhost.

## Accidents and traffic reports

Diamonds on the map are accidents, roadworks and similar. Triangles are hazards reported by the fleet, with the affected area drawn around them.

- Without a key the traffic reports are **simulated**, and the map legend says so. They stay the same for an hour in each area.
- For real ones, create a free [TomTom](https://developer.tomtom.com) key and set `TRAFFIC_API_KEY` in `apps/server/.env`. The key stays on the server. If TomTom fails, the app goes back to simulated reports.
- TomTom receives a point rounded to about 1 km, never the exact position. Each area is asked for at most once every two minutes, and each server instance sends at most 20 requests a minute.
- Traffic reports are shown on the map and in the driver app. They do not slow the simulated cars.
- The eCall is part of the simulation. **No emergency service is ever contacted.**

## Telemetry detail and real cars

The inspector's Signals tab has two modes. **Trace** (the default) adds sensor noise, gear shifts and pedal work from three short drives. **Synthetic** shows the smooth physics. Neither changes how traffic moves.

The drives in `apps/web/src/simulation/data/drive-traces.json` are **modelled, not recorded**. `apps/web/scripts/build-traces.mjs` builds them and explains how to add a real recording.

An OBD-II bridge, such as an ESP32 or ELM327, can also drive one of the cars. Select a car, choose **Connect a real car**, start listening and copy the example request:

```
POST /api/telemetry/ingest
{ "demoSessionId": "…", "vehicleId": "VOC-0001", "obd": { "0D": 42, "0C": 1850 }, "vss": { "Vehicle.Chassis.Brake.PedalPosition": 0 } }
```

- `obd` takes decoded mode 01 values for PIDs `05`, `0C`, `0D`, `11`, `5A` and `5B`. `vss` takes the paths in `packages/voc-core/src/vss.ts`. Anything else is ignored, and `vss` wins where both give a value.
- Post about once a second. After 5 seconds of silence the car goes back to being simulated. One address may post 300 times a minute; past that the answer is `429` with `Retry-After`.
- Only the newest reading is kept, in the `live_telemetry` table, and the page asks for it once a second while listening.
- The real speed moves the car along the simulated roads. Its position is not sent or used, and it cannot be stopped from the app.
- Anyone who has the session ID can send data to that page, so treat it like a password. This address is for the demo only: a [workspace](#connect-other-applications) needs an API key and uses `/api/v1/telemetry`.

## Workspaces

Without an account, the app is a private demo in one browser. A **workspace** is the same fleet shared by several people and connected applications. Sign in, open the menu next to the title and choose **Save this fleet as a workspace**; the faults, zones and bookings of the demo can come along.

| Role | Can do |
| --- | --- |
| Viewer | See everything, change nothing |
| Operator | Also run the fleet: faults, zones, updates and bookings |
| Owner | Also invite people, manage keys and webhooks, clear the history and delete the workspace |

- Owners invite people with a link that works once, for 7 days. Emails are not verified, so whoever has the link can join.
- Changes by one member or application show up on the other open maps within seconds.
- Every open page still simulates its own traffic, so cars are not in the same spot for everyone. What is shared is what gets saved: faults, hazards, zones, updates, sign-offs and bookings. A viewer's page makes up no faults of its own.
- A workspace saves the middle of its area, rounded to about 1 km, so that every member sees the same streets. The demo never saves it.
- In a workspace, a release is signed with the account that is signed in, so one person cannot sign twice.

## Connect other applications

Owners set this up under **People and connections**.

**API keys** belong to one workspace and can do only what you tick: `fleet:read`, `fleet:write`, `telemetry:write` or `events:read`.

```bash
curl http://localhost:3000/api/v1/incidents -H "Authorization: Bearer voc_…"
```

- `/api/v1/openapi.json` describes every call, for Postman, client generators and similar.
- Answers are `{ "data": … }` or `{ "error": { "code", "message" } }`. A key gets 600 calls a minute on each server instance.
- For a real car, send the body shown under [Telemetry detail and real cars](#telemetry-detail-and-real-cars) to `/api/v1/telemetry` without `demoSessionId`.

**The event log** is at `/api/v1/events`. Pass the `cursor` from the last answer as `after` to get only what is new. Events are kept for 30 days at least.

**Webhooks** call your application when something happens, as signed JSON or as a Slack message.

- Signed calls follow [Standard Webhooks](https://www.standardwebhooks.com): check `webhook-signature` with the secret shown once when you add the webhook.
- A call that fails is tried again after 1, 5 and 30 minutes, 2 hours and 12 hours. The same event can arrive twice, so ignore a `webhook-id` you have already handled.
- The server runs no timers. Retries go out with the next event. `vercel.json` has a daily cron for `/api/maintenance`, which also deletes old events, demos untouched for 7 days and expired sign-ins and invitations. Set `CRON_SECRET` (16+ characters) in the Vercel project to turn it on. On a paid plan, run it every few minutes so quiet workspaces get their retries sooner. Any other scheduler can call it with `Authorization: Bearer <secret>`.
- Addresses on private networks are refused. For local testing set `ALLOW_PRIVATE_WEBHOOKS=true`, never on a server.

To add a REST call, add an entry to `ROUTES` in `packages/api/src/rest.ts`; the OpenAPI description follows by itself. To add a webhook format, such as Teams, add it to `FORMATS` in `packages/api/src/webhooks.ts` and to `WEBHOOK_FORMATS` in `packages/voc-core/src/workspace.ts`.

## Vehicle SOC

`apps/soc` is a separate app for the security team. It shows the alerts from every open copy of the vehicle app, whichever workspace it belongs to, and can act on the cars.

- **Alerts**: a queue with filters and owners. Each alert has its CAN evidence, a timeline, a response playbook, similar alerts and an incident report to export.
- **Response**: an analyst gives a reason and isolates the car or evicts the rogue node. The action counts as done only when the car reports the new state. A flood exploits old firmware, so that car has to be patched from the vehicle app instead of evicted.
- **Risk, threat matrix and audit log**: a 0 to 100 score per car, the Auto-ISAC matrix with what is and is not monitored, and a record of everything people did.

| Role | Can do |
| --- | --- |
| Viewer | Read alerts, vehicles and the threat matrix |
| Analyst | Also investigate, export reports and respond |
| Lead | Also assign alerts to others, resolve them and read the audit log |
| Admin | Also give people roles |

A new account sees nothing until an admin gives it a role. To set up the first admin:

1. Set `SOC_ORIGIN=http://localhost:3002` in `apps/server/.env` and restart the server.
2. Open http://localhost:3002/soc and create your account.
3. The SOC shows that account's ID while it waits for access. Set `SOC_ADMIN_USER_ID` to it in the same file and restart again. It is an account ID rather than an email because emails are not verified, so anyone could sign up with the admin's address.

How the two apps connect: while a car is under attack, the vehicle app reports it through `security.sync` every 3 seconds, and the reply carries any commands from the SOC. The vehicle app must stay open for a command to reach its car. After 20 seconds without a report the SOC shows "No contact", and an unconfirmed command expires after 60 seconds.

Resetting the demo does not erase SOC history.

## How it fits together

| Where | What |
| --- | --- |
| `packages/voc-core` | Shared domain rules: CAN frames, VSS paths, DTC catalog, UDS server and flash interlock, intrusion rules, geofences, wear forecasts, H3 fleet, V2X, OTA sign-off and service logic |
| `apps/web/src/workers/simulation.worker.ts` | Runs the simulation in the browser; the engine is in `apps/web/src/simulation` |
| `apps/web/src/simulation/{place,osm-network}.ts` | Follows the user's location and turns OpenStreetMap roads into a network the cars can drive on |
| `apps/web/src/simulation/trace.ts` | Replays the modelled drives on top of the smooth signals |
| `apps/web/src/components/{map,twin,voc,driver}` | H3 map, 3D X-ray twin, Fleet Command and Driver Companion |
| `apps/soc` | The SOC app, served under `/soc` |
| `apps/web/src/simulation/staging.ts` | Finds junctions, flyovers and open roads to run the scenarios on |
| `packages/api/src/traffic.ts` | Real traffic incidents from TomTom |
| `packages/api/src/routers` | tRPC `fleet`, `vehicle`, `ota`, `geofence`, `service`, `security` and `soc` procedures |
| `packages/api/src/scope.ts` | Decides who may use a fleet: anyone with the ID for a demo, members or API keys for a workspace |
| `packages/api/src/{events,webhooks}.ts` | The event log, written in the same transaction as the change, and webhook delivery from it |
| `packages/api/src/{rest,api-keys}.ts` | The public REST API, its OpenAPI description and its keys. It calls the same procedures as the web app |
| `apps/server/src/public-api.ts` | Connects the REST API and `/api/maintenance` to HTTP |
| `packages/db/src/schema/workspace.ts` | Workspaces, members, invitations, API keys, events and webhooks |
| `packages/db/src/schema/voc.ts` | Incidents, rollouts, release sign-offs, geofences, garage orders, health passports, hazard zones and the newest real-car readings |
| `packages/db/src/schema/soc.ts` | SOC roles, alerts, response actions and the event log |

`apps/web` and `apps/server` deploy to Vercel Serverless, so **never add simulation loops or raw WebSocket servers to `apps/server`**. The server only handles request-sized reads and writes.

- The app works without the backend, but history, bookings and passports need it.
- The demo needs no sign-in. Its rows are scoped by a random session ID stored in the browser. Workspaces need an account or an API key, and the SOC needs a role. API keys are rate limited per server instance. Sign-in and sign-up are limited to 3 tries per address every 10 seconds, counted in Postgres so every instance shares the count.
- The 72 cars are the same in every workspace. Only what happens to them is separate.
- Black box recordings live in the browser's memory and are lost on reload. Security alerts are too in the vehicle app, but the SOC keeps its own copy.
- Anyone who can open the vehicle app can send alerts to the SOC, up to 200 per demo session and 100 every 10 minutes from all demos together. Alerts from workspaces do not count toward the second limit.
- Release sign-off is modelled on UNECE R156 and is not a compliance tool. In the demo, approver names are typed in and not verified.
- The fleet, traffic, demo city, garages, prices and savings are simulated. 72 cars run full physics; the other 2.4 million are statistical.

## Stack

This project was created with [Better-T-Stack](https://github.com/AmanVarshney01/create-better-t-stack), a modern TypeScript stack that combines Next.js, Fastify, TRPC, and more.

## Features

- **TypeScript** - For type safety and improved developer experience
- **Next.js** - Full-stack React framework
- **TailwindCSS** - Utility-first CSS for rapid UI development
- **Shared UI package** - shadcn/ui primitives live in `packages/ui`
- **Fastify** - Fast, low-overhead web framework
- **tRPC** - End-to-end type-safe APIs
- **Node.js** - Runtime environment
- **Drizzle** - TypeScript-first ORM
- **PostgreSQL** - Database engine
- **Authentication** - Better-Auth
- **Turborepo** - Optimized monorepo build system

## Getting Started

First, install the dependencies:

```bash
pnpm install
```

## Database Setup

This project uses PostgreSQL with Drizzle ORM.

1. Make sure you have a PostgreSQL database set up.
2. Update your `apps/server/.env` file with your PostgreSQL connection details.

   For local development, `pnpm run db:start` starts Postgres in Docker.

3. Apply the migrations to your database:

```bash
pnpm run db:migrate
```

Then, run the development server:

```bash
pnpm run dev
```

Open [http://localhost:3001](http://localhost:3001) in your browser to see the web application.
The API is running at [http://localhost:3000](http://localhost:3000).

## UI Customization

React web apps in this stack share shadcn/ui primitives through `packages/ui`.

- Change design tokens and global styles in `packages/ui/src/styles/globals.css`
- Update shared primitives in `packages/ui/src/components/*`
- Adjust shadcn aliases or style config in `packages/ui/components.json` and `apps/web/components.json`

### Add more shared components

Run this from the project root to add more primitives to the shared UI package:

```bash
npx shadcn@latest add accordion dialog popover sheet table -c packages/ui
```

Import shared components like this:

```tsx
import { Button } from "@vehicle-monitoring/ui/components/button";
```

### Add app-specific blocks

If you want to add app-specific blocks instead of shared primitives, run the shadcn CLI from `apps/web`.

## Environment Configuration

Each app owns its environment schema in `.env.schema`. Varlock generates `src/env.ts` during installation; run `pnpm run env:generate` after changing a schema. Commit schemas, and keep secrets in ignored env files or your deployment platform.

Import the generated `ENV` accessor in application code. Shared database and auth packages receive configuration or initialized clients from the application. See [Varlock's monorepo guide](https://varlock.dev/guides/monorepos/).

Bun's automatic env loading is disabled in `bunfig.toml`; the framework integration or server bootstrap loads Varlock. Node deployments must include Varlock and its dependencies alongside the app schema.

Run standalone Node/Bun tools that use Varlock from the owning app directory so they load that app's schema and env files. `env:generate` only generates TypeScript files; it does not initialize environment values in a subsequent command.

## Deployment

### Vercel Services

- Target: web + soc + server. The SOC is served at `/soc` on the web app's address.
- Config: `vercel.json`
- Link the project first: pnpm run deploy:setup
- Local Vercel dev: pnpm run dev:vercel
- Sync preview env: pnpm run env:preview
- Sync production env: pnpm run env:production
- Dry-run check (no upload): pnpm run deploy:check
- Preview deploy: pnpm run deploy
- Production deploy: pnpm run deploy:prod
- Database migrations run as part of the server build, on production deployments only, against the `DATABASE_URL` the site uses. If one fails, the deployment stops and the previous version stays live. The old version keeps running until the new one is ready, so a migration must not break it. Preview deployments never migrate.
- Web requests under `/api/*` route to the server service, which serves those paths directly. Local server URLs include `/api` too.
  Vercel Services share project environment variables, but deploys do not upload local `.env` files automatically. Link the project with `vercel link`, then run the env sync command before your first deploy (otherwise the deployment starts with no env vars), or pass one-off envs with `vercel deploy -e KEY=value`.
  Pass Vercel CLI flags to the env sync command directly, for example: `pnpm run env:production --scope your-team`.
  Next.js builds on Vercel freeze the env into the bundle, encrypted with `_VARLOCK_ENV_KEY`. The env sync command sets a fresh key for that environment, so run it before deploying.

For more details, see the guide on [Deploying to Vercel](https://www.better-t-stack.dev/docs/guides/vercel).

## Project Structure

```
vehicle-monitoring/
├── apps/
│   ├── web/         # Frontend application (Next.js)
│   ├── soc/         # Security operations app (Next.js)
│   └── server/      # Backend API (Fastify, TRPC)
├── packages/
│   ├── ui/          # Shared shadcn/ui components and styles
│   ├── api/         # API layer / business logic
│   ├── voc-core/    # Vehicle domain rules shared by web and API
│   ├── auth/        # Authentication configuration & logic
│   └── db/          # Database schema & queries
```

## Available Scripts

- `pnpm run dev`: Start all applications in development mode
- `pnpm run build`: Build all applications
- `pnpm run dev:web`: Start only the web application
- `pnpm run dev:soc`: Start only the SOC
- `pnpm run dev:server`: Start only the server
- `pnpm run test`: Run unit and API tests (no database needed)
- `pnpm run check-types`: Check TypeScript types across all apps
- `pnpm run db:push`: Push schema changes to database
- `pnpm run db:generate`: Generate database client/types
- `pnpm run db:migrate`: Run database migrations
- `pnpm run db:studio`: Open database studio UI
- `pnpm run deploy:setup`: Link this repo to a Vercel project (first-time setup)
- `pnpm run dev:vercel`: Run the Vercel Services dev environment locally
- `pnpm run env:preview`: Sync local env files to the Vercel preview environment
- `pnpm run env:production`: Sync local env files to the Vercel production environment
- `pnpm run deploy`: Create a Vercel preview deployment
- `pnpm run deploy:prod`: Deploy to Vercel production
- `pnpm run deploy:check`: Dry-run a deploy to preview framework detection and included files without uploading

## Better Auth Schema Generation

After changing auth plugins or schema options, run `pnpm run auth:generate` from the project root. The script runs the Better Auth CLI through `varlock run` from the owning app directory, loading the auth instance from `src/services.ts`. Review the schema changes, then use your ORM's migration workflow to apply them.
