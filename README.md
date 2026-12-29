# TraceFX Lens

> **A private trading workspace. Built for one operator, one workflow, and a lot of careful iteration.**

TraceFX Lens is my personal chart-analysis, market-monitoring, macro-news, and trade-recording workspace. It is not a public trading platform, a multi-user SaaS product, a broker, or an automated trading service.

I use it to study charts, compare model-generated trade ideas, follow important economic releases, preserve the reasoning behind signals, and keep a proper record of trades I choose to track. The goal is not to produce more signals for the sake of it. The goal is to make better-informed decisions and keep a clear record of what happened.

This README is written as an operating guide for the actual application—not as public product marketing. It describes the current implementation and calls out important limitations where a feature should not be mistaken for something more complete than it is.

---

## What TraceFX contains

| Workspace | What I use it for |
|---|---|
| **Smart Chart Analysis** | Analyze a chart image in Single Chart or Top-Down CRT mode and receive a structured BUY, SELL, or HOLD assessment. |
| **TraceFX Live Chart** | Watch a live Kline chart, inspect recent market structure, and manually request a signal from the latest candle data. |
| **High Impact News** | Follow macroeconomic releases, inspect event details, view Actual/Forecast/Previous values, and request event-specific predictions. |
| **News Data** | Review saved calendar events and prediction/evaluation records. |
| **Trace Journal** | Keep the trade log for signals I deliberately choose to track. |
| **Signal History** | Preserve generated analysis results separately from actual journal trades. |
| **Voice Assistant** | Manage the narration engine used for generated analysis briefings. |
| **Model Configuration** | Choose the model used by the analysis workspaces. TRACE JARVAS has its own reserved model. |
| **TRACE JARVAS** | Ask the private Telegram companion about saved records, news, market context, risk, and performance. |

The interface and route labels may evolve as the app is refined. The distinction between the underlying workspaces and their stored data is more important than any particular menu wording.

## How I use it

My normal workflow is deliberately manual:

1. **Analyze.** I choose an instrument, timeframe, and analysis mode, then submit the chart or market context.
2. **Review.** I inspect the proposed direction, execution type, entry, stop-loss, targets, rationale, and invalidation condition.
3. **Keep the record.** I save a generated result to Signal History when I want to preserve it.
4. **Log a trade only when appropriate.** From an eligible BUY or SELL signal, I use Log Trade to create a Trace Journal entry.
5. **Track the outcome.** I update the journal as an order fills or a trade closes, then use the saved records to review execution and performance.
6. **Study the calendar.** Around important releases, I review the event details and can request a prediction for the relevant instrument.

A generated signal is not an order. TraceFX does not connect to a broker to place, modify, or close trades.

---

## 1. Smart Chart Analysis

This is the main chart-analysis workspace.

### Analysis modes

- **Single Chart** — analyzes one selected chart and its timeframe.
- **Top-Down CRT** — combines higher-timeframe context with a lower-timeframe execution view. The two chart inputs belong to one coordinated analysis, but their upload and execution state are kept distinct.

The analysis result is structured around:

- BUY, SELL, or HOLD direction.
- Execution category and order type where applicable.
- Current market price and proposed entry.
- Stop-loss and TP1, TP2, and TP3.
- Preferred main take-profit target and its rationale, when supplied.
- Risk/reward assessment and confidence.
- Market structure, key levels, technical rationale, and supporting context.
- Entry trigger and invalidation condition.

The server-side analysis pipeline can enrich the request with market data, OHLC context, and macro-correlation context. It then parses and normalizes the selected model's response and validates signal and order geometry. The verification stage can inspect chart markup and price placement as a second pass.

Validation helps catch malformed or structurally inconsistent output. It does not prove that a setup will work, that a broker will fill an order, or that a price remains current after analysis.

### Saving a signal

Signal History is a deliberate archive of analysis results. Saving a signal there does not automatically create a Trace Journal trade. Only eligible BUY and SELL signals can be logged as trades.

---

## 2. TraceFX Live Chart

The Live Chart workspace is separate from screenshot-based analysis.

