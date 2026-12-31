# ProjectOS

ProjectOS is a work-management platform in the style of monday.com and ClickUp. It is built to run entirely on Cloudflare: the Worker serves the API and the React app, and everything else runs on Cloudflare's own services.

ProjectOS is an independent project. It isn't affiliated with monday.com, ClickUp or the other products it's compared with.

- **Boards:** typed columns, groups and subitems.
- **Views:** eight kinds, from tables and kanbans to timelines and workload.
- **Automation:** a no-code automation builder, plus outgoing webhooks.
- **Collaboration:** dashboards, docs, goals, forms, real-time editing with presence, and an inbox.
- **AI:** an assistant that knows your boards.

See **[FEATURES.md](FEATURES.md)** for the full feature set and how it compares with monday.com, ClickUp, Asana and others.

## Cloudflare architecture

```
             ┌─────────────────────────── Cloudflare edge ───────────────────────────┐
 Browser ──► │ Worker (Hono)  ─ /api/*  REST + auth + rate limiting                  │
   ▲  ws     │   │            ─ /ws/*   ──► Durable Objects (RealtimeRoom, hibernating │
   └─────────┤   │                          WebSockets: board, user, doc rooms)       │
             │   │            ─ /*      ──► Workers Static Assets (React SPA)          │
             │   ├─► D1 (SQLite)       boards, items (JSON values), updates, …        │
             │   ├─► KV                sessions, JWKS cache, cron dedupe              │
             │   ├─► R2                files & avatars (range requests)               │
             │   ├─► Queues ─► consumer: automations, notifications, webhooks,        │
             │   │                       Vectorize indexing (with a dead-letter queue)│
             │   ├─► Workflows         durable automations (waits, AI, email, hooks)  │
             │   ├─► Workers AI (+ AI Gateway)  summaries, writing, board builder     │
             │   ├─► Vectorize         semantic search / "ask your workspace"         │
             │   ├─► Analytics Engine  product analytics events                       │
             │   ├─► Rate Limiting     auth + API limits                              │
             │   ├─► Email Service     mentions, reminders, invites (optional)        │
             │   └─► Cron Triggers     date/recurring automations, reminders, purge   │
             │ Turnstile (signup/forms) · Cloudflare Access SSO (optional)             │
             └────────────────────────────────────────────────────────────────────────┘
```

| Product | Used for |
|---|---|
| Workers + Static Assets | API (Hono) and the SPA from one deployment; `run_worker_first` for `/api/*` and `/ws/*` |
| D1 | Primary database (`migrations/`) |
| Durable Objects (SQLite) | Real-time rooms with the WebSocket Hibernation API: presence, live edits, typing |
| R2 | Attachments, file columns, avatars |
| KV | Sessions (hashed tokens, 30-day TTL), Access JWKS cache, scheduler dedupe |
| Queues | Domain-event bus with retries and a DLQ |
| Workflows | Long-running automations (`wait`, AI fill, email, webhooks) with step retries |
| Cron Triggers | Every 15 minutes: date-arrives and recurring automations. Daily: due reminders, cleanup, Trash purge |
| Workers AI | Llama 3.3 70B (text), BGE base (embeddings) |
| AI Gateway | Optional caching, logging and rate limits for AI calls (`AI_GATEWAY_ID`) |
| Vectorize | Item embeddings for semantic search and RAG |
| Analytics Engine | Event analytics (`projectos_events` dataset) |
| Rate Limiting | `AUTH_LIMITER` (10/min) and `API_LIMITER` (600/min) |
| Email Service (`send_email`) | Notification email; off while `EMAIL_FROM` is empty |
| Turnstile | Bot protection on signup and public forms (optional) |
| Access | Zero Trust SSO: users are created from the Access JWT (optional) |

## Local development

```bash
npm install
```

```bash
npm run db:migrate:local
```

```bash
DW_OFFLINE=1 npm run dev
```

