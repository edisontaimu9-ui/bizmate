# BizMate

"Your business. Your knowledge. Your assistant."

A WhatsApp business assistant for small businesses: owners configure their
business info, products, and FAQs; customers chat via WhatsApp; the
assistant answers only from that configured knowledge and hands off to a
human when it can't.

Read **agent.md** first — it explains the stack choices (adapted for a
no-build-toolchain / Termux dev environment) and current phase status.
Read **db/schema.sql** for the full data model.

## Status: Phase 5 complete

- Project scaffolding (Worker + static frontend, no bundler)
- Postgres schema on Neon (`db/schema.sql`)
- Firebase Auth (email/password + Google) — Auth only, no Firestore, no
  Firebase Storage
- Business creation with proper tenant isolation
- Products/services CRUD with photo upload
- Knowledge (FAQs + instructions) CRUD with optional file attachment
- File uploads via Neon Object Storage (S3) presigned URLs
- Assistant engine: answers only from the business's own enabled products
  and knowledge, refuses to invent details
- Test Chat dashboard page
- Conversations + messages persisted to Postgres; a Conversations dashboard
  page (list + thread view) with human handoff — take over, reply
  yourself, return to the assistant, or close
- A **simulate incoming message** tool (Conversations page) that exercises
  the full pipeline without needing WhatsApp credentials
- **Real WhatsApp Cloud API integration**: a public webhook
  (`worker/src/routes/whatsappWebhook.js`) that verifies with Meta,
  authenticates inbound requests via X-Hub-Signature-256 (not a bearer
  token, since Meta doesn't send one), and shares the exact same
  persistence/handoff/reply pipeline the simulate tool uses. A WhatsApp
  dashboard page to connect a business's Meta Phone Number ID.

Not yet built: Phase 6 (security hardening, rate limiting, production
readiness). See `agent.md` for details.

## Connecting WhatsApp for many businesses

Each business connects its own Meta app on the dashboard's **WhatsApp** page
(Phone Number ID, access token, app secret). BizMate stores the token and
secret encrypted, then shows that business its own Callback URL and Verify
token to paste into Meta. This needs the `CREDENTIALS_ENCRYPTION_KEY` Worker
secret (base64 of 32 random bytes) and the columns added at the end of
`db/schema.sql`. The steps below are the older single-number setup, still used
for numbers you own yourself.

## Connecting WhatsApp (Phase 5 setup — beyond the one-time setup below)

1. Create a Meta app at developers.facebook.com, add the WhatsApp product.
   Meta auto-generates a free test phone number — no real SIM needed to
   start.
2. In the app's WhatsApp → Configuration settings, set the webhook:
   - **Callback URL**: `https://<your-worker>.workers.dev/webhooks/whatsapp`
   - **Verify token**: any value you choose — set the same value as the
     `WHATSAPP_WEBHOOK_VERIFY_TOKEN` secret below
   - Subscribe to the **messages** field
3. Set the Worker secrets (see step 3 below) — `WHATSAPP_ACCESS_TOKEN` and
   `WHATSAPP_PHONE_NUMBER_ID` come from the same WhatsApp → API Setup page;
   `WHATSAPP_APP_SECRET` comes from App Settings → Basic.
4. In the app, add your own phone number as a test recipient (WhatsApp →
   API Setup → "To" field management).
5. On the BizMate dashboard's **WhatsApp** page, paste in the Phone Number
   ID and save — this tells BizMate which business owns that number.
6. Message the test number from your own WhatsApp. It should show up in
   **Conversations** and get a real reply back on WhatsApp.

## One-time setup

1. **Firebase project** (console.firebase.google.com) — Auth only:
   - Enable Authentication → Email/Password. Don't need Firestore or
     Storage for anything in this app.
   - Project Settings → General → add a Web app → copy the config into
     `public/js/firebase-config.js`.

2. **Neon project** (neon.com):
   - Create a project (pick a region near your users) and run
     `db/schema.sql` in the SQL editor.
   - Copy the connection string; it becomes the Worker secret `DATABASE_URL`.
   - **Object Storage** → create a bucket named exactly `bizmate` with
     public read, create an access key, and set the bucket CORS rule
     (PutBucketCors: allow `PUT` from your frontend origin, allow headers
     `*`, expose `ETag`) so the browser can upload directly.

3. **Configure the Worker**:
   ```
   cd worker
   npm install
   npx wrangler secret put DATABASE_URL
   npx wrangler secret put S3_ENDPOINT
   npx wrangler secret put S3_REGION
   npx wrangler secret put S3_ACCESS_KEY_ID
   npx wrangler secret put S3_SECRET_ACCESS_KEY
   npx wrangler secret put LLM_API_KEY
   ```
   Get an `LLM_API_KEY` from console.groq.com (free tier available) — or
   any OpenAI-compatible provider, in which case also set `LLM_BASE_URL`
   and `LLM_MODEL` in `wrangler.toml`.
   Edit `wrangler.toml` and set `FIREBASE_PROJECT_ID` to your real value.
   For WhatsApp (see the dedicated section below for the full flow):
   ```
   npx wrangler secret put WHATSAPP_ACCESS_TOKEN
   npx wrangler secret put WHATSAPP_PHONE_NUMBER_ID
   npx wrangler secret put WHATSAPP_WEBHOOK_VERIFY_TOKEN
   npx wrangler secret put WHATSAPP_APP_SECRET
   ```

4. **Run locally**:
   ```
   cd worker
   npx wrangler dev
   ```
   Update `API_BASE_URL` in `public/js/firebase-config.js` to
   `http://localhost:8787` while testing locally.

5. **Serve the frontend** — no build step. Any static server works, e.g.:
   ```
   cd public
   npx serve .
   ```
   Or open `public/index.html` directly — some browsers restrict ES module
   imports over `file://`, so a static server is more reliable.

## Deploying

```
cd worker
npx wrangler deploy
```
Then point `API_BASE_URL` at the deployed `*.workers.dev` URL (or your
custom domain), and publish `public/` to GitHub Pages / Cloudflare Pages.

## Phases

See `agent.md` for the full phase checklist and what's next.