- It displays a Kline/candlestick chart.
- Instrument and timeframe selections are retained in the browser workspace.
- The chart retrieves historical candles from the BiQuote market-data endpoint and receives live updates through its market feed integration.
- The signal action is manual; the chart does not continuously generate trades in the background.
- Signal generation examines the most recent candle window and a deterministic market-structure audit before asking the selected model for one discretionary assessment.
- Generated results can be saved to Signal History.

The market-structure engine identifies features such as swing points, BOS, CHoCH, liquidity sweeps, FVG/IFVG, BPR, Order Blocks, and equal highs/lows. These are evidence for analysis, not automatic entry instructions. A single structure label does not, by itself, justify a trade.

Live market data depends on the upstream feed. A chart can be delayed or unavailable if that feed fails. Always check the timestamp and price before relying on a displayed market level.

---

## 3. High Impact News and News Data

The news workspace is built around the economic calendar and the relationship between scheduled releases and market context.

### Event information

Event records can include:

- Currency and event title.
- Impact classification.
- Scheduled release time and countdown.
- Actual, Forecast, and Previous values.
- Event details and relevant instrument context.

The Actual field is stored with the saved event. The scheduled synchronization job refreshes the calendar every five minutes and preserves an existing non-empty Actual value if a later upstream response omits it.

The sync job runs independently of the browser:

1. Supabase Cron calls the private Render endpoint.
2. The endpoint checks a server-to-server secret.
3. TraceFX fetches the normalized calendar and persists eligible events.
4. The stored event data can then be read by the app.

The provider must publish the actual release value before TraceFX can store it. The five-minute schedule is a polling interval, not a guarantee that the upstream provider publishes every result immediately. An already-open event-details view may also need to refresh its data before the newly saved value appears on screen.

### Event predictions

Predictions are generated when I request them for a supported event and selected instrument. They are not a promise that the market will move in the predicted direction.

A saved prediction can include a directional bias, expected outcome direction, evidence, supporting context, and a trading plan. The selected model code is stored with the result so the displayed attribution reflects the model actually selected.

**Re-Predict behavior:** an unlocked current prediction is replaced in place when it is re-predicted. Once a prediction is locked, it cannot be replaced. Evaluation is stored separately from the forecast so post-release assessment does not rewrite the original prediction.

### Actual-value automation

The scheduled sync is defined in:

`supabase/migrations/20261228000200_schedule_news_actual_sync.sql`

It schedules `tracefx-news-actual-sync` every five minutes and reads the private request secret from Supabase Vault. The secret must also exist in the Render environment. Never paste it into the README, source code, or chat.

---

## 4. Signal History and Trace Journal

These are intentionally different workspaces.

### Signal History

Signal History answers: **What did the analysis produce?**

It stores generated signals, their model attribution, instrument/timeframe, prices, rationale, confidence, and outcome information. It is the source record from which a trade can later be logged.

### Trace Journal

Trace Journal answers: **Which signals did I actually choose to track as trades, and what happened?**

A journal entry is created from an existing BUY or SELL signal. The journal preserves the source signal's original timestamp and its execution details. HOLD results cannot be logged as trades, and the same source signal should not create multiple journal entries.

The journal tracks order/trade states including:

- **PENDING** — a pending order is waiting to be filled.
- **OPEN** — an order has filled or a market trade is open.
- **WON / LOST** — a completed outcome.
- **CLOSED** — closed without a WON/LOST outcome.
- **CANCELLED / EXPIRED** — a pending order that did not become an open trade.

A pending order marked as filled must include its actual fill price. Closing a trade can capture the reflection and execution details, including notes, emotional state, used lot size, number of positions, and realized result where applicable.

The journal uses a historical market-session snapshot for the original signal time. If the external session source cannot provide a valid historical snapshot, the log operation is rejected rather than inventing a session.

### Pagination note

The Journal and History interfaces have page controls, but the current implementation should not be described as fully server-paginated:

- Trace Journal's GET endpoint currently retrieves the journal record set before the UI paginates it.
- Signal History's server-side listing has a bounded result set (currently up to 120 records) before the UI paginates.

This is an important distinction if either dataset grows substantially. UI pagination improves navigation; it does not by itself reduce the amount of data fetched from the server.

---

## 5. Model Configuration

The selected analysis model is shared by the chart-analysis workflows. The current model catalogue is:

