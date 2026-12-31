# ProjectOS feature set

This is the feature set ProjectOS is built against. It was assembled from the core of monday.com Work Management and ClickUp, with ideas from Asana, Notion and Airtable. Every row is marked:

- ✅ built and working in this repo
- 🟡 partly built
- ⏭️ not built yet, a candidate for later

## 1. Workspaces, structure and access

| Feature | Inspired by | Status |
|---|---|---|
| Multiple workspaces, switcher, icon and colour | monday, ClickUp Spaces | ✅ |
| Folders (nested), boards, docs and dashboards in a sidebar tree | monday folders, ClickUp Folders/Lists | ✅ |
| Favourites | both | ✅ |
| Roles: owner / admin / member / viewer / guest | monday | ✅ |
| Board privacy: main / private / shareable; board-level owner, editor and viewer roles | monday | ✅ |
| Guests for clients and contractors: they see only the boards you share, and can comment or edit items (per board); board owners can invite them | monday | ✅ |
| Invites by email or shareable link, pending invites, revoke | both | ✅ |
| Teams | monday Teams, ClickUp Teams | ✅ |
| Public REST API (`/api/v1`), including automations, goals and dashboard numbers, with a reference page, OpenAPI file, and read-only or expiring tokens | monday API, ClickUp API | ✅ |
| Claude connector (remote MCP server with OAuth sign-in, read-only or read and edit) | monday MCP, ClickUp MCP | ✅ |
| SSO (Cloudflare Access), Turnstile bot protection | enterprise SSO | ✅ (optional config) |
| Workspace usage stats | monday admin | ✅ |
| SCIM provisioning, audit log export | enterprise | ⏭️ |

## 2. Boards and items

| Feature | Inspired by | Status |
|---|---|---|
| Groups: colour, collapse, rename, duplicate, archive, reorder | monday | ✅ |
| Items with subitems (own values), inline rename, drag-and-drop reorder | monday subitems, ClickUp subtasks | ✅ |
| Item terminology per board (task, deal, bug…) | monday | ✅ |
| Bulk actions: set status, move, duplicate, archive, delete, AI fill | monday batch actions | ✅ |
| Undo for archive and delete; Trash with a 30-day restore window; archived boards | monday archive/trash | ✅ |
| Duplicate board (with or without items); save as template | both | ✅ |
| Templates: Project, CRM, Bug tracker, Content calendar, Hiring, OKRs, Blank | monday template centre | ✅ |
| AI board builder (describe it, get columns, groups, views and sample items) | monday AI, ClickUp Brain | ✅ |
| CSV import with column mapping (auto-creates statuses/options, matches people); CSV export | both | ✅ |
| Move items across boards (columns mapped by title and type) | monday | ✅ |
| Timesheets: time per person, item or board by week or month, filters, corrections, CSV export | monday | ✅ |
| Copy boards from monday.com with groups, columns, items, subitems, people, tracked time and comments | ClickUp importer | ✅ |
| New boards from CSV files, with column types and date order worked out from the data | both | ✅ |
| Due dates in your own calendar: private iCalendar address, plus Google Calendar and Outlook sync (needs keys) | both | ✅ |
| Offline: open recent boards and docs, edit items, comment and write; sent on reconnecting, with a choice when someone else changed the same thing | neither fully | ✅ |
| Public read-only share link | monday shareable boards | ✅ |

## 3. Column types (27)

Supported types: text, long text, status (custom labels with a "done" flag; also used for priority), people, date (optional time), timeline, numbers (unit, decimals, summary), dropdown, tags, checkbox, link, email, phone, rating, progress (from status columns), formula, files (R2), time tracking (timer and logged time, per person), connect boards, mirror (via a connected board), dependency, location, colour, vote, creation log, last updated and item ID.

| Capability | Status |
|---|---|
| Button column (trigger automations by click) | ⏭️ |
| Column settings, rename, description, resize, reorder, hide per view | ✅ |
| Per-group summary footer (status "battery", sum/avg/min/max, date ranges, people, checkbox x/y) | ✅ |
| Formula language: `{Column}` references, IF / AND / OR, maths, text, DAYS, dates, SUM and more, with live validation | ✅ |
| Changing a column type clears incompatible values | ✅ |

## 4. Views (8, saved per board, with shared or personal settings)