`DW_OFFLINE=1` keeps every binding local, so you don't need a Cloudflare login. Workers AI and Vectorize then fail gracefully: AI features show an error and search falls back to keywords. Drop the flag (after `npx wrangler login`) to use the real Workers AI and Vectorize from local dev.

Other scripts: `npm run typecheck`, `npm run build`, `npm run cf-typegen`.

## Deploying to Cloudflare

1. Log in:

   ```bash
   npx wrangler login
   ```

2. Copy the settings file. Your copy isn't in git, so your IDs and addresses stay out of the repository, and every `npm run` command uses it instead of `wrangler.jsonc`:

   ```bash
   cp wrangler.jsonc wrangler.local.jsonc
   ```

3. Create the resources. The first two print an ID: put them in `wrangler.local.jsonc`, the database's as `database_id` and the namespace's as `id` in both KV entries. If a command offers to add the resource to your config, say no, because it's already there.

   ```bash
   npx wrangler d1 create projectos-db
   ```

   ```bash
   npx wrangler kv namespace create KV
   ```

   ```bash
   npx wrangler r2 bucket create projectos-files
   ```

   ```bash
   npx wrangler queues create projectos-events
   ```

   ```bash
   npx wrangler queues create projectos-events-dlq
   ```

   ```bash
   npx wrangler vectorize create projectos-items --dimensions=768 --metric=cosine
   ```

   ```bash
   npx wrangler vectorize create-metadata-index projectos-items --property-name=workspace_id --type=string
   ```

4. Create the database tables:

   ```bash
   npm run db:migrate:remote
   ```

5. Deploy (builds the app and the Worker, then uploads both):

   ```bash
   npm run deploy
   ```

6. Put the address it prints in `wrangler.local.jsonc` as `APP_URL` and run `npm run deploy` again. Links in emails, calendars and the Claude connector use it. Then open the app and sign up. Anyone who has the address can sign up too; each person starts with a workspace of their own.

To update later, pull the changes and run steps 4 and 5 again.

### Optional settings

These go in `wrangler.local.jsonc` → `vars`. Secrets are set with `npm run wrangler -- secret put NAME`, never in a file that's in git.