| Provider group | Code | Model | Role |
|---|---:|---|---|
| XKIRO | **QM** | Qwen 3.8 Max | Chart and news analysis |
| OPENAI | **GS** | GPT 6.1 Sol | Chart and news analysis |
| OPENAI | **GA** | GPT 6.3 Astra | Chart and news analysis |
| GEMINI | **FB** | Gemini 3.1 Flash Lite | Chart and news analysis |
| CLOUDFLARE | **QW** | Qwen 3.8 27B | Chart and news analysis |
| JARVAS BRAIN | **GM** | Gemma 4 26B A4B | Reserved for TRACE JARVAS |

GM is reserved for JARVAS Brain and is not selectable as the analysis model. JARVAS uses its own Cloudflare model route, independently of the model selected in Model Configuration.

News predictions support the selectable analysis codes QM, GA, GS, FB, and QW. A saved prediction records its model code; older records may have legacy attribution that needs normalization.

The analysis API resolves the explicitly selected model to its provider. It does not silently switch to a different provider when that selected provider fails or is not configured. That is intentional: a result should not appear to have come from the model I selected if another model actually produced it.

Provider availability depends on valid credentials, provider service health, quotas, and the selected model being enabled.

---

## 6. TRACE JARVAS — private Telegram companion

TRACE JARVAS is the private Telegram companion for this workspace. It is designed for the single authorized operator and is read-only with respect to trading records.

It can retrieve and explain saved signals, journal trades, calendar events, predictions, model availability, market snapshots, performance, risk, and data quality. It can also answer natural-language questions using the data and capabilities wired into the assistant.

### Commands

| Command | What it does |
|---|---|
| `/start` | Starts the conversation. |
| `/help` | Lists supported commands. |
| `/status` | Reports assistant status. |
| `/news` | Shows high-impact calendar news. |
| `/predicted-news` | Shows saved event predictions. |
| `/history` | Reviews saved signal history. |
| `/signal [PAIR] [TIMEFRAME]` | Retrieves the latest matching saved signal. |
| `/journal` | Reviews Trace Journal records. |
| `/live-market [PAIR] [TIMEFRAME]` | Retrieves a live-market snapshot and recent structure observations. |
| `/market [PAIR] [TIMEFRAME]` | Interprets the retrieved market context. |
| `/performance` | Summarizes recorded outcomes and journal performance. |
| `/insights` | Breaks down journal performance by instrument/session. |
| `/review` | Reviews recent journal trades. |
| `/risk` | Audits recorded trade-risk and execution information. |
| `/data-quality` | Checks stored records for missing or inconsistent data. |
| `/model-status` | Reports provider/model availability. |
| `/model-list` | Lists models currently configured for analysis. |
| `/db` | Provides read-only access to supported database tables and views. |

Examples:

```text
/signal XAUUSD H1
/live-market XAUUSD H1
/market EURUSD M15
```

### Access and boundaries

- Telegram requests are checked against the configured webhook secret and the one allowed Telegram user ID.
- The webhook is exempted from the normal browser Supabase-session middleware because Telegram cannot provide that cookie; the route performs its own Telegram authentication checks.
- JARVAS uses server-side Supabase credentials and owner-scoped queries.
- It does not place, modify, or close broker orders.
- It does not edit or delete Signal History or Trace Journal records.
- Its summaries describe the records and upstream data available at the time of the request. Missing information should be reported as missing, not guessed.

JARVAS's guiding principle is simple:

> **Our objective is not simply about knowing more. It's about understanding better and thinking ahead.**

---

## 7. Voice Assistant

TraceFX can generate an audio narration of a completed analysis using Gemini text-to-speech. The voice configuration is stored in the Supabase `voice_engine_settings` table and checked by the server before audio generation.

The current implementation uses the Gemini TTS route only. It does not silently fall back to browser speech or another provider when Gemini TTS is disabled, unavailable, or out of quota. Generated audio is handled by the voice workspace; narration availability depends on the configured Gemini key and the TTS account's quota.

---

## Architecture

TraceFX is a Next.js App Router application with server-side API routes, domain logic in `lib/`, and Supabase-backed persistence.

```text
Private browser session
        |
        v
Next.js pages and React workspaces
        |
        v
Next.js API routes
   |       |          |
   |       |          +----> Market/calendar/session providers
   |       |
   |       +---------------> Selected analysis provider
   |                         XKIRO / OpenAI / Gemini / Cloudflare
   |
   +-----------------------> Supabase PostgreSQL
                              |
                              +-- Signal History
                              +-- Trace Journal
                              +-- News events
                              +-- News predictions/evaluations
                              +-- Voice settings
```