| View | Inspired by | Status |
|---|---|---|
| **Table**: sticky header and name column, inline cells, subitems, summaries, drag reorder, context menu | monday Main Table | ✅ |
| **Kanban**: by status or group, drag between lanes, card fields picker | both | ✅ |
| **Calendar**: month or week, drag to reschedule, timeline spans | both | ✅ |
| **Timeline / Gantt**: day/week/month zoom, drag/resize bars, milestones, dependency arrows, today line | monday Gantt, ClickUp Gantt | ✅ |
| **Chart**: bar/stacked/pie/donut/line, any column, count/sum/avg, data table | monday Chart view | ✅ |
| **Workload**: per person per week, effort column, capacity colours | monday Workload, ClickUp Workload | ✅ |
| **Files**: gallery of every attachment on the board | monday Files view | ✅ |
| **Form**: public form builder with live preview; submissions create items (Turnstile) | monday WorkForms, ClickUp Forms | ✅ |
| Toolbar: search, person filter, advanced AND/OR filters, multi-level sort, hide columns | both | ✅ |
| Mind map, Map and Table-pivot views | ClickUp | ⏭️ |

## 5. Collaboration

| Feature | Inspired by | Status |
|---|---|---|
| Item updates (comments): markdown, @mentions, replies, reactions, pin, edit, delete, attachments, seen-by | monday Updates | ✅ |
| Live collaboration: every change streams to all viewers (Durable Objects), presence avatars, "who is viewing this item" | both | ✅ |
| Activity log per item and per board (filter by person) | monday Activity Log | ✅ |
| Inbox: mentions, assignments, replies, reactions, due reminders, automation messages; read/unread; real-time toasts | monday Inbox / ClickUp Inbox | ✅ |
| Email notifications (Cloudflare Email Service): mentions, assignments, due today, invites, automation emails | both | ✅ |
| Docs: markdown editor, split preview, autosave, presence, typing indicator, AI writing tools | monday WorkDocs, ClickUp Docs | 🟡 (last-write-wins with a conflict banner, not CRDT co-editing) |
| Real-time chat channels | ClickUp Chat | ⏭️ |

## 6. Automations and integrations

| Feature | Status |
|---|---|
| Sentence-style builder ("When Status changes to Done, move item to group Done") | ✅ |
| Triggers: item created, subitem created, status changed (from/to), column changed, person assigned, item moved to group, update posted, date arrives (with offset), recurring schedule, form submitted | ✅ |
| Conditions ("and only if …") | ✅ |
| Actions: set/clear column, set status, assign person, set date to today, move to group, move to another board, create item/subitem, duplicate, archive, delete, post update, notify, send email, webhook, AI fill, wait | ✅ |
| Recipe library (14 one-click recipes) and "describe an automation" with AI | ✅ |
| Durable execution (Cloudflare Workflows) for waits, AI, email and webhooks; run log with failures | ✅ |
| Loop protection (chained automations limited in depth) | ✅ |
| Outgoing webhooks, HMAC-signed, queue-delivered with retries | ✅ |
| Native third-party integrations (Slack, Gmail, GitHub…) | ⏭️ (webhooks + API cover custom integrations) |

## 7. Reporting and goals

| Feature | Status |
|---|---|
| Dashboards across multiple boards; 12-column widget grid | ✅ |
| Widgets: number/KPI, chart, battery, workload, item list, text, goal, countdown | ✅ |
| Goals / OKRs: objectives with key results; targets that are numeric, percent, done/not done, or computed from board items; owners, due dates, status | ✅ |
| My Work: everything assigned to me across boards, bucketed by due date, one-click done | ✅ |
| Home: overdue / today / this week, recent boards, live activity feed | ✅ |
| Time-tracking reports, timesheets | ⏭️ |

## 8. AI (Workers AI + Vectorize)

| Feature | Status |
|---|---|
| Ask the board (chat over live board data) | ✅ |
| Ask the workspace (semantic retrieval over every board you can see, with source links) | ✅ |
| Summarise an item (values, updates, subitems) | ✅ |
| Generate items into a group; fill a column for up to 50 items | ✅ |
| Improve, shorten, lengthen, translate or summarise text in updates and docs | ✅ |
| Build a whole board from a description; draft an automation from a description | ✅ |
| Semantic search in the ⌘K command palette | ✅ |

## 9. Platform qualities

- ✅ Light and dark theme (system-aware), keyboard shortcuts (⌘K palette, Esc), toasts with undo.
- ✅ Rate limiting, PBKDF2 password hashing, HttpOnly session cookies stored as hashed tokens in KV, per-board permission checks on every endpoint. Uploaded HTML and SVG are forced to download.
- ✅ Code-split SPA (main bundle about 110 KB gzipped), served from Workers Static Assets.
- ✅ Installable app (PWA) for iPhone, Android and desktop: home-screen icon, full screen, phone tab bar, unread count on the icon where supported, opens without a connection. See the README.
- ✅ Push notifications per device for mentions, replies, assignments, due dates, invites and automations.
- Quiet hours with one summary when they end, and a daily digest email, in each person's time zone
- ⏭️ App store versions, multi-language UI.
