# loop-contact-api

Cloudflare Worker for the LOOP contact form. It accepts `POST /api/contact` and sends the enquiry through the Resend HTTP API. It does not run the Next.js site or the Express server.

## Environment

| Name | Kind | Purpose |
| --- | --- | --- |
| `RESEND_API_KEY` | Secret | Resend API key. Set with `npx wrangler secret put RESEND_API_KEY`. Never put this in `wrangler.jsonc` or a `NEXT_PUBLIC_` variable. |
| `EMAIL_FROM` | Variable | Sender address on a domain verified in Resend. An unverified address, including an unowned `resend.dev` address, will be rejected by Resend. |
| `EMAIL_TO` | Variable | Inbox that receives enquiries. Callers cannot change it. |
| `ALLOWED_ORIGINS` | Variable | Comma-separated browser origins. The checked-in value is `http://localhost:3000` (the existing local frontend) and `https://kvmverse.dev` (the public URL in the website constants). If the Vercel project uses a different hostname, add that exact origin here. |

Copy `.dev.vars.example` to `.dev.vars` for local development. `.dev.vars` is gitignored.

## Rate limiting

Cloudflare's Worker Rate Limiting binding only supports a 10-second or 60-second window, and the count is approximate inside each Cloudflare location. That cannot match the existing limit of 5 submissions per 15 minutes for one client across the network.

This Worker stores that 15-minute window in a Durable Object named `CONTACT_LIMITER` (`ContactRateLimiter`). Each `CF-Connecting-IP` value gets its own object, so the counter is shared by every location instead of living in the isolate memory. Cloudflare sets `CF-Connecting-IP`; the Worker does not trust `X-Forwarded-For`.

The binding is declared in `wrangler.jsonc`. The first deploy must apply the `v1-contact-limiter` migration. If the Durable Object call fails, the request is rejected.

## Local checks

```powershell
npm install
Copy-Item .dev.vars.example .dev.vars
npm test
npm run typecheck
npm run dev
```

`npm run dev` serves the Worker locally. Do not run `npm run deploy` until `EMAIL_FROM` is a verified sender and the production origin list is confirmed.
