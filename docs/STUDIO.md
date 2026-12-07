# Studio: putting a winning venture live

The studio takes a proof-of-concept that passed review and puts it on real services (hosting, payments, email) without hand edits, with every step approved by the person and every secret kept out of repos, logs and models. Everything lives in `src/studio/`.

## The two stages

1. **Stage 1, the proof of concept.** The working core utility, built openly so it can be judged on its merits. A proof of concept never carries its own paywall: no pricing section, buy button, licence or unlock form, sample key, capped or watermarked preview, or key-checking code (the Build Judge fails a licensed-tool build that has any). Instead the builder marks the control that would be the paid feature (the full export, the premium action) with `data-paid="<name>"` and says which in the README. It also follows *page hygiene* (below), so a winner never needs refactoring.
2. **Stage 2, monetize winners only.** `yimpim studio plan <product-dir>` is the sole owner of the pricing section, the Paddle checkout button and the `CRSV1` unlock form. It packages a clean proof of concept: it reads the folder's `studio.json`, wires in the standard licence layer, checks the result against the security baseline, describes every step as a dry run, and prints a **plan hash**. Nothing outward happens until the person approves that exact hash.

```
yimpim studio status                      accounts connected, secrets file private, sandbox only
yimpim studio verify cloudflare           token works and what it can reach (--subdomain <name> registers a workers.dev name, after asking)
yimpim studio verify resend               admin_key is full access, api_key is sending only
yimpim studio profile [--json]             your business details for the legal pages, kept in ~/.yimpim/profile.json (local only, never sent to a model)
yimpim studio init <folder>              starter studio.json and a read-only pre-flight checklist (needs no accounts; any static project)
yimpim studio plan <product-dir>          package, lint, dry run; writes <product-dir>/.studio/{bundle,plan.json}
yimpim studio promote <plan.json> --approve <hash>     do it; run again to resume after a failure
yimpim studio qa <plan.json> --page <url> --service <url>    the live security checks, including a headless browser overlay check
```

**Legal pages.** `studio plan` writes `/terms`, `/privacy` and `/refund` into every bundle and links them from the page footer. They are assembled in plain code from the clauses in `templates/legal/` (a base page, one clause per processor named in `studio.json`, one per region) and your `~/.yimpim/profile.json`, so no model ever sees your address. `studio.json` declares `refund_days` (default 14), `data_collected`, `processors`, `regions` and `legal_effective_date`; `studio init` fills in defaults. `plan` refuses to run without a profile, with a page missing or not linked from the footer, or with a `{{placeholder}}` left. The clauses are plain-language starting points, not legal advice: have them reviewed before you sell. The generated pages are public, so your address will be on them.

**Bringing your own project** (not built by a venture): run `yimpim studio init <folder>`. It reads the page (title, entry, export or download buttons), writes a starter `studio.json` (never over an existing one without `--force`), asks for the price and email domain (or lists them as questions with `--yes` or `--json`, for a phone or another tool to relay), and prints a checklist of what `studio plan` would refuse: inline scripts or style blocks, files loaded from other sites, missing files, an older page's own gate, and export buttons not yet marked `data-paid`. It changes nothing except that one new file.

The product folder itself is never edited. The bundle that would go live is written to `.studio/bundle/` for review.

## One-time account set-up (the person does this)

All ventures share one set of accounts; each venture is isolated by its own Pages project, Worker, D1 database, signing key pair and Paddle product, price and webhook secret. Names come from the venture's `name`, and a name already claimed by another folder is refused (`~/.yimpim/ventures.json`).

| Service | What to create | Goes in `~/.yimpim/secrets.json` |
|---|---|---|
| Cloudflare | A dedicated account; an API token with Pages, Workers, D1 and DNS (zone) edit; open Workers & Pages once so the `workers.dev` address exists (or `studio verify cloudflare --subdomain <name>`) | `cloudflare.account_id`, `cloudflare.api_token` |
| Paddle | A sandbox account; an API key, a client-side token; set a **Default payment link** in Checkout settings (the API cannot set it) | `paddle.environment` = `sandbox`, `paddle.api_key`, `paddle.client_token`, `paddle.webhook_secret` = `""` |
| Resend | Two keys: **Full access** for domain set-up (never leaves this computer) and **Sending access** (given to each Worker) | `resend.admin_key`, `resend.api_key` |
| Neon | For hosted profiles, later | `neon.database_url`, `neon.direct_url` |

