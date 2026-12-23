# JobsiteFeed setup

Static site + a Cloudflare Worker for the API. Live data comes from City of Orlando open data (no key needed).

```
public/                                              static site (pages, css, js, favicon)
worker.js                                            routes /api/* to api/, everything else to public/
api/preview.js                                       GET  live masked preview for the landing page
api/sample.js                                        POST emails a free 7-day sample + notifies the owner
lib/orlando.js                                       fetches + tags Orlando permits, code cases, new businesses
lib/email.js                                         email template + Resend sender
wrangler.toml                                        Worker config: static assets in public/, FROM_EMAIL, SITE_URL
scripts/deliver.js                                   daily member email + CSV (run by .github/workflows/deliver.yml)
```

## Run locally

```
npx wrangler dev --port 8788
```

Put `DEV = "1"` in `.dev.vars` (gitignored). Then, without `RESEND_API_KEY`, `/api/sample` returns the email HTML instead of sending it.

## Go-live checklist (owner)

1. **Domain**: register `jobsitefeed.com` at Cloudflare Registrar.
2. **Mailbox**: Google Workspace (or Cloudflare Email Routing to forward `hello@` to Gmail for free at first).
3. **GitHub**: push this folder to a new private repo.
4. **Cloudflare Worker**: Workers & Pages > Create application > Import a repository > pick the repo. Build command: empty. Deploy command: `npx wrangler deploy` (the default). `jobsitefeed.com` and `www` are attached automatically by the `routes` in `wrangler.toml` on each deploy.
5. **Resend**: add the domain `jobsitefeed.com`, add the DNS records it shows (one click on Cloudflare), create an API key.
6. **Secrets** (Worker > Settings > Variables and Secrets, type Secret). `FROM_EMAIL` and `SITE_URL` live in `wrangler.toml`.
   - `RESEND_API_KEY` = the Resend key
   - `OWNER_EMAIL` = where new sample requests get reported
7. **Stripe**: create a separate account named JobsiteFeed (so card statements say JOBSITEFEED).
   - Product "JobsiteFeed Founding Member", $49.00 / month recurring.
   - Payment Link for it with a custom **dropdown** field "Trade" with options (label / key): Landscaping / `landscaping`, Roofing / `roofing`, Pools & screen enclosures / `pools`, HVAC, electrical & solar / `hvac`. Plus an optional text field "Company name".
   - After payment: redirect to `https://jobsitefeed.com/welcome`.
   - Paste the link into `CHECKOUT_URL` at the top of `public/assets/site.js`.

8. **Daily delivery** (GitHub repo > Settings > Secrets and variables > Actions):
   - Secrets: `RESEND_API_KEY`, `OWNER_EMAIL`, `STRIPE_SECRET` (a Stripe restricted key with Read on Checkout Sessions and Subscriptions), optional `COMP_MEMBERS` for free trials: `joe@acme.com:roofing, ann@x.com:pools`.
   - Variable (optional): `MANAGE_URL` = the Stripe customer portal login link (Stripe > Settings > Billing > Customer portal). Without it, emails say "reply to cancel".
   - Test: Actions > Daily member delivery > Run workflow (dry run is on by default). The email previews download from the run's artifacts.

## Daily delivery

Runs every day at 10:00 UTC (5am EST / 6am EDT). Members are active Stripe subscriptions plus `COMP_MEMBERS`.
Each record is sent once: the run remembers sent records in the Actions cache (`.state/delivery.json`, 30 days).
New members get the last 7 days as a welcome email. Quiet days for a trade send nothing.
You get a report email each run that has members (subject starts with PROBLEM if a send failed).
Re-send to one member after a failure: Run workflow with their email, dry run off, "Resend today's leads" on.

Run locally: `COMP_MEMBERS="you@x.com:roofing" node scripts/deliver.js --dry-run` writes previews to `.preview/`.

## Not built yet

- Coverage beyond the City of Orlando.
