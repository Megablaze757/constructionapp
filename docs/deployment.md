# Deploying BuilderOS

Three moving parts:

| Part | Runs on | Holds |
| --- | --- | --- |
| `web/` | GitHub Pages | Every screen, owner and client. Static files only. |
| `worker/` | Cloudflare Workers + D1 | The API, all pricing, and every secret. |
| Draft assistant | Groq | The model call, reached only from a Worker. |

The split matters for one reason: **GitHub Pages can only serve static files**, so
there is nowhere on the frontend to keep an API key. The Groq key lives as a
Cloudflare secret and never reaches a browser. The same goes for cost and margin —
see [Security notes](#security-notes).

**None of it is required to start.** Deploy `web/` on its own and the app runs in
the browser: the Worker's own source against SQLite in WebAssembly, stored in
IndexedDB on that device. Three steps, in the order most people will want them:

| Step | Get | Cost | Effort |
| --- | --- | --- | --- |
| [0. Pages only](#0-pages-on-its-own-no-worker) | the whole app, one device, template drafts | free | push to `main` |
| [1. + the AI worker](#1-the-ai-worker-one-paste) | real AI estimates, still one device | pennies per quote | one paste, no CLI |
| [2. + the full Worker](#2-cloudflare-worker--d1) | shared data, client and crew links | free tier | wrangler + D1 |

---

## Prerequisites

Nothing at all for step 0. For the rest:

- A Cloudflare account (the free plan is enough to start)
- A [Groq](https://console.groq.com) API key
- This repository pushed to GitHub

---

## 0. Pages on its own (no Worker)

**One-time, before the first push does anything:** Settings → Pages → Build
and deployment → **Source: GitHub Actions** → Save. GitHub's own Pages API
refuses to create a site's first deployment target for a plain `GITHUB_TOKEN`
— it isn't a workflow bug, it's a deliberate restriction (creating one needs
a Personal Access Token or GitHub App with admin rights, which this workflow
deliberately doesn't ask you to hand it). This one click is the only manual
step in the whole pipeline. Everything after it is automatic.

Then push to `main`. The Pages workflow builds nothing (there's nothing to
build — `web/` is plain ES modules) and uploads `web/` directly as the Pages
artifact; GitHub serves it from there. No `gh-pages` branch, no extra token
permissions — `actions/deploy-pages` deploys over OIDC (`id-token: write`),
so this job never needs `contents: write` at all.

With neither `API_BASE` nor `AI_BASE` set, the published site runs everything
locally and says so at the top of every screen.

What works: quoting, jobs, tasks, SOPs, invoicing, the dashboard, reliability, and
the automation engine — all of it, against a real SQLite database in the browser.
Drafting falls back to the job template, with every line marked as needing a check.

What does not: anything that has to leave the device. A client cannot open a quote
link, a crew member cannot open their own page, and a second device sees a
different database. Clearing site data deletes the lot.

That is a real limit, not a trial mode — but it is enough to quote a job today.

---

## 1. The AI worker (one paste)

An API key cannot live in a browser, so AI drafting needs something to sit behind.
[`worker/paste/ai-worker.js`](../worker/paste/ai-worker.js) is a single
self-contained file for exactly this: no build, no CLI, no database.

1. **dash.cloudflare.com → Workers & Pages → Create → Start with Hello World**,
   then Deploy.
2. **Edit code**, select all, paste the whole file over the top, Deploy again.
3. **Settings → Variables and Secrets**:

   | Name | Type | Value |
   | --- | --- | --- |
   | `GROQ_API_KEY` | Secret | from [console.groq.com/keys](https://console.groq.com/keys) |
   | `ALLOWED_ORIGINS` | Variable | `https://<user>.github.io` |
   | `AI_SHARED_TOKEN` | Secret | optional; callers must send it as a bearer token |
   | `GROQ_MODEL` | Variable | optional, see [Choosing a model](#choosing-a-model) |
   | `GROQ_VISION_MODEL` | Variable | optional, used only when photos are attached |
   | `GROQ_TRANSCRIBE_MODEL` | Variable | optional, default `whisper-large-v3-turbo` |

4. Check it: `curl https://<worker>.workers.dev/health` → `{"ok":true,"ai":true,…}`.
5. On the site: **Settings → AI worker URL** → paste → Save. Or set the repository
   variable `AI_BASE` so every deploy has it.

`ALLOWED_ORIGINS` is what stops another site spending your key. `*` is accepted so
a first deploy works before you know the Pages URL, but narrow it after that.

> **Check it actually took.** `curl -sI -H 'Origin: https://<you>.github.io'
> https://<worker>.workers.dev/health | grep -i access-control-allow-origin`
> must echo your origin back. If it prints nothing, `ALLOWED_ORIGINS` is unset
> and every browser call is blocked before it is made — which looks exactly like
> the worker being down. This caught a worker that had been live and unusable
> for weeks.

### Keeping it in version control instead

Pasting is the quickest way to get going, and the worst way to keep going: a
worker configured only in a dashboard has its settings nowhere anyone can
review. Once it is running, switch to deploying it from the repository:

```bash
cd worker
# Set `name` in wrangler.ai.toml to the worker you already have, or you will
# get a second one on a different URL.
npm run deploy:ai
```

[`wrangler.ai.toml`](../worker/wrangler.ai.toml) holds the allowlist and the
model choices, so a wrong one shows up in a diff. Its `[vars]` **replace** the
plain variables set in the dashboard; secrets are untouched, so `GROQ_API_KEY`
survives. Set `DEPLOY_AI_WORKER` to `true` as a repository variable to have CI
do it on every push, alongside the API Worker.

The file is generated from `worker/src/schema.js` and `worker/src/groq.js`, and CI
fails if it drifts from them — so the guardrails in it are the same ones the full
Worker enforces, not a simplified copy. To run it locally: `npm run ai`, which
points at the Groq stub on :8799 by default so it works with no key.

---

## 2. Cloudflare Worker + D1

This is the one that makes it a business system rather than an app on a phone:
shared data, working client links, working crew links.

```bash
cd worker
npm install
npx wrangler login
```

Create the database and paste the returned id into `wrangler.toml` under
`database_id`:

```bash
npx wrangler d1 create builderos-quoting
```

Create the tables and load the starter templates and price book:

```bash
npm run db:remote
```

`0001` is a **destructive reset** — it drops every table before recreating it. That is what you
want on first install, and not what you want later.

Set the two secrets. `OWNER_TOKEN` is one you invent — it is what the Quote
Builder authenticates with, so make it long and random:

```bash
openssl rand -hex 24                        # generate one, then:
npx wrangler secret put OWNER_TOKEN
npx wrangler secret put GROQ_API_KEY
```

Deploy:

```bash
npm run deploy
```

Note the Worker URL it prints (`https://builderos-quoting.<subdomain>.workers.dev`).
Check it:

```bash
curl https://builderos-quoting.<subdomain>.workers.dev/health
# {"service":"builderos-auto-quoting","ok":true,"ai":true,"ai_mode":"groq"}
```

`ai_mode` says which of the three routes to a model is in play:

| `ai_mode` | Means |
| --- | --- |
| `groq` | `GROQ_API_KEY` is set; the Worker calls Groq directly |
| `proxy` | `AI_PROXY_URL` is set; drafts go through another Worker that holds the key |
| `template` | neither; drafting falls back to the job template, every line flagged |

`AI_PROXY_URL` lets the full Worker reuse the same AI worker from step 1 rather
than holding a second copy of the key — point it at `https://<ai-worker>/draft`,
and set `AI_PROXY_TOKEN` if you set `AI_SHARED_TOKEN` on it. Either way the draft
is validated again on the Worker's side, so trusting the proxy with the key is not
the same as trusting it with the contract.

---

## 3. GitHub Pages

If you skipped step 0: **Settings → Pages → Build and deployment → Source:
GitHub Actions** → Save, before the first push. Without this, the `deploy`
job fails with `Get Pages site failed` — that message means exactly what it
says, not that something is broken. It's a one-time click; nothing after it
is manual.

**If `build` fails instead** — the step that runs `actions/configure-pages`
or `actions/upload-pages-artifact` — check the Actions tab log directly; with
no `gh-pages` branch and no `contents: write` in play, the remaining failure
modes are ordinary ones (a bad path, a missing permission on a fork) rather
than the token-scope trap the old branch-push method had.

Then **Settings → Secrets and variables → Actions → Variables**, add:

| Variable | Value |
| --- | --- |
| `API_BASE` | Your Worker URL, no trailing slash. Leave unset for local mode. |
| `AI_BASE` | The AI worker's URL. Only used when `API_BASE` is unset. |
| `BUSINESS_NAME` | The name shown on client quotes, e.g. `Higgins Scaffolding` |

Push to `main`. [`deploy-pages.yml`](../.github/workflows/deploy-pages.yml) writes
`config.js` from those and publishes `web/`. Your site lands at
`https://<user>.github.io/<repo>/`.

Both can be set from the site's own **Settings** dialog instead, which is stored in
that browser only — useful for trying a Worker before committing a repository
variable to it.

---

## 4. Point the Worker back at Pages

The Worker refuses cross-origin calls from anywhere it does not know, so it needs
the Pages origin. Edit `worker/wrangler.toml`:

```toml
[vars]
ALLOWED_ORIGINS = "https://<user>.github.io"
PUBLIC_APP_URL  = "https://<user>.github.io/<repo>"
```

`ALLOWED_ORIGINS` is an **origin** (scheme + host, no path). `PUBLIC_APP_URL`
includes the repo path, because it is used to build the client's quote link.
Redeploy with `npm run deploy`.

---

## 5. First run

1. Open your Pages URL. You will land on the sign-in page.
2. Paste the `OWNER_TOKEN` as your access key. It is stored in that browser's
   `localStorage` only, and is checked against the Worker before it is kept.
3. Fill in a client and site, pick **Domestic Scaffold Erect**, **Start quote**.
4. Describe the job, **Generate Draft with AI**, confirm the flagged lines, **Send**.
5. **Team** → *Who can sign in* → give anyone else their own login rather than
   handing out `OWNER_TOKEN`. See [Logins](#logins) below.

If the top of the screen says *running in this browser*, the site did not reach the
Worker. Check `API_BASE`, then `ALLOWED_ORIGINS` on the Worker — a CORS rejection
and an unreachable host look identical from a browser, so the app names both.

### Moving off local mode

There is no import: work done in local mode stays in that browser. If you have been
using it seriously before deploying the Worker, treat the local database as the
draft and re-enter what matters — or keep using it and deploy the Worker for the
next job. The app never silently switches between the two: once a Worker has
answered, a later failure is reported as a fault rather than quietly falling back to
a different database.

---

## Logins

Everyone who uses the dashboard signs in with their own username and password.
Issue them on **Team** → *Who can sign in*: you set a password to start them
off, they are made to choose their own the first time they sign in, and after
that nobody — including you — can look it up.

### How the password is handled

The password never reaches the Worker. The browser derives a proof from it with
PBKDF2-HMAC-SHA256 at 600,000 iterations (the current OWASP figure) and sends
that; the Worker stores one SHA-256 of the proof. So the database holds neither
the password nor a credential that could be replayed from it.

The slow half runs in the browser for a plain reason: a Worker on Cloudflare's
free plan gets **10ms of CPU per request**, and 600,000 iterations is hundreds
of milliseconds. Doing it server-side would fail outright, and quietly lowering
the work factor to fit would be a security decision made by a billing plan.
Moving it to the browser keeps the full cost an attacker has to pay per guess,
just at the other end of the wire. It is not a substitute for HTTPS: the proof
is replayable in transit exactly as a password would be.

The parameters are stored per password, so they can be raised later without
locking out everybody whose password predates the change.

Other things worth knowing:

- Eight wrong guesses locks that login for fifteen minutes, and says so.
- A username that does not exist gets a salt that is well-formed, stable and
  wrong, and then the same refusal as a wrong password — so the sign-in page is
  not a list of who works here.
- Sessions last 30 days and expire on their own, which a pasted key never did.
- Setting somebody's password signs out all their other devices. Changing your
  own signs out the others but not the screen you are standing at.

### Access keys

The older pasted keys still work, and are still the right thing for software
rather than people — a script, or an integration. Issue one from a login's
**Issue an access key**. `OWNER_TOKEN` remains the built-in owner key and is a
Cloudflare secret rather than a password, so it is changed with
`wrangler secret put OWNER_TOKEN`.

| Role | Can | Cannot |
| --- | --- | --- |
| `owner` | everything | — |
| `office` | quotes, jobs, invoices, site logs, people | change rates or templates; issue logins |
| `viewer` | read everything | change anything |

The table that decides this lives in one place, `worker/src/auth.js`, and the
Worker derives what each request needs from its method and resource — so a route
added later is covered by default rather than by remembering to guard it.

Three things worth knowing before you hand one out:

- **`OWNER_TOKEN` is not in the list.** You are signed in with the Worker's own
  secret, not an account, so nothing you turn off on this screen can lock you out.
- **Turning a login off takes effect on the next request** — no redeploy, no
  restart. The person is told their login was turned off rather than given a blank
  refusal, so they ring you instead of assuming they mistyped.
- **Re-issuing a key kills the old one immediately** and keeps the same person, so
  their name stays on the work they have already done.

People on site do not need a login at all. Send them their **crew link** from the
same screen: it is scoped to one person, needs no password, and shows only their
own jobs and tasks.

### If you deployed before logins existed

If you deploy from CI, this is already handled — see
[Deploying the Worker from CI instead](#deploying-the-worker-from-ci-instead),
which creates the database if it is missing and applies the right migrations
either way. By hand:

`npm run db:remote` is a **reset**, not a migration: `0001_init.sql` drops every
table and rebuilds. Do not run it against a database with your work in it. Apply
the one file instead:

```bash
cd worker
npx wrangler d1 execute builderos-quoting --remote --file=migrations/0007_users.sql
```

A migration that may be applied to a live database says so on its first line:

```sql
-- live-safe: may be applied to a database with real data in it
```

`worker/test/migrations.test.js` holds that claim to its meaning — no `DROP`, no
`DELETE`, no `ALTER TABLE`, no unguarded `INSERT`, and `IF NOT EXISTS` on every
`CREATE` — so a file carrying the marker is safe to run against a live database
and safe to run twice. Existing logins survive it. Today `0007_users.sql` is the
only one.

Until you do, the Worker says so rather than failing opaquely: the Team screen
reports that logins are not set up, any key other than `OWNER_TOKEN` is refused
with the same message, and `OWNER_TOKEN` keeps working so you can get in and fix
it.

---

## Deploying the Worker from CI instead

Set these under **Settings → Secrets and variables → Actions**, and every push
to `main` deploys itself.

| | Name | What it is |
| --- | --- | --- |
| Secret | `CLOUDFLARE_API_TOKEN` | A token with **D1:Edit** and **Workers Scripts:Edit**. Create it at Cloudflare → My Profile → API Tokens. |
| Secret | `CLOUDFLARE_ACCOUNT_ID` | On the right of your Cloudflare dashboard home. |
| Secret | `OWNER_TOKEN` | One you invent — the key you sign in with. Make it long and random. |
| Secret | `GROQ_API_KEY` | Optional. Without it, drafting falls back to the job template with every line flagged, which is free and still correct. |
| Variable | `DEPLOY_WORKER` | `true`. Without it the deploy job skips itself, and the run is still green — check the job, not the run. |
| Variable | `API_BASE` | Your Worker's URL. You will not know it until the first deploy prints it, so set it after. |

The workflow refuses to start if `OWNER_TOKEN` is missing, before it creates
anything: a Worker deployed without it accepts no login at all, because the
built-in owner is the only account a fresh database has.

It then creates the D1 database if there is not one, points `wrangler.toml` at
it for that run — the id is account-specific and never committed — applies
migrations, deploys, and sets the secrets. Migrations are chosen by what it
finds: the full set to an empty database, and only the `-- live-safe:` ones to a
database that already holds work, so a deploy can never reset a live business.

The last step is yours. The published site keeps running on-device until
`API_BASE` is set, because a workflow cannot write a repository variable. The
deploy writes the URL and that instruction into its own summary, so it is in
front of you when you need it. Set it, re-run **Deploy web to GitHub Pages**,
and the site is live against the Worker.


[`deploy-worker.yml`](../.github/workflows/deploy-worker.yml) runs the test suite
and then deploys on any push touching `worker/`. It needs two repository
**secrets** — `CLOUDFLARE_API_TOKEN` (with the *Edit Cloudflare Workers* template,
plus D1 edit) and `CLOUDFLARE_ACCOUNT_ID` — and the repository **variable**
`DEPLOY_WORKER` set to `true`.

The variable is the switch: until you set it, the deploy step skips rather than
failing, because the app runs on Pages alone and a red cross on every push would
hide a real failure. You can also run it once by hand from the Actions tab.

Deployment is gated on `npm test`, so a change that breaks a pricing or contract
guardrail cannot reach production.

---

## Local development

```bash
cd worker && npm install
cp .dev.vars.example .dev.vars      # git-ignored; the stub needs no real key
npm run db:local                    # applies every migration

npm run dev                         # the API              http://127.0.0.1:8787
npm run stub                        # stands in for Groq   http://127.0.0.1:8799
npm run ai                          # the paste-in worker  http://127.0.0.1:8790
npm run web                         # the site             http://127.0.0.1:8788
```

Open <http://127.0.0.1:8788>. Sign in at `login.html` with `dev-owner-token` —
the Worker's built-in owner key. Add `?api=&local=1` to any page to see it with
no Worker at all; local mode needs no sign-in, because the database is the
browser.

`npm run ai` runs [`worker/paste/ai-worker.js`](../worker/paste/ai-worker.js) — the
exact file you paste into the dashboard — on Node, so a mistake in it surfaces here
rather than after someone has pasted it.

The stub returns the worked example from
[`ui-and-ai-spec.md` §2.5](auto-quoting/ui-and-ai-spec.md#25-example-voice-note--draft),
and asserts that the Worker actually sent structured-output constraints. Run it
with `STUB_MODE=bad` to watch a contract-violating draft get rejected.

To use the real Groq locally, override both: `GROQ_BASE_URL=https://api.groq.com/openai/v1
GROQ_API_KEY=gsk_... npm run ai`.

### Tests

```bash
npm test                            # unit: pricing, margin gate, AI contract, the paste file
npm run e2e                         # four browser journeys against the running stack
```

The journeys drive a real browser through the real stack. The fourth runs the whole
app with the API pointed at nothing, which is the only way to catch local mode
breaking — it looks identical to the working app until you try to use it.

### Generated files

`worker/paste/`, `web/assets/schema.sql` and `web/assets/js/worker/` are built from
`worker/src` by `npm run build:generated`. Edit the source, regenerate, commit both;
[`ci.yml`](../.github/workflows/ci.yml) fails on a diff. The browser fallback runs
the Worker's real code rather than a re-implementation of it, and that only stays
true if the copy is mechanical.

---

## Voice notes

Holding the record button on the quote builder transcribes speech into the
description box. Two rungs, tried in order:

1. **Groq Whisper**, through the AI worker's `/transcribe`. About £0.0007 a
   minute on `whisper-large-v3-turbo`, billed in 10-second minimums. It is sent
   up to 224 tokens of trade vocabulary first — "soffit", "fascia", "lift", "m²"
   — which is what a general recogniser turns into nonsense.
2. **Whisper in the browser**, with no key and no network. The first use
   downloads a ~41MB quantised `whisper-tiny.en` and caches it; after that it
   works offline forever. Measured on CPU with no GPU: ready in ~5s, and about
   3× faster than real-time, so a 30-second note returns in about ten seconds.

The transcript is never drafted from directly — it lands in the description for
the owner to read and correct, because a misheard quantity would otherwise reach
a client.

The on-device rung pulls the model from the Hugging Face CDN on first use. That
is the one third-party runtime dependency in the published site (sql.js is
vendored precisely to avoid such things, but 41MB of weights cannot sensibly
live in git). If it is unreachable, the app says so and the owner types instead.

Browser support: recording needs `MediaRecorder` and a microphone permission,
which Chrome, Safari 14.1+ and Firefox all have — unlike the Web Speech API this
replaced, which Firefox never implemented.

## Choosing a model

Two models, because the strongest text model on Groq cannot see:

| Variable | Default | Used for |
| --- | --- | --- |
| `GROQ_MODEL` | `llama-3.3-70b-versatile` | every draft from a description |
| `GROQ_VISION_MODEL` | `meta-llama/llama-4-maverick-17b-128e-instruct` | drafts with site photos attached |

Confirm both slugs against [console.groq.com/docs/models](https://console.groq.com/docs/models)
before deploying — slugs change as models are released and retired, and a stale one
surfaces as `Groq returned 400` on the first draft.

Structured-output support varies by model on Groq, so the request tries
`response_format: json_schema` first and falls back to plain JSON mode with the
schema described in the prompt if the model rejects it. The fallback loosens
*generation* only: the response is validated against the same contract either way,
so a model that returns prose or invents a line still produces a failed draft
rather than a bad quote. Set `GROQ_STRUCTURED_OUTPUTS` to `json_schema` or
`json_object` to pin one mode when you know what your model supports.

---

## Connecting a message provider

Automations run with **no provider by default**: messages are recorded in the
outbox as `simulated` and nothing is sent. To send for real, set in
`wrangler.toml`:

```toml
MESSAGING_DRIVER = "webhook"
MESSAGING_WEBHOOK_URL = "https://your-endpoint.example/messages"
```

and optionally `wrangler secret put MESSAGING_WEBHOOK_SECRET` (sent as a bearer
token). Each message POSTs as `{channel, to, to_name, subject, body,
entity_type, entity_id}` — point it at Twilio, WhatsApp Business, Zapier, Make or
your own Worker. See [Phase 3](phase-3/README.md#1-the-rule-that-shapes-everything-nothing-is-claimed-as-sent).

The hourly cron in `wrangler.toml` runs the engine. It deduplicates every
firing, so running it often is safe.

## CIS

If you pay subcontractors for construction work, HMRC requires a deduction from
the labour element of what you pay them, a return every tax month, and a
statement to each subcontractor. The **CIS** screen, reached from **Cash**, is
the record and the arithmetic for all three.

What it does and does not do:

- It **computes** the deduction from what the subcontractor's invoice says, on
  the Worker, so the screen, the return and the statement cannot disagree.
- It **does not file anything.** There is no HMRC submission here. You read the
  figures off it and enter them, or hand them to your accountant.
- It is **not tax advice.** Every response carries that, not as a disclaimer in
  a help page but on the screen itself.

The rules it encodes, verified against HMRC CIS340 and the CISR manual in
November 2026 (`REVIEWED` in `worker/src/cis.js` records when they were last
checked, and `worker/test/cis.test.js` tests them against HMRC's own worked
examples):

| | |
| --- | --- |
| Rates | 0% gross, 20% registered and matched, 30% unregistered or unmatched |
| Deducted from | the labour element only |
| Outside the deduction | materials the subcontractor paid for, VAT, any CITB levy |
| Materials and VAT | excluding VAT if they are VAT-registered; including it if they are not, because then it was really their cost |
| Tax month | the 6th to the 5th, by the date you **paid**, not the date they invoiced |
| Return and statements | within 14 days of the month ending — the 19th |
| Money to HMRC | the 19th, or the 22nd paying electronically |

Two things it deliberately refuses to be quiet about. A subcontractor whose
status you have never set is shown as an assumption rather than a fact, because
the assumption is 20% and the difference is real money. And a month with no
payments is reported as a **nil return** rather than as nothing, because not
filing one is penalised exactly as a missed return is.

Recording a payment needs `write`, so an office login can do it. Setting
someone's deduction rate, or the employer reference the return is filed under,
needs `money` — a wrong answer there is a wrong tax return in the owner's name.

## VAT

Set your VAT position on the **Cash** screen. With it off, VAT is never
mentioned anywhere — no invoice carries it and the reverse charge never comes
up. With it on, every invoice asks what it needs to decide the treatment.

### The domestic reverse charge

Since March 2021 most construction work billed to another building business is
reverse-charged: you show the VAT but do not charge it, and your customer pays
it to HMRC. The decision runs in this order, and the order matters:

1. **Not VAT registered** → no VAT. Nothing else applies.
2. **Zero-rated or outside the scope** → charged normally at 0%. Zero-rated
   work is *excluded* from the reverse charge by s55A, because there is no VAT
   for the customer to account for. This is the one most often got wrong.
3. **Customer not VAT registered** → charge normally. Most domestic work.
4. **Customer told you in writing they are an end user or intermediary** →
   charge normally. It has to be in writing, and they are never obliged to
   give one — without it, you apply the charge.
5. **Otherwise**, standard or reduced-rated construction between two
   VAT-registered businesses in the CIS chain → **reverse charge**.

Note that the reduced 5% rate *is* reverse-chargeable while the zero rate is
not; they are easy to lump together and they behave differently.

### What it will not decide

Whether work is standard, reduced or zero-rated. That turns on what the
building is and what is being done to it, and it is not inferable from a quote.
You say which; the answer is recorded with the invoice along with the reason it
was treated as it was, so it can be re-read in two years by somebody who was
not there.

### What `amount` means on an invoice

What the customer owes **you**. For a normal invoice that is the gross. Under
the reverse charge the customer settles the VAT with HMRC directly, so it is
the net — chasing them for the gross would be chasing money they do not owe.
Keeping `amount` as "what is owed" is what lets the cash screen stay correct
without knowing anything about VAT.

The rules were checked against HMRC's VAT reverse charge technical guide and
the VATREVCON manual on the date in `REVIEWED` in `worker/src/vat.js`;
`worker/test/vat.test.js` walks the whole decision, exclusions included.

### The return summary

**Cash → VAT return figures.** It does not file anything and cannot: under
Making Tax Digital a VAT return goes to HMRC through compatible software with
digital links, and this is not that. What it does is add up what the app knows,
box by box, so the figures can be checked against your books and entered.

The two rules it exists to get right are mirror images, and both are easy to
reverse:

| | box 1 | box 4 | box 6 | box 7 |
| --- | --- | --- | --- | --- |
| A reverse-charge **sale** | — | — | net | — |
| A reverse-charge **purchase** | VAT | VAT | — | net |

A sale you reverse-charged produces no output tax: that VAT is your customer's
to declare, and putting it in box 1 declares it twice. A purchase a
subcontractor reverse-charged to you produces output tax you account for in
box 1 and reclaim in box 4 — net effect nil, but both figures must appear.

Because of that second rule, a payment to a subcontractor records whether it
was reverse-charged *at the time*. It cannot be worked out afterwards from a
payment showing no VAT, since a zero-rated supply shows no VAT either.

Periods follow your HMRC stagger (quarters ending Mar/Jun/Sep/Dec, Apr/Jul/
Oct/Jan, or May/Aug/Nov/Feb) or monthly; it is on your VAT certificate. Return
and payment are both due one calendar month and seven days after the period
ends — the same date for each.

**What it cannot see**, stated on the screen every time: materials, plant hire,
fuel, tools, insurance and the van. The app records what you invoice and what
you pay subcontractors, and nothing else, so boxes 4 and 7 are understated —
usually by a lot. It also counts sales by invoice date, which is the wrong
basis if you are on cash accounting.

Rules checked against VAT Notice 700/12 and Notice 735 on the date in
`REVIEWED` in `worker/src/vat-return.js`.

## Security notes

- **The client quote page never receives cost or margin.** The API builds the
  client payload by naming the fields that go out rather than deleting the ones
  that shouldn't, so adding an internal column later cannot leak it by omission.
  See `clientView()` in `worker/src/index.js`.
- **Quote links are unguessable** (26 random characters, ~130 bits) and there is no
  listing endpoint, so a link cannot be enumerated. A draft quote returns 404 on
  the public route — the same response as a nonexistent token, so the endpoint
  cannot be used to probe which tokens are real.
- **`OWNER_TOKEN` is the built-in owner key**, and still a single shared secret.
  It exists so a broken `users` table cannot lock a business out of its own data,
  and it is the right thing for one owner on one phone. For anyone else, issue a
  per-person login instead — see [Logins](#logins). Each one can be turned off on
  its own, and `OWNER_TOKEN` keeps working whatever you do to them.
- **Keys are stored hashed.** The `users` table holds a SHA-256 of each key and
  never the key itself, so a copy of the database — which in local mode is a file
  you can email yourself — is not a set of working credentials. A key is shown
  once, when it is issued, and cannot be read back.
- **A login is not a sandbox.** `office` cannot change rates, templates or logins,
  and `viewer` cannot change anything — but both can read everything, including
  every client's details and every job's costs. These roles divide up who can
  *act*, not who can *see*.
- **Prices are never accepted from a client.** Everything is recomputed server-side
  from the price book on every write, so a tampered request cannot set its own
  price.
- **Site photos are served two ways, deliberately.** The client route is scoped to
  the quote's own token, so a photo id alone is not a handle on someone else's site
  pictures, and it serves only photos flagged for the client. The builder uses an
  authenticated route instead, because the public one 404s a draft quote and an
  owner must be able to review photos before sending.
- **Local mode's owner token guards nothing.** It is minted in the browser and kept
  in `localStorage`, because the Worker's router requires one and there is nobody to
  authenticate against your own device. Anything with access to that browser profile
  has the data; local mode is a single-device convenience, not a security boundary.
- **The AI worker's only defence is `ALLOWED_ORIGINS`** unless you set
  `AI_SHARED_TOKEN`. It holds a billable key, so leaving it at `*` means anyone who
  finds the URL can spend it.

## Costs

| Service | Free tier | Notes |
| --- | --- | --- |
| GitHub Pages | Free for public repos | Static hosting — on its own, the whole app runs on it |
| Cloudflare Workers | 100k requests/day | Well beyond a single builder's quoting |
| Cloudflare D1 | 5GB, 5M rows read/day | Quotes are small |
| Groq | Pay per token | Only on **Generate Draft with AI** — pennies per quote |

Step 0 costs nothing at all. Step 1 adds only Groq usage.

Which matches the £20–40/month figure in the
[system spec §14](builderos-system-spec.md#14-cost-breakdown), with the AI line
being usage-based.