The secrets file is `{ "<service>": { "<key>": "<value>" } }`, kept in the home folder, readable only by the user, and refused inside any git project. Never paste these into chat or a repo. The studio only ever uses Paddle's sandbox.

## `studio.json`

```json
{
  "name": "my-product",
  "productName": "My Product",
  "priceUsd": 49,
  "email": { "domain": "mail.example.com", "zone": "example.com" },
  "entry": "index.html",
  "licence": { "keyPrefix": "MYPR1", "mailFromName": "My Product", "mailFromLocal": "licence" },
  "brand": { "accent": "#0a7d5a" },
  "triggers": ["#my-own-buy-button"],
  "lock": [{ "selector": "[data-paid]", "mode": "disable" }]
}
```

Required: `name`, `productName`, `priceUsd`, `email.domain`. Email colours come from `brand`, else from the product's `design-system/tokens.css` (`--color-accent`, `--color-background`, ...), else a neutral look. `lock` hides or dims parts of the page until licensed; point it at the proof of concept's `data-paid` controls (for example `[data-paid]`).

**An older proof of concept with its own gate** (built before the rule above) is refused, with the elements it found listed, so two unlock forms never sit side by side. Nothing is guessed: name what to take out in `studio.json` with `"replace_gate": { "remove": ["#license-gate", "#pricing"] }` (element ids; the element and everything inside it is removed from the packaged page, never from the product folder). A leftover pricing or checkout section only warns, and so does a script that still refers to a removed id. The layer sets `data-licensed="true"|"false"` on `<html>`, fires a `yimpim:licence` event and offers `window.YimpimMonetize.isLicensed()`, so the product's own code can gate features too.

## What the packager does

