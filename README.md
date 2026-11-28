# PromptProof — AI-Assisted Coding Assessment Platform

> **Score the collaboration, not just the code.**

PromptProof evaluates how well candidates direct an integrated AI coding assistant, iterate using test feedback, diagnose injected bugs before fixing them, and manage context tokens efficiently.

## Demo Logins

Open the app (locally: **http://localhost:3001**) and click **Sign In**.

| Role | Email | Password | What you can try |
|---|---|---|---|
| Platform admin | `admin@promptproof.local` | value of `ADMIN_PASSWORD` in your `.env` | Everything, across every organization: challenge library, database status, all drives and cohorts |
| Org admin | `orgadmin@promptproof.local` | `Demo@12345` | Admin Console, AI-Assist challenge drafting, Placement Drives, Evaluator Dashboard, Race Replay |
| Evaluator | `evaluator@promptproof.local` | `Demo@12345` | Evaluator Dashboard, Race Replay, scorecards, score overrides, Placement Drives, Calibration Lab |
| Candidate | `candidate@promptproof.local` | `Demo@12345` | Practice challenges, Token Grand Prix, assigned drive invite |

The org admin and evaluator belong to the same demo organization, **Demo Hiring Co**, so they see the same drives and candidates.

**Access codes from the "Demo Campus Drive".** Click **Access Code** on the home page and enter one, no account needed:

| Candidate | Code | Challenge |
|---|---|---|
| Casey Candidate | `PP-HEMX-8NUP` | Rate Limiter |
| Jordan Lee | `PP-TTP9-ZWWQ` | Valid Parentheses |
| Sam Patel | `PP-M7HW-MZK3` | Merge Intervals |
| Riya Sharma | `PP-C533-U5VT` | LRU Cache |
| Alex Kim | `PP-BSRB-W2Y3` | Rate Limiter |

**Recreate the demo accounts on another machine.** Start the server once so the database exists, then run:
```bash
npm run seed:demo-accounts
```
This creates or resets the three `Demo@12345` accounts and the Demo Hiring Co organization. The platform admin is created from `ADMIN_EMAIL` / `ADMIN_PASSWORD` in `.env` on first boot. Access codes are generated per installation: create a drive and upload a roster to get your own.

> ⚠️ These are demo credentials for local use. Before deploying publicly, change `ADMIN_PASSWORD`, don't run `seed:demo-accounts` in production (it refuses unless forced), and remove this table if the repository is public.

## Race Replay & Token Grand Prix

- **Race Replay** (Evaluator Dashboard → *Race Replay* tab). Every scored and in-progress session is a car on its own lane. Cars move on real events:
  - Prompt quality sets speed. Weak or duplicate prompts show "Slowed".
  - The test pass rate carries the car to the *Tests pass* line.
  - The debug phase is the final stretch, and submitting crosses the finish.

  The grey bar under each lane is fuel burned: tokens used against the budget. The ghost car replays the best finished run. Drag the timeline or press **Replay**. Live lanes update in real time, and clicking a driver opens the scorecard.
- **Token Grand Prix** (candidate home → *Token Grand Prix*, or the **Grand Prix** button inside any assessment). You are the driver and the token budget is your fuel. The race HUD has:
  - a circuit with your car and a *par* car (benchmark pace for the fuel you have burned)
  - fuel, pace, and remaining range
  - sector progress (Build → Tests → Debug)
  - team-radio messages
  - pit-wall actions (run tests, enter the debug sector)
  - trophies: Pole Position, Clean Lap, Fuel Saver, Economy Run, Pit Master, No Slowdowns

  Everything is computed from your real session; nothing is simulated. The race logic lives in `src/lib/race.ts`.

## AI Assistant Guardrails

Implemented in `server/guardrails.ts` and applied to every assistant call.

| Layer | What it does |
|---|---|
| Input: block | Refuses attempts to reveal hidden tests, the reference solution, or the system prompt. Also refuses jailbreaks ("ignore previous instructions", "developer mode"), grading manipulation, harmful-software requests, and sandbox-escape code (`child_process`, `process.env`, `os.system`, …). Blocked prompts return HTTP 422 with a clear message and cost no tokens. |
| Input: redact | Strips API keys, tokens, private keys, and `password=`-style credentials before the prompt reaches the model or the database. |
| Policy | A hardened system instruction: stay on the challenge, treat candidate text as untrusted, never reveal tests or solutions, write pure functions only. |
| Output | Redacts hidden-test data or system-prompt text that appears in a reply. Never auto-applies generated code that uses file, network, process, or `eval` APIs. Truncates oversized replies. |
| Cost | Caps each reply at `AI_MAX_OUTPUT_TOKENS` (default 2048). Pauses the assistant once a session spends `AI_SPEND_CAP_MULTIPLIER` × its token budget (default 3). |
| Evidence | Every intervention is logged as a private `guardrail` integrity event for evaluators. Blocked exfiltration or jailbreak attempts raise the session's integrity risk level. |

## Architecture Overview

```mermaid
flowchart LR
  subgraph Client["Frontend (React + TypeScript + Tailwind + Monaco + Recharts)"]
    WS["Candidate Workspace\n(Phase Stepper, Monaco, Token Coach)"]
    EC["Evaluator Cockpit\n(Quadrant, Radar, Replay, XLSX)"]
    AC["Admin Console\n(AI-Assist, L1-L5 Toggles)"]
    CAL["Calibration Lab\n(10 Gold Prompts)"]
  end

  subgraph Server["Full-Stack Node/Express + Socket.IO Server (:3000)"]
    API["REST API + JWT RBAC"]
    SIO["Socket.IO Live Telemetry\n(Timer, Token Meter, Runs)"]
    OPT["L1-L5 Token Optimizer\n+ Shadow Baseline Counter"]
    SCORE["Pure Versioned Rubric Engine\n(v1.2.0)"]
    MUT["Seeded Mutation Injector\n(5 Operators, Verified Failing)"]
  end

  subgraph Infra["Execution, AI & Persistence"]
    AI["Groq API (OpenAI-compatible)\ngpt-oss-120b / gpt-oss-20b"]
    SBX["Isolated Sandbox Runner\n(Node VM & Python3 -I)"]
    DB["SQLite Relational Store\n(WAL Mode)"]
    XLSX["ExcelJS 5-Sheet Exporter"]
    MAIL["Resend Email + Twilio SMS\n(signed delivery webhooks)"]
  end

  Client <--> API
  Client <--> SIO
  API --> OPT --> AI
  API --> SBX
  API --> MUT --> SBX
  API --> SCORE --> DB
  API --> XLSX
  API --> MAIL
  MAIL -- webhooks --> API
```

## Scoring Model (Exact 100-Point Rubric `v1.2.0`)
1. **Prompt Quality (40 pts)**: 5 dimensions × 8 pts (`Goal Clarity`, `I/O & Constraints`, `Edge Cases & Examples`, `Context Relevance & Conciseness`, `Verification & Acceptance Criteria`). Each combines deterministic heuristics (0–4) + 3× median LLM judge (0–4) with `judge_disagreement` flagged when spread > 1 and verbatim evidence quotes linked to prompt turns.
2. **Prompt Improvement (10 pts)**: 5 pts quality delta + 5 pts test-pass progression, minus duplicate re-prompt penalty (`cosine similarity > 0.90`).
3. **Test Cases (30 pts)**: 10 pts public tests + 14 pts hidden tests (redacted inputs/outputs) + 6 pts **Robustness Replay** (`pass@3` re-running the final prompt 3× at fixed seeds).
4. **Debug Test Cases (20 pts)**: 8 pts mandatory pre-fix **Root-Cause Diagnosis** + 8 pts post-fix test pass rate + 4 pts **Fix Minimality** (diff lines vs. injected mutation size).
- **Efficiency Index (Separate)**: `final_score / (total_billable_tokens / 1000)` plus cohort percentile—never mixed into the 100-point rubric.

## Token Optimization Engine (L1–L5)
- **L1 Cached System Context**: Separates static system instructions + challenge spec for prompt prefix caching.
- **L2 Rolling Summary**: Compresses older turns into ≤150 tokens via the fast Groq model past the configured turn threshold.
- **L3 Diff-Only Code Context**: Sends unified diffs instead of full source files.
- **L4 Trimmed Test Output**: Includes failing tests only, truncated to the first 5 lines per trace.
- **L5 Duplicate-Paste Detection**: Flags repeated spec/history text and offers one-click stripping.
- **Shadow Baseline Counter**: Estimates naive full-history token counts on every request and compares them against the optimized billable usage Groq reports.

## Runtime Defaults & Security
- **AI Gateway**: Calls Groq's OpenAI-compatible Chat Completions API server-side, with JSON mode for judges and automatic retry on rate limits. Models default to `openai/gpt-oss-120b` (primary) and `openai/gpt-oss-20b` (fast), with low reasoning effort. Override them with `GROQ_PRIMARY_MODEL` / `GROQ_FAST_MODEL`. Groq has no token-count endpoint, so the naive-baseline counter uses the local estimator. Billed tokens come from Groq's reported usage.
- **Sandboxed Execution**: Executes candidate JavaScript inside an isolated Node `vm` subprocess (`env: {}`, 2.8s hard SIGKILL timeout) and Python inside `python3 -I` with restricted builtins.
- **Hidden-Test Isolation**: Hidden test inputs, expected outputs, and errors are stripped server-side before returning results to clients.
- **Unit Tests**: Run `npm test`.
- **Load Testing**: Run `locust -f locustfile.py --users 50 --spawn-rate 10 --host http://localhost:3000`.

## Production Deployment

### Quick start (Docker)
```bash
cp .env.example .env        # fill in APP_URL, JWT_SECRET, GROQ_API_KEY, ADMIN_*, RESEND_*
docker build -t promptproof .
docker run -d --name promptproof -p 3000:3000 --env-file .env -v promptproof-data:/data promptproof
```
Put it behind an HTTPS reverse proxy (Caddy, Nginx, a cloud load balancer). Set `TRUST_PROXY` to the number of proxy hops. WebSockets must be forwarded on `/socket.io`.

### Without Docker
```bash
npm ci
npm run build                # dist/ (SPA) + dist-server/server.js
NODE_ENV=production node dist-server/server.js
```
Node 20.11+ and `python3` (for Python submissions) are required on the host.

### First boot
1. Set `ADMIN_EMAIL` and `ADMIN_PASSWORD` (12+ chars). The first platform administrator is created on boot. These variables are ignored once a platform admin exists.
2. Sign in, or let hiring teams self-register an organization on the Sign Up page. Set `ALLOW_ORG_SIGNUP=false` to disable that.
3. The global challenge bank (4 validated challenges) and the human-labelled calibration set are seeded automatically. No fake candidates, users, or scores are created in production.

The server refuses to start in production without `APP_URL`, `GROQ_API_KEY`, and a 32+ char `JWT_SECRET`. It logs warnings for a missing email provider or webhook secret.

### Email (Resend) and SMS (Twilio)
| Channel | Provider | Live delivery tracking |
|---|---|---|
| Email | **Resend** (primary), SMTP fallback | Resend webhook → `POST /api/webhooks/resend` (Svix-signed, verified with `RESEND_WEBHOOK_SECRET`) |
| SMS | Twilio | Status callback → `POST /api/webhooks/twilio/sms-status` (verified with `X-Twilio-Signature`) |

- Every message is written to the outbox as `queued` first, then moves through `accepted → sent → delivered`. A message can also end as `bounced`, `complained`, `failed`, or `undelivered`. Out-of-order webhooks never regress a status, and duplicate webhooks are ignored.
- Roster invites send in a background queue, throttled to `EMAIL_MAX_PER_SECOND`. Large uploads return immediately and progress streams to the dashboard.
- With no provider configured, messages are recorded as `not_configured` and the UI warns. They are never shown as sent.

### Realtime model (Socket.IO)
Sockets authenticate with the same JWT as the REST API (`auth: { token }`).

| Room | Who | Events |
|---|---|---|
| `org:<id>` | evaluators/admins of that org | `drive:event` (invite started/completed, delivery status, uploads, schedule), `cohort:changed`, `audit:changed` |
| `platform` | platform admins | everything above for all orgs |
| `session:<id>` | owning candidate and reviewers of that org | `session:timer`, `session:tokens`, `session:execution` |
| `public` | anonymous visitors | `platform:stats-changed` (landing-page aggregates) |

### Access model
- **Platform admin** (from the `ADMIN_*` env vars): sees every organization and manages the global challenge bank. Can wipe the database only when `ALLOW_DB_RESET=true`.
- **Org admin / evaluator**: sees only their own organization's drives, candidates, scores, audit log, and Excel export. Org admins can publish private challenges for their org.
- **Candidate**: can act only inside their own sessions. Evaluators can review a session but never act inside it.
- Auth, access-code redemption, AI, and sandbox endpoints are rate-limited per IP. Access codes use a cryptographically secure RNG.

### Local development
```bash
npm install
SEED_DEMO_DATA=true npm run dev     # demo org, demo logins (admin@promptproof.dev / admin123 …), 5 persona sessions
```
Demo data and the sign-in page's demo shortcuts exist only when `SEED_DEMO_DATA=true` and `NODE_ENV` is not `production`.