### Main code areas

| Path | Responsibility |
|---|---|
| `app/` | App Router pages, metadata, API routes, and service-worker source. |
| `app/api/analyze/` | Screenshot-based chart analysis and verification. |
| `app/api/live-chart/` | Live-chart OHLC retrieval and manual signal generation. |
| `app/api/news/` | Calendar, event brief, prediction, and scheduled-sync endpoints. |
| `app/api/history/` | Signal History retrieval and synchronization. |
| `app/api/trace-journal/` | Journal retrieval, creation from signals, state changes, and deletion. |
| `app/api/telegram/jarvas/` | Private Telegram webhook. |
| `components/` | Main workspaces and reusable interface components. |
| `lib/model-catalog.ts` | The selectable analysis models and reserved JARVAS model. |
| `lib/signal-sanitizer.ts` | Signal, order-type, and price-relationship normalization. |
| `lib/live-ohlc.ts` | OHLC retrieval and verification context used by analysis. |
| `lib/live-market-structure.ts` | Deterministic live-chart structure analysis. |
| `lib/jarvas-workspace.ts` | JARVAS data retrieval, reporting, and conversation support. |
| `lib/supabase-history-store.ts` | Server-side Signal History persistence. |
| `lib/news-event-store.ts` | Saved calendar event persistence. |
| `lib/news-prediction*.ts` | Prediction schemas, persistence, and evaluation. |
| `lib/trace-journal-storage.ts` | Browser-side journal cache and synchronization support. |
| `lib/workspace-storage.ts` | IndexedDB-backed workspace state, including Live Chart state. |
| `supabase/` | Database schema and migrations. |

---

## Data, authentication, and persistence

### Private access

The normal application routes are protected by Supabase authentication. Middleware validates the signed-in user's JWT claims and checks the subject against `TRACEFX_OWNER_ID`. An authenticated account that does not match the configured owner is denied access.

The Telegram webhook and private scheduled news-sync endpoint are narrow exceptions to the browser-session check. Each has its own server-to-server authentication validation.

### Where data lives

| Store | Use |
|---|---|
| **Supabase PostgreSQL** | Durable signal history, journal records, saved news events, predictions/evaluations, and voice-engine settings. |
| **IndexedDB** | Browser-side workspace and structured state persistence. |
| **Local Storage** | Lightweight preferences, selected model, and some client-side cache/metadata. |
| **Service worker** | App-shell/offline navigation support. Authenticated API responses are network-only and are not cached by the service worker. |

Supabase is the durable source for the server-backed records. Browser persistence helps the interface restore state and remain responsive; it should not be treated as a replacement for the database.

When changing storage or synchronization, preserve record compatibility, owner scoping, and deletion/tombstone behavior. A careless cache clear or storage reset can destroy useful local state or cause deleted records to be reintroduced by a later sync.

### Offline behavior

The PWA can provide the cached application shell and an offline document fallback. Model requests, live quotes, calendar refreshes, scheduled synchronization, and database writes require network access. Offline availability does not mean the market data or analysis is live.

---

## Technology

- **Framework:** Next.js 15 App Router
- **Language:** TypeScript
- **UI:** React 19, Tailwind CSS 4, Motion, Lucide React
- **Model providers:** xKiro, OpenAI, Google Gemini, Cloudflare Workers AI
- **Database/authentication:** Supabase PostgreSQL and Supabase Auth
- **Live chart:** KlineCharts and BiQuote market data
- **PWA:** Serwist
- **Hosting:** Render

---

## Environment configuration

Use `.env.local` for local development and the Render service's private Environment settings for deployment. The names below describe configuration keys, not values. Never commit actual credentials, owner identifiers, or webhook secrets.

### Application authentication and database

| Variable | Purpose |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase project URL used by the browser auth client. |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Supabase publishable/anon key used by the browser auth flow and middleware. |
| `SUPABASE_URL` | Server-side Supabase project URL. |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-only service-role key for protected database operations. Keep private. |
| `SUPABASE_ANON_KEY` | Optional server-side fallback where a store supports it. |
| `TRACEFX_OWNER_ID` | The one Supabase Auth user UUID authorized to use the app. |

