# TraceFX Lens

TraceFX Lens is a personal, single-user AI-assisted trading analysis and trade-journaling application. It turns chart screenshots and market context into structured BUY, SELL, or HOLD analysis, keeps an auditable signal history, provides a macroeconomic news workspace, and lets the user explicitly log actionable signals as trades.

> **Important:** TraceFX Lens is an analysis and record-keeping tool, not a broker, exchange, investment adviser, or automated execution system. Signals are model-generated assessments and can be wrong. Verify prices, market conditions, risk, and order validity independently before placing any trade.

## Contents

- [Product overview](#product-overview)
- [Application areas](#application-areas)
- [TRACE JARVAS Telegram assistant](#trace-jarvas-telegram-assistant)
- [Signal analysis workflow](#signal-analysis-workflow)
- [AI providers and model routing](#ai-providers-and-model-routing)
- [Market data and trading sessions](#market-data-and-trading-sessions)
- [News analysis](#news-analysis)
- [Signal History and Trace Journal](#signal-history-and-trace-journal)
- [Architecture](#architecture)
- [Persistence and offline behavior](#persistence-and-offline-behavior)
- [Technology stack](#technology-stack)
- [Environment configuration](#environment-configuration)
- [Local development](#local-development)
- [Supabase setup](#supabase-setup)
- [Render deployment](#render-deployment)
- [API reference](#api-reference)
- [Repository map](#repository-map)
- [Operational notes and limitations](#operational-notes-and-limitations)

## Product overview

The application is designed around a personal trading workflow:

1. Analyze a chart and produce a structured trading assessment.
2. Review the proposed direction, execution type, entry, invalidation, and profit targets.
3. Save the signal to Signal History.
4. Explicitly log a BUY or SELL signal into Trace Journal when it is to be tracked as a trade.
5. Update the journal record as the trade progresses and review performance.

The application supports forex, commodities, and cryptocurrency instruments from its configured market-pair catalogue. It is a single-user application; it is not designed as a multi-tenant trading platform.

## Application areas

### 1. Analyze — Smart Chart Analysis

The main analysis workspace accepts a chart image and analysis context such as instrument, timeframe, and analysis mode. The analysis pipeline returns a structured result rather than an unstructured chat response.

The signal contract includes:

- **Signal:** BUY, SELL, or HOLD.
- **Execution:** market execution, pending limit, pending stop, or stand aside, with a normalized order type where applicable.
- **Market context:** current market price, market structure, key price levels, and technical rationale.
- **Risk levels:** entry, stop-loss, and TP1, TP2, and TP3.
- **Preferred target:** an AI-recommended main take-profit level and its reason when supplied by the analysis.
- **Risk/reward:** a displayed risk-to-reward assessment.
- **Confidence:** a normalized confidence percentage.
- **Trade management context:** entry trigger and invalidation condition.

The workspace supports two analysis modes:

- **Single Chart:** analyzes the selected chart/timeframe.
- **Top-Down CRT:** evaluates a higher-timeframe context together with a lower-timeframe execution view. The top-down context and execution chart are coordinated as one analysis workflow.

An optional verification step checks the returned analysis and price relationships. The signal sanitizer normalizes the model response and validates execution geometry, including the relationship between order type, entry, and current market price. Validation is intended to catch invalid output; it should not silently substitute a different execution strategy for the one selected by the model.

### 2. Upcoming Macro News

The news workspace brings macroeconomic calendar events and AI-assisted event context into one view. It supports the configured high-impact event currencies and event classifications, including major US releases such as CPI, PCE, PPI, employment/NFP, FOMC, GDP, retail sales, and ISM releases.

The workspace includes:

- Upcoming and released event views.
- Event timing and release countdowns for upcoming events.
- Event details and affected-market context.
- AI-generated event briefs.
- User-triggered news predictions, rather than relying on an unattended prediction scheduler.
- Versioned prediction records so a later forecast does not overwrite an earlier forecast.
- Post-release evaluation records comparing a forecast with the reported result.

News predictions can contain a directional market bias, expected outcome direction, evidence quality, supporting evidence, and a trading plan. Prediction and evaluation data are stored separately so the original forecast remains available after the release.

### 3. Trace Journal

Trace Journal is the personal trade log. A journal entry is created from an existing actionable BUY or SELL signal using the **Log Trade** action in Signal History.

Key behavior:

- HOLD signals cannot be logged as trades.
- A signal can be linked to at most one journal entry.
- The entry preserves the original signal timestamp instead of replacing it with the time the Log Trade button was clicked.
- The original signal details are retained in the journal payload, including entry, stop-loss, take-profit levels, preferred target and reason, and model route.
- The session snapshot is captured for the signal's original timestamp from the historical session source. If that historical snapshot cannot be obtained or validated, the log operation is rejected rather than substituting an estimated session.
- Journal statuses are OPEN, WON, LOST, and CLOSED.
- Status changes can capture trade-management details such as emotional state, notes, used lot size, and number of positions.
- Profit/loss is relevant to WON and LOST outcomes.
- Journal entries are ordered newest logged trades first.

The journal is backed by Supabase and also maintains client-side caches for responsive access and offline continuity.

### 4. History Catalyst

Signal History is the archive of generated signals. It is distinct from Trace Journal:

- Signals are recorded in history as analysis results.
- A BUY or SELL signal only becomes a journal trade after the user chooses **Log Trade**.
- Signal outcomes can be sealed as WON or LOST in the history workflow.
- The history store preserves execution-ticket fields and the original signal timestamp.
- Duplicate signals are reconciled using a signal fingerprint.
- Deletion tombstones are used in the client history layer to prevent deleted records from reappearing during a later synchronization.

Signal History includes chart previews, signal details, model-route attribution, and performance summaries.


## TRACE JARVAS Telegram assistant

**TRACE JARVAS** is the private Telegram companion for TraceFX Lens. It provides read-only access to selected market, signal, news, model, history, journal, performance, risk, and data-quality information. It is designed for the application's single authorized user, not as a public Telegram bot.

### Available commands

| Command | Capability |
|---|---|
| `/start` | Introduce the assistant and initialize the conversation. |
| `/help` | Show the available commands and usage. |
| `/status` | Show the assistant's service/status information. |
| `/news` | Show high-impact USD economic-calendar news, with event times in East Africa Time (EAT). |
| `/predicted-news` | Show saved news predictions separately from the live news calendar. |
| `/history` | Review saved signal-history records. |
| `/signal [PAIR] [TIMEFRAME]` | Retrieve the latest matching saved signal; pair and timeframe filters are optional. |
| `/live-market [PAIR] [TIMEFRAME]` | Retrieve a factual live-market snapshot, including price context and recent market-structure observations. Defaults to XAUUSD H1 when no filters are supplied. |
| `/market [PAIR] [TIMEFRAME]` | Ask for an interpretation of current market conditions and structure using retrieved market data. Defaults to XAUUSD H1. |
| `/performance` | Summarize recorded signal activity and Trace Journal performance, including recorded outcomes and profit/loss. |
| `/insights` | Break down recorded journal performance by instrument and trading session. |
| `/review` | Review recent journal trades and their recorded statuses and results. |
| `/risk` | Audit recorded trade-risk and execution details, such as entry, stop-loss, risk/reward, fills, lot sizes, and position counts. |
| `/data-quality` | Audit available Signal History and Trace Journal records for missing, malformed, inconsistent, or duplicate data that may need attention. |
| `/model-status` | Report configured model/provider availability and the active or recently used model information. |
| `/model-list` | List the models currently available in Model Configuration. |

Commands that accept a pair and timeframe use the application's supported instrument and timeframe data. Examples:

```text
/signal XAUUSD H1
/live-market XAUUSD H1
/market EURUSD M15
```

The assistant also supports natural-language questions for its market and trade-intelligence workflows. Explicit command behavior takes precedence where a command is supplied.

### Access and safety

- The Telegram webhook validates its configured secret and restricts requests to the configured authorized Telegram user ID.
- The bot ignores group conversations, other bots, and unsupported non-text messages.
- Provider credentials and webhook secrets are stored as server-side environment variables; they must never be placed in source control or shared in chat.
- JARVAS is a read-only companion. Its commands retrieve and analyze existing data; they do not place, modify, or close broker trades, and they do not edit or delete Signal History or Trace Journal records.
- Reports reflect the records and upstream data available to the application. Missing historical values are reported as missing rather than reconstructed or invented. A market snapshot can be unavailable or stale when its upstream market-data source is unavailable.
- Performance, risk, and data-quality reports are informational checks of recorded data, not guarantees of trading outcomes or account-level exposure calculations.

### Configuration

The Telegram integration is configured on the server using these environment variables:

| Variable | Purpose |
|---|---|
| `TRACE_JARVAS_BOT_TOKEN` | Telegram bot token. Keep secret. |
| `TRACE_JARVAS_WEBHOOK_SECRET` | Secret used to validate Telegram webhook requests. |
| `TRACE_JARVAS_ALLOWED_USER_ID` | Numeric Telegram user ID permitted to use the private bot. |

Do not commit real values. Configure them in the hosting provider's environment settings. The bot uses the application's configured XKIRO chat integration for supported natural-language replies; the Telegram bot token and webhook secret are not substitutes for the required AI-provider configuration.

## Signal analysis workflow

At a high level, the Analyze request follows this sequence:

1. The browser submits chart and analysis context to the server-side Analyze API.
2. The server prepares the model request and structured output contract.
3. The selected AI provider returns an analysis.
4. The response is parsed, normalized, and validated.
5. Execution order geometry and price relationships are checked by the sanitizer.
6. The result is streamed or returned to the workspace.
7. The client can save the result into Signal History.
8. History synchronization writes to the server-side store when Supabase is configured, with local persistence available as a fallback.

The model proposes the strategy; validation checks whether the proposed order is structurally coherent. A valid signal is not a guarantee of execution, fill, or profitability.

## AI providers and model routing

AI calls are made from server-side code. Provider keys must never be exposed in browser code.

The current provider routing is:

| Route label | Provider/model | Purpose |
|---|---|---|
| **FB** | Google Gemini — `gemini-3.1-flash-lite` | Google AI Studio chart and news analysis |
| **GS** | OpenAI Responses API — `gpt-6.1-sol` | Explicitly selected GPT 6.1 Sol route |
| **GA** | OpenAI Responses API — `gpt-6.3-astra` | Explicitly selected GPT 6.3 Astra route |

The Analyze route uses exactly the model selected in Model Management. It does not silently fall back between providers. The UI records the provider that actually produced the signal: FB for Gemini Flash Lite, HY for Gemini Hydrogen, GM for Gemma 4 26B A4B, QW for Qwen 3.8 27B, and GS or GA for GPT. Retired NV1/NV2 provider codes remain readable on older history records but cannot be selected for new analyses.

## Market data and trading sessions

The repository contains adapters and utilities for:

- Economic-calendar retrieval and normalization.
- Market quote retrieval through the server-side market-quote route.
- Macro context and instrument correlation.
- Live OHLC data helpers and chart verification context.
- Trading-session snapshots.

The live session banner uses a hardcoded East Africa Time (EAT / Africa-Kampala) session schedule, including London and New York daylight-saving changes. Historical journal session capture uses the FXMacroData historical session endpoint and records the resulting snapshot with the trade.

Market quotes and external calendar/session sources are network-dependent. If an upstream provider is unavailable, a request may return an error or unavailable data; the application should not treat a missing quote as a verified live price.

## News analysis

News-related code is organized around separate event, prediction, and evaluation data models:

- `lib/macro-news.ts` and `lib/forex-factory-adapter.ts`: calendar event sourcing and normalization.
- `lib/news-prediction.ts`: prediction schema, supported-event checks, payload validation, and evidence snapshots.
- `lib/news-prediction-store.ts`: persisted prediction versions.
- `lib/news-prediction-evaluation.ts`: comparison of a forecast with the released actual category.
- `lib/news-prediction-evaluation-store.ts`: persisted evaluation records.
- `lib/historical-news-releases.ts`: historical release dataset utilities.

Prediction versions are append-oriented records: creating a revised prediction should preserve the earlier forecast. Evaluation is a separate record and should not rewrite the pre-release prediction. The evaluation logic classifies actual results relative to expectations (above, in line, or below) and accounts for inverse-indicator behavior where configured.

The application includes the underlying prediction and evaluation storage logic; do not assume that every desired aggregate, market-reaction metric, or historical performance dashboard is already implemented.

## Signal History and Trace Journal

### Data ownership

- **Signal History:** server-side signal archive in Supabase when configured, with local fallback and browser persistence.
- **Trace Journal:** Supabase is the source of truth for journal records. Browser caches support faster loading and offline continuity.
- **News predictions/evaluations:** persisted in their dedicated Supabase tables.

### Important distinction

A signal and a trade are not the same record. Signal History records what the analysis generated. Trace Journal records only the actionable signals the user deliberately chose to track.

### Deletion and synchronization

History and journal storage code includes reconciliation and tombstone handling. When modifying deletion or synchronization behavior, preserve the coordination between Supabase, IndexedDB, Local Storage, and the service-worker cache. Do not clear browser databases or caches as a general troubleshooting step without first understanding what user data they contain.

## Architecture

TraceFX Lens is a Next.js App Router application. The main layers are:

- **UI:** React client workspaces under `components/` and route entry points under `app/`.
- **API:** Next.js route handlers under `app/api/`; AI provider keys and database service credentials stay server-side.
- **Domain logic:** shared TypeScript types, market/session utilities, sanitizers, news schemas, and persistence adapters under `lib/`.
- **Database:** Supabase PostgreSQL for signal history, journal records, and news prediction data.
- **Browser persistence:** IndexedDB, Local Storage, and Serwist-managed caches.
- **PWA:** manifest, install support, service worker, precached app routes, and an offline document fallback.
- **Hosting:** Render web service connected to this GitHub repository.

### Main request flow

```text
Browser UI
   |
   v
Next.js App Router pages and React workspaces
   |
   v
Next.js API route handlers
   |                 |
   |                 +----> Google Gemini API (FB or HY, explicitly selected)
   |                 |
   |                 +----> OpenAI Responses API (GS or GA, explicitly selected)
   |                 |
   |                 +----> Calendar / quote / session data sources
   |
   +----> Supabase PostgreSQL
   |
   +----> Local fallback and browser persistence
```

## Persistence and offline behavior

The application uses several persistence layers for different purposes:

| Layer | Purpose |
|---|---|
| Supabase | Durable server-side signal history, Trace Journal, and news prediction/evaluation records |
| IndexedDB | Workspace state and structured browser-side records |
| Local Storage | Lightweight preferences, selected fallback records, and deletion metadata |
| Serwist service worker | App-shell/precache support, offline document fallback, and selected runtime API caching |

The IndexedDB database is named `tracefx_lens_persistence`. Workspace state includes the active Analyze session. The service worker precaches the main application routes and icons, uses an offline fallback for document navigation, and applies a network-first cache to the Trace Journal GET API. Analyze API requests are network-only.

The service worker uses `skipWaiting` and `clientsClaim` so an updated worker can take control after activation. The service worker cache is not a replacement for Supabase or the browser database.

## Technology stack

- **Framework:** Next.js 15 (App Router)
- **Language:** TypeScript
- **UI:** React 19, Tailwind CSS 4, Motion, Lucide React
- **AI:** Google Gemini API via `@google/genai` and OpenAI Responses API, routed by explicit model selection
- **Database:** Supabase PostgreSQL via `@supabase/supabase-js`
- **PWA/offline:** Serwist
- **Build tooling:** npm, ESLint, PostCSS
- **Hosting:** Render

## Environment configuration

Create a local `.env.local` file for development. In Render, add the same variables in the service's Environment settings. Never commit real API keys or service-role credentials.

| Variable | Required? | Description |
|---|---|---|
| `GEMINI_API_KEY` | Required for FB/HY | Server-side Google AI Studio key for Gemini Flash Lite and Gemini Hydrogen. |
| `CLOUDFLARE_ACCOUNT_ID` | Required for GM/QW | Cloudflare account ID for Workers AI. |
| `CLOUDFLARE_API_TOKEN` | Required for GM/QW | Cloudflare API token with Workers AI permission. |
| `OPENAI_API_KEY` | Optional | Server-side key for GPT; only used when GS or GA is explicitly selected and paid access is enabled. |
| `ENABLE_PAID_OPENAI_FALLBACK` | Optional; defaults to `false` | Explicitly permits paid GPT as a last-resort fallback. |
| `SUPABASE_URL` | Required for Supabase persistence | Supabase project URL. |
| `SUPABASE_SERVICE_ROLE_KEY` | Recommended for server persistence | Server-only Supabase service-role key. Never expose it to the browser. |
| `SUPABASE_ANON_KEY` | Optional fallback | Supabase anon/public key if the server-side store is configured to use the anon fallback. |
| `APP_URL` | Optional / deployment-dependent | Public application URL for any feature that needs to construct an absolute app URL. |

Example:

```dotenv
GEMINI_API_KEY=your_gemini_api_key
ENABLE_PAID_OPENAI_FALLBACK=false
# Only add OPENAI_API_KEY if you intentionally enable paid GPT fallback.

SUPABASE_URL=https://your-project.supabase.co
SUPABASE_SERVICE_ROLE_KEY=your_service_role_key
SUPABASE_ANON_KEY=your_anon_key

APP_URL=http://localhost:3000
```

The repository's `.env.example` contains placeholder values. Replace them in your private environment; do not commit actual secrets.

## Local development

### Requirements

- Node.js compatible with the installed Next.js version (Node.js 20 or newer is recommended).
- npm.
- API credentials for the AI provider(s) and Supabase if you want those integrations enabled.

### Install and run

```bash
git clone https://github.com/ForexAuto/Tracefxlens.git
cd Tracefxlens
npm install
```

Create `.env.local` with the variables described above, then start the development server:

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

### Available scripts

| Command | Description |
|---|---|
| `npm run dev` | Start the Next.js development server. |
| `npm run build` | Create an optimized production build. |
| `npm run start` | Start the production Next.js server. |
| `npm run lint` | Run ESLint. |
| `npm run clean` | Remove the local `.next` build directory. |

## Supabase setup

Create a Supabase project and configure the server environment variables before enabling durable server persistence.

SQL files in this repository:

| File | Purpose |
|---|---|
| `supabase/schema.sql` | Core production schema, including `signal_history`, signal performance views, immutable outcome enforcement, and the Trace Journal table/policies. |
| `supabase/migrations/20261126000100_add_model_route_to_signal_history.sql` | Adds model-route attribution to existing signal history installations. |
| `supabase/migrations/20261201000100_create_trace_journal.sql` | Creates the Trace Journal table and its policies/index. |
| `supabase/news-predictions.sql` | News prediction storage schema. |
| `supabase/news-prediction-evaluations.sql` | Post-release prediction evaluation storage schema. |
| `supabase/historical-news-releases.sql` | Historical macro release dataset schema. |
| `supabase/pending-orders-history.sql` | Pending-order history support. |
| `supabase/preferred-take-profit-history.sql` | Preferred take-profit history support. |

For a new database, review and apply the complete `supabase/schema.sql` script in the Supabase SQL Editor, then apply the news and optional feature SQL scripts required by the features you intend to use. For an existing database, apply the relevant migrations in order and inspect the SQL before running it. Avoid blindly rerunning a migration that has already been applied unless it is explicitly idempotent.

The schema includes database-side constraints and triggers for signal outcome locking and execution-ticket immutability. These are intentional data-integrity safeguards.

## Render deployment

The production application is hosted on Render.

- **Service:** `Tracefxlens`
- **Repository:** [ForexAuto/Tracefxlens](https://github.com/ForexAuto/Tracefxlens)
- **Branch:** `main`
- **Build command:** `npm install && npm run build`
- **Start command:** `npm run start`
- **Application URL:** [https://tracefxlens.onrender.com](https://tracefxlens.onrender.com)

The Render service is configured for automatic deployment from `main`. Pushes to that branch trigger a new deployment.

When diagnosing slow starts, distinguish a Render Free-instance cold start from an in-session browser freeze. A Free web service can spin down after inactivity and take time to wake. Client-side navigation, service-worker behavior, browser storage hydration, and expensive component rerenders are separate concerns and should be investigated independently.

The Next.js configuration intentionally uses the regular `next start` server command; do not add `output: 'standalone'` without also changing the Render start/build arrangement to match.

## API reference

The following are the principal application API routes in the repository:

| Method | Route | Purpose |
|---|---|---|
| POST | `/api/analyze` | Generate and stream chart analysis. |
| POST | `/api/analyze/verify` | Verify/validate an analysis result. |
| GET | `/api/history` | Retrieve signal history. |
| POST | `/api/history` | Persist or synchronize signal history records. |
| GET | `/api/history/[id]` | Retrieve a specific history record. |
| POST / other supported methods | `/api/trace-journal` | Journal list/create/update/delete operations, depending on request method/action. |
| GET | `/api/news` | Retrieve normalized macro calendar events. |
| POST | `/api/news/brief` | Generate an AI-assisted event brief. |
| GET, POST | `/api/news/predictions` | List and create versioned news predictions. |
| GET | `/api/market-quote` | Retrieve a market quote for a supported symbol. |
| GET | `/api/market-sessions` | Retrieve the current market-session snapshot. |

The API route handlers are the authoritative source for request bodies, response shapes, validation rules, and supported methods. Consult the route implementation before integrating another client.

## Repository map

```text
app/
  api/
    analyze/                 Chart analysis and verification endpoints
    history/                 Signal history endpoints
    market-quote/            Market quote endpoint
    market-sessions/         Session snapshot endpoint
    news/                    Calendar, brief, and prediction endpoints
    trace-journal/            Trade journal endpoint
  history/                   Signal History page
  news/                      Upcoming Macro News page
  offline/                   Offline fallback page
  trace-journal/              Journal list and detail pages
  sw.ts                      Serwist service worker source
  layout.tsx                 Global app layout, metadata, PWA provider, footer

components/
  analyze-workspace.tsx      Main chart-analysis experience
  history-workspace.tsx      Signal archive experience
  high-impact-news-workspace.tsx
  trace-journal-workspace.tsx
  trace-journal-trade-detail.tsx
  navigation-sidebar.tsx
  signal-result.tsx
  pwa-provider.tsx
  confirm-dialog.tsx

lib/
  openai.ts                  OpenAI Responses API and provider fallback
  gemini.ts                  Gemini provider integration
  signal-sanitizer.ts        Signal and order validation
  trading-data.ts            Trading types, pairs, timeframes, and signal schemas
  trading-sessions.ts        Session schedule and session snapshot helpers
  macro-news.ts              Macro event domain logic
  forex-factory-adapter.ts   Calendar source adapter
  news-prediction*.ts        Prediction/evaluation logic and storage
  supabase-history-store.ts  Server-side signal history store
  history-storage.ts         Browser history synchronization
  trace-journal-storage.ts   Journal cache and tombstones
  workspace-storage.ts       IndexedDB workspace persistence

supabase/
  schema.sql
  migrations/
  news-predictions.sql
  news-prediction-evaluations.sql
  historical-news-releases.sql
```

## Operational notes and limitations

- TraceFX Lens is a personal workflow tool, not a multi-user SaaS product.
- AI output is probabilistic. A confidence percentage is a model assessment, not a measured probability of profit.
- The application does not place trades with a broker. Users remain responsible for order placement and risk.
- External quote, calendar, session, and AI services can fail, rate-limit, or return delayed data.
- Supabase configuration is needed for durable server-side history, journal, and news records. Browser caches alone should not be treated as the permanent source of truth.
- Offline mode is best-effort. AI analysis, live quotes, calendar refreshes, and server writes require network access.
- The Render Free plan may spin down when idle; this affects the first request after inactivity but does not by itself explain every browser-side freeze.
- Keep changes focused and avoid unrelated files in a commit. The production branch is `main`.
- When changing storage, preserve existing record compatibility, tombstones, and synchronization behavior so deleted records do not reappear and existing journal/history data is not lost.

## Contributing and maintenance

This repository is maintained for a single user's trading workflow. Before changing a feature:

1. Inspect the relevant page, API route, domain types, and persistence layer together.
2. Keep changes scoped to the requested behavior.
3. Preserve the established signal schema and history/journal compatibility.
4. Run the production build and lint checks where available.
5. Verify the Render deployment and production behavior before declaring a change complete.

---

**Project:** TraceFX Lens  
**Repository:** https://github.com/ForexAuto/Tracefxlens  
**Production:** https://tracefxlens.onrender.com