- **Your own domain**: replace `workers_dev` with a `routes` entry, as shown in the file, and change `APP_URL` to match. The domain has to be on your Cloudflare account.
- **Email** (`EMAIL_FROM`): a sender on a domain set up for Cloudflare Email Sending. It turns on password resets, workspace invites, and notification emails for mentions, assignments and due dates. Users can turn theirs off, and invite emails are capped at 25 per user per day. In local dev, messages are logged and saved under `.wrangler/tmp/email`.
- **Bot protection** (`TURNSTILE_SITE_KEY`, and the secret `TURNSTILE_SECRET`): a Turnstile widget for signup and public forms, with your hostname added to it. Without the secret, the check is skipped. For local dev, put Cloudflare's always-pass test keys in `.dev.vars`: `TURNSTILE_SITE_KEY=1x00000000000000000000AA` and `TURNSTILE_SECRET=1x0000000000000000000000000000000AA`.
- **Push notifications** (secret `VAPID_KEY`): see [Push notifications](#push-notifications).
- **Google Calendar and Outlook**: see [Due dates in calendars](#due-dates-in-calendars).
- **AI Gateway** (`AI_GATEWAY_ID`): sends AI calls through a gateway for caching, logs and limits.
- **Cloudflare Access** (`ACCESS_TEAM_DOMAIN` and `ACCESS_AUD`): single sign-on.

Durable Object migrations, Queue consumers, Workflows, cron triggers and rate limits are all declared in `wrangler.jsonc` and are created on deploy.

## Project layout

```
migrations/            D1 schema
src/shared/            types, column catalogue, formula engine (shared by Worker + UI)
src/worker/            Hono app, routes/, lib/ (auth, perms, items, automations, ai, templates),
                       realtime.ts (Durable Object), background.ts (queue, cron, Workflow)
src/client/            React 19 SPA: pages/, views/ (8 board views), components/, cells/, lib/
```

## Mobile app (PWA)

The web app installs as an app. On iPhone or iPad: Share → Add to Home Screen. On Android, or Chrome and Edge on a computer: profile menu → Install app.

- `public/manifest.webmanifest` and `public/icons/`: name, icons and shortcuts.
- `public/sw.js`: the service worker. It stores only the app's own files, never anything from `/api`, so no workspace data is kept on the device. Pages come from the network first, with the saved copy as the fallback when there's no answer within 4 seconds. It's registered in production builds only (`npm run build && npm run preview` to try it locally).
- `src/client/lib/pwa.ts`: install prompt, connection state, and the `dw:resume` event, which makes open pages reconnect and refetch after the app was in the background for 30 seconds or lost its connection.

Boards, docs and lists opened before also open offline. Changes to items, updates (comments) and docs are kept on the device and sent in order once there's a connection (`src/client/lib/offline.ts`). If someone else changed the same thing meanwhile, the person chooses which to keep. Changing a board's setup, uploading files and AI need a connection. Copies are deleted from the device at logout.

### Guests

Invite someone as a **guest** from a board's Invite button or from Workspace settings, choose the boards, and choose whether they can comment or edit items. Guests can't see other boards, docs, dashboards, goals, automations or the member list, and can't change a board's columns, groups or views. Linked items from boards they can't open are left out. The rules are in `src/worker/lib/perms.ts`: `requireWorkspace` refuses guests unless a route asks for `"guest"`, and `requireBoard(…, "manage")` is for changes to the board itself.

### Time tracking

A Time tracking column gives each item a timer; time can also be logged by hand in the item's **Time** tab. Every stretch of work is a row in `time_entries` with its person, start and length, and the total in the cell is their sum. **Timesheets** adds them up by week or month in the viewer's time zone and exports CSV. One person has one timer running at a time. The API has the same entries under **Time**.

### Due dates in calendars

**Account → Calendar** puts the due dates of everything assigned to a person in their own calendar (`src/worker/lib/calendar.ts`). It goes one way, from the app to the calendar.

- **Private address.** Works with no setup, in any calendar app that can subscribe to an iCalendar address. The app decides how often it checks.
- **Google Calendar and Outlook.** Kept up to date within a minute or so, in a separate calendar. Each option stays hidden until its keys are set.

To turn on **Google Calendar**:

1. In [Google Cloud Console](https://console.cloud.google.com/), create a project and enable the **Google Calendar API**.
2. Under **Google Auth Platform**, set up the consent screen for **External** users and add the scope `https://www.googleapis.com/auth/calendar.app.created`. It only reaches calendars this app creates. Then set the publishing status to **In production**: while it's "Testing", people are disconnected after 7 days.
3. Under **Clients**, create a **Web application** client with the redirect address `https://<your domain>/api/calendar/callback/google`.
4. Save both values:

   ```bash
   npm run wrangler -- secret put GOOGLE_CLIENT_ID
   npm run wrangler -- secret put GOOGLE_CLIENT_SECRET
   ```

To turn on **Outlook**:

1. In [Microsoft Entra](https://entra.microsoft.com/) → **App registrations**, register an app for "any organizational directory and personal Microsoft accounts", with the **Web** redirect address `https://<your domain>/api/calendar/callback/microsoft`.
2. Under **API permissions**, add the delegated Microsoft Graph permissions `Calendars.ReadWrite`, `offline_access`, `openid` and `email`.
3. Under **Certificates & secrets**, create a client secret. It expires, so note the date. Save the application ID and the secret's value:

   ```bash
   npm run wrangler -- secret put MICROSOFT_CLIENT_ID
   npm run wrangler -- secret put MICROSOFT_CLIENT_SECRET
   ```

Sign-in tokens are stored encrypted with a key made from the client secret, so people connect again after it changes.

### Importing

**New board → Import** copies boards from monday.com or makes one from a CSV file (`src/worker/lib/import-monday.ts`, `import-csv.ts`). For monday.com, the person pastes their own API token; it's sent with each request and never stored. Up to 5,000 items per board. Files, automations and views aren't copied, and connected boards, mirrors and formulas become text.

### Push notifications

People turn them on per device, in the Inbox or under Account → Preferences. `notify()` queues one message per person (`push.deliver`), and `src/worker/lib/push.ts` encrypts and signs it with WebCrypto and sends it to each device's push service. Busy services are retried after 1, 10 and 60 minutes; devices that are gone are removed. Reactions stay in the Inbox only. Signing out stops notifications on that device, and changing the password stops them everywhere else.

They need one secret, a signing key. Without it the switch is hidden. Changing it later makes each device subscribe again the next time the app is opened there.

```bash
node -e 'const k=require("crypto").generateKeyPairSync("ec",{namedCurve:"P-256"}).privateKey.export({format:"jwk"});process.stdout.write(JSON.stringify({kty:k.kty,crv:k.crv,x:k.x,y:k.y,d:k.d}))' | npm run wrangler -- secret put VAPID_KEY
```

### Quiet hours and the daily digest

Both are in **Account → Preferences** and use the person's own time zone. During quiet hours, pushes and emails are kept in `held_notifications`, and the 15-minute cron sends one summary of what's still unread when they end. The digest is one email a day about assigned items that are due, overdue or coming up (`src/worker/lib/digest.ts`); it needs email set up.

## Claude connector (MCP)

The Worker is also a remote MCP server at `/mcp`, so ProjectOS can be added to Claude (or any MCP client) as a custom connector:

1. In Claude, open **Settings → Connectors → Add custom connector** and enter `https://<your domain>/mcp`.
2. Choose **Connect**, sign in to ProjectOS and pick **Read and edit** or **Read only**.

Sign-in is OAuth 2.1 with PKCE and client registration (`@cloudflare/workers-oauth-provider`, tokens hashed in KV). There are 8 read tools and 9 write tools in `src/worker/mcp.ts`. Each one calls the app's own API as the connected user, so permissions, automations and realtime apply as usual. Connected apps are listed under **Account → Connect to Claude**, where they can be disconnected; a password change disconnects them all. `APP_URL` must match the address people use, because tokens are bound to it (for local testing set `APP_URL=http://localhost:5173` in `.dev.vars`).

## Public API

The REST API lives at `/api/v1`, with a reference at `/developers` and an OpenAPI 3.1 file at `/api/v1/openapi.json`. It covers workspaces, boards, groups, columns, items, comments, files, time entries, docs, search, automations, dashboards, goals and webhooks. `GET /dashboards/{id}/data` returns the numbers each widget shows, from the same code the app uses (`src/shared/aggregate.ts` and `src/shared/widgets.ts`). Create a token under **Account → API tokens** (read-only or read and edit, with an optional expiry):

```bash
curl "https://<your-app>/api/v1/boards/<boardId>/items?where[Status]=Stuck" -H "Authorization: Bearer dw_…"
```

Every endpoint is one entry in `src/worker/routes/v1.ts`. That entry sets up the route, checks the input and writes the documentation, so adding an entry is all a new endpoint needs. The unversioned routes under `/api` belong to the app itself and can change without notice.

Webhooks are signed with HMAC-SHA256 (`X-ProjectOS-Signature`) and retried five times over about nine hours if the receiver doesn't answer with a 2xx.

The `daywin:read` and `daywin:write` connector permissions and the `dw_` token prefix come from the app's first name, Daywin. They stay because existing connections and tokens depend on them.

## License

[MIT](LICENSE)