### Model providers

| Variable | Purpose |
|---|---|
| `XKIRO_API_KEY` | xKiro access for Qwen 3.8 Max (QM). |
| `OPENAI_API_KEY` | OpenAI access for GPT 6.1 Sol (GS) and GPT 6.3 Astra (GA). |
| `GEMINI_API_KEY` | Gemini analysis and Gemini TTS. |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare account for Workers AI. |
| `CLOUDFLARE_API_TOKEN` | Cloudflare Workers AI API token. |
| `ENABLE_PAID_OPENAI_FALLBACK` | Optional explicit switch for any code path that permits paid OpenAI fallback. Defaults to disabled. |

The analysis API uses the selected model route. A provider key being present does not mean its model is selected, and a configured key does not guarantee provider availability or remaining quota.

### Telegram and scheduled news synchronization

| Variable | Purpose |
|---|---|
| `TRACE_JARVAS_BOT_TOKEN` | Telegram bot token. |
| `TRACE_JARVAS_WEBHOOK_SECRET` | Telegram webhook secret token. |
| `TRACE_JARVAS_ALLOWED_USER_ID` | The one Telegram user ID allowed to interact with JARVAS. |
| `TRACEFX_NEWS_SYNC_SECRET` | Private secret shared by Render and the Supabase Vault cron request. |

The scheduled news job also requires the Vault secret named `tracefx_news_sync_secret` in Supabase. Do not expose or copy the secret into this document.

### Example local setup

```dotenv
NEXT_PUBLIC_SUPABASE_URL=https://your-project.supabase.co
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=your_publishable_key

SUPABASE_URL=https://your-project.supabase.co
SUPABASE_SERVICE_ROLE_KEY=your_service_role_key
TRACEFX_OWNER_ID=your_supabase_auth_user_uuid

XKIRO_API_KEY=your_xkiro_key
GEMINI_API_KEY=your_gemini_key
CLOUDFLARE_ACCOUNT_ID=your_cloudflare_account_id
CLOUDFLARE_API_TOKEN=your_cloudflare_api_token
# Add OPENAI_API_KEY only if you intend to use the OpenAI routes.

TRACE_JARVAS_BOT_TOKEN=your_telegram_bot_token
TRACE_JARVAS_WEBHOOK_SECRET=your_telegram_webhook_secret
TRACE_JARVAS_ALLOWED_USER_ID=your_telegram_user_id

TRACEFX_NEWS_SYNC_SECRET=your_private_sync_secret
```

Some optional integrations may work without every provider configured. The selected feature will report an unavailable provider rather than safely assuming that every credential exists.

---

## Local development

### Requirements

- Node.js 20 or newer.
- npm.
- A local environment file with the credentials for the features you want to test.

### Start the app

