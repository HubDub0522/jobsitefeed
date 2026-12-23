# JobsiteFeed setup

Static site + Cloudflare Pages Functions. Live data comes from City of Orlando open data (no key needed).

```
public/                                              static site (pages, css, js, favicon)
functions/api/preview.js                             GET  live masked preview for the landing page
functions/api/sample.js                              POST emails a free 7-day sample + notifies the owner
lib/orlando.js                                       fetches + tags Orlando permits, code cases, new businesses
lib/email.js                                         email template + Resend sender
wrangler.toml                                        Pages config: output dir public/, FROM_EMAIL, SITE_URL
```

## Run locally

```
npx wrangler pages dev --port 8788
```

Without `RESEND_API_KEY`, `/api/sample` returns the email HTML instead of sending it.

## Go-live checklist (owner)

1. **Domain**: register `jobsitefeed.com` at Cloudflare Registrar.
2. **Mailbox**: Google Workspace (or Cloudflare Email Routing to forward `hello@` to Gmail for free at first).
3. **GitHub**: push this folder to a new private repo.
4. **Cloudflare Pages**: Workers & Pages > Create > **Pages** tab (not Workers) > Import an existing Git repository > pick the repo. Framework preset: None. Build command: empty. Output directory comes from `wrangler.toml` (`public`). Add the custom domain `jobsitefeed.com`.
5. **Resend**: add the domain `jobsitefeed.com`, add the DNS records it shows (one click on Cloudflare), create an API key.
6. **Secrets** (Pages > Settings > Variables and Secrets, Production, type Secret). `FROM_EMAIL` and `SITE_URL` live in `wrangler.toml`.
   - `RESEND_API_KEY` = the Resend key
   - `OWNER_EMAIL` = where new sample requests get reported
7. **Stripe**: create a separate account named JobsiteFeed (so card statements say JOBSITEFEED).
   - Product "JobsiteFeed Founding Member", $49.00 / month recurring.
   - Payment Link for it with a custom **dropdown** field "Trade" (Landscaping, Roofing, Pools, HVAC / Electrical / Solar) and a text field "Company name".
   - After payment: redirect to `https://jobsitefeed.com/welcome`.
   - Paste the link into `CHECKOUT_URL` at the top of `public/assets/site.js`.

## Not built yet

- Daily 7am delivery to paying members (must exist before the first customer's first morning).
- CSV attachment / download.
- Coverage beyond the City of Orlando.