- Collects only what the page reaches (scripts, stylesheets, `@import`s, images, linked pages, files a script names in a string). Notes, tests, build records and unreferenced files are not published. Binary assets other than SVG are not supported yet.
- Injects the licence section, Paddle's overlay button, the offline Ed25519 key check, a stylesheet that follows the product's tokens, the security `_headers` file, and generated files for the public key, price id and Paddle client token (made when the plan is promoted).
- Builds the licence Worker: checks `Paddle-Signature` in constant time (5 minute limit), records each event id in D1 so a repeat delivery does nothing, signs a `KEY.payload.signature` licence with a private key only the Worker holds, and emails it (HTML in the product's colours plus a plain-text copy).

## The security baseline (every profile, enforced at plan time and in the live gate)

- Headers on every response: HSTS (a year, subdomains, preload), a CSP with `script-src 'self' https://cdn.paddle.com`, Paddle's frame and API hosts in `frame-src` and `connect-src`, `style-src-elem` limited to the page, Paddle's hosts and the hash of the one `<style>` element Paddle.js injects, `style-src-attr 'unsafe-inline'` (Paddle's overlay sets inline style attributes), `frame-ancestors 'none'`, `object-src 'none'`, nosniff, a strict referrer policy and a Permissions-Policy.
- Every file the page names exists in the bundle, case exactly, and nothing loads from another site except Paddle's hosts.
- Live gate: headers and HTTPS; a forged payment notice gets 401 and writes nothing; a headless browser opens the checkout and fails on any policy violation or an unstyled or collapsed frame. Hosted profiles add a cross-tenant leak check and a database role check.
- A full-access key (`admin_...`) is only ever used in calls to its own service, never put in a Worker secret, a page or a log.
- The Paddle `<style>` hash is of the element's text as Paddle.js writes it today. If Paddle changes it, the browser check reports a violation: update `PADDLE_OVERLAY_STYLE_HASH` in `baseline.ts` and the headers template.

## Page hygiene (the builder's rule in Stage 1)

Every script and stylesheet is its own linked file (no inline `<script>` or `<style>` blocks, no `onclick=`), no `style=""` attributes, nothing loaded from another site (no web fonts, CDN scripts or remote images; SVG for pictures), and every named file exists at that exact path. The plan refuses a page that breaks the first three or any missing or third-party file; `style=""` attributes are only a warning.

## Limits to know

- A licence checked in the browser can be bypassed by someone who edits the page. It stops honest use, not a determined copy.
- Keys are checked with the browser's Ed25519 support (about Chrome 137, Firefox 129, Safari 17 and later); an older browser shows a message instead of unlocking.
- Paddle and Resend request shapes follow their documentation and were proven by a first sandbox purchase, not by every error path. Staging only: moving to live payments is a separate, human-gated step that is not built yet.
- If a promotion stops, fix the cause and run the same command again: finished steps are kept in `~/.yimpim/plans/<hash>.progress.json` and are not repeated.

## Ideas, names and domains (Venture)

- **Topics:** `yimpim venture topic add "<text>" [--tag t] [--json]` and `yimpim venture topic list [--status open|explored|all] [--tag t] [--json]` keep niches you want explored in `~/.yimpim/topics.json` (ids `t1`, `t2`, ...). A topic is not an idea: nobody has checked that anyone would pay for it. `yimpim venture --from-topic <id>` starts a discovery seeded with its text, and the topic is marked explored with how that run ended.
- **The shelf:** ideas that a run found and the judges passed are kept with that run. `yimpim venture shelf [--all] [--json]` lists them from every run, so one you did not build that night can be read and built later without remembering its name: `yimpim venture run --build <run-id>/<slug>`. Building looks the idea's domains up again, since a name free weeks ago may be taken now. From the phone, the shelf (`venture.shelf`) lists them with their Inventor reports and `venture.start` with `buildFrom` builds one.
- **Naming rules:** `~/.yimpim/naming.json` (every field optional): `maxWords` (2), `maxLength` (18), `bannedTerms` (`ai`, `gpt`, `buddy`, `ninja`, `hub`), `style` (`compound`, `single-word` or `any`; default `compound`) and `tlds` (`.com`, `.app`). The rules go into the Inventor's prompt, which also gives two `nameAlternatives` per idea, and are checked again in code; `venture rename` follows them too.
- **Domains:** each name that follows the rules is looked up by RDAP through the gateway (IANA's server list is cached in `~/.yimpim/rdap-dns.json` for a week; every call is in the audit log and the kill switch stops it). 200 = registered, 404 = available, anything else = unknown, which never stops a run. The name whose first ending is free is chosen; the results are in `SUMMARY.md` ("Names and domains"), `candidates.json` and the idea's `.venture/identity.json`. RDAP says whether a name is registered, not whether it is a trademark or whether the handle is free elsewhere.
- **Board again:** `yimpim venture board <run-id>/<slug>` writes a built idea's hand-off board again (whole-page desktop and mobile pictures, the Inventor's report), for a build made before they were part of it. It changes only `HANDOFF_BOARD.json`.
- **Rounds:** without `--rounds`, the discovery budget decides how many search rounds may run (about one per 12 cents, 3 to 8, stopping at the first round that clears the bar).
- **Repair spend:** once the requirement-coverage check is the only failure and repairs have not settled it (`limits.maxCoverageOnlyRepairAttempts`, default 2), what it lists becomes advisory. Venture builds use the cheaper Repair models for the Repair Planner (`limits.repairPlannerUsesRepairModel`).
- **Pitch time:** the question that asks whether to put more money into the next idea is taken as "No thanks" after 15 minutes; the idea stays on the shelf.
- **Notifications:** five push kinds (`question`, `done`, `stopped`, `venture_ideas`, `venture_built`). A push carries only the session id and the kind; the phone writes the title (with the repo name) and the body, and a venture notification opens the shelf or the finished report.