```bash
git clone https://github.com/ForexAuto/Tracefxlens.git
cd Tracefxlens
npm install
cp .env.example .env.local
# Edit .env.local with your own private values.
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

### Available scripts

| Command | Purpose |
|---|---|
| `npm run dev` | Start the development server. |
| `npm run build` | Run the production Next.js build. |
| `npm run start` | Start the production server. |
| `npm run lint` | Run ESLint. |
| `npm run clean` | Remove the local `.next` build directory. |

The production build enforces TypeScript errors. ESLint is currently configured to be skipped during `next build`, so run `npm run lint` separately when validating a change.

---

## Supabase database setup

The repository contains the core schema and feature-specific SQL files. Review the SQL and apply the scripts that match the features being enabled.

| SQL file | Purpose |
|---|---|
| `supabase/schema.sql` | Core signal history and Trace Journal schema/policies. |
| `supabase/migrations/20261126000100_add_model_route_to_signal_history.sql` | Model-route attribution on signal history. |
| `supabase/migrations/20261201000100_create_trace_journal.sql` | Trace Journal table and supporting policy/index. |
| `supabase/news-predictions.sql` | Saved news predictions. |
| `supabase/news-prediction-evaluations.sql` | Post-release prediction evaluations. |
| `supabase/historical-news-releases.sql` | Historical macro release data. |
| `supabase/pending-orders-history.sql` | Pending-order history support. |
| `supabase/preferred-take-profit-history.sql` | Preferred target history support. |
| `supabase/migrations/20261228000200_schedule_news_actual_sync.sql` | Five-minute scheduled calendar Actual-value synchronization. |

For a fresh project, review the complete schema and the feature SQL before applying them. For an existing project, apply outstanding migrations in order; do not blindly rerun a migration that has already been applied. Some scheduled-job setup also depends on Supabase extensions and a secret provisioned in Vault.

---

## Render deployment

The production app is hosted on Render and deployed from the GitHub `main` branch.

- **Repository:** [ForexAuto/Tracefxlens](https://github.com/ForexAuto/Tracefxlens)
- **Branch:** `main`
- **Build command:** `npm install && npm run build`
- **Start command:** `npm run start`
- **Application:** [https://tracefxlens.onrender.com](https://tracefxlens.onrender.com)

Keep deployment configuration and environment variables in Render. Do not reintroduce the retired Vercel deployment URL into application metadata or documentation.

A Render Free web service may spin down after inactivity, which can make the first request slower while the service wakes. That is different from a client-side navigation freeze, a browser storage issue, or an application error. Diagnose those separately before changing hosting plans.

---

## Main API routes

These are the central routes; the route handlers remain the source of truth for exact request and response schemas.

| Route | Purpose |
|---|---|
| `POST /api/analyze` | Run chart analysis and stream the result. |
| `POST /api/analyze/verify` | Run the visual verification/correction stage. |
| `GET /api/history` | Retrieve saved Signal History. |
| `POST /api/history` | Synchronize Signal History records. |
| `GET/POST/PATCH/DELETE /api/trace-journal` | Read, create from a source signal, update trade state, and delete journal records. |
| `GET /api/news` | Retrieve normalized macro-calendar events. |
| `POST /api/news/brief` | Generate an event brief. |
| `GET/POST /api/news/predictions` | Retrieve predictions/evaluations and create or update a prediction. |
| `GET /api/news/sync` | Private scheduled calendar synchronization; requires the sync-secret header. |
| `GET /api/market-quote` | Retrieve a live bid/ask quote from the configured market feed. |
| `GET /api/market-sessions` | Retrieve current market-session data. |
| `GET /api/live-chart/ohlc` | Retrieve historical candles for the Live Chart. |
| `POST /api/live-chart/signal` | Generate a manual signal from Live Chart candles. |
| `POST /api/voice/speak` | Generate a voice narration. |
| `POST /api/telegram/jarvas` | Private Telegram webhook. |

---

## Important operating boundaries

A few things are worth keeping visible, especially when returning to this code after time away:

- **No automatic execution.** TraceFX does not send orders to a broker.
- **A confidence score is not a win probability.** It is a model-produced assessment, not a statistically calibrated guarantee.
- **A model can be wrong.** Check the chart, current price, spread, session, event risk, and account risk independently.
- **External data can be delayed or unavailable.** BiQuote, calendar sources, FXMacroData, and model providers are outside this application's control.
- **The news sync cannot invent an Actual value.** It can only persist a value once the upstream calendar publishes it.
- **Re-Predict is not a new prediction version for an unlocked current record.** It replaces that current record; a locked record is not replaceable.
- **UI pagination is not server pagination.** Journal and History currently paginate after retrieval, and Signal History has a bounded server listing.
- **Offline mode is limited.** It helps restore the app shell and local workspace state; it does not make live services available offline.
- **Keep secrets out of Git.** Use Render and Supabase Vault for deployment credentials.
- **Preserve data semantics.** Signal History, Trace Journal, news predictions, and their evaluation records are not interchangeable.

## Notes to my future self

TraceFX has grown through many small, deliberate changes. Before changing a feature, inspect its page, API route, domain logic, database schema, and browser persistence together. A button can look correct while the underlying data flow is wrong; a successful API response can still be attributed to the wrong model; and a local cache can make old data appear to be current.

Keep changes focused. Avoid unrelated edits. Preserve existing records and compatibility. Commit directly to `main`, and only call a deployment live after Render confirms it is live and the behavior has been checked.

The point of this workspace is to help me think more clearly, keep better records, and improve the quality of my decisions—not to automate judgment away.

---

**TraceFX Lens — my private trading workspace.**
