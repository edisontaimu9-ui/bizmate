# BizMate MEMORY (progress log)

Single source of truth for what is done and what is next. Update this file in
the same commit as every change. A new chat must read this file and agent.md
before doing anything. Never put secrets, tokens or personal phone numbers here
(the repo is public).

Legend: [x] done and verified live, [~] code deployed but not verified live,
[ ] not started.

## Working rules
- Terse English, no em dashes, one small step at a time, direct links.
- Cloudflare via the dashboard only. No wrangler locally.
- Code changes: ZIP with a python patch script that asserts all anchors before
  writing. Test on a copy of the real repo first. Then unzip, run from
  ~/bizmate, `git add`, commit, push to main, chained with &&. Use
  `git --no-pager`. Zip name = change name.
- No co-author or trailer lines in commit messages.
- Patch zips live in ~/storage/downloads/<name>.zip (Termux). Chain: unzip -o ~/storage/downloads/<name>.zip -d ~/patches && cd ~/bizmate && git pull && python ~/patches/<folder or file> && git add -A && git commit -m "..." && git --no-pager push origin main
- Do not touch the WhatsApp account "Thanzi coach" or system user thanzicoachbot.
- SQL: `python ~/sql.py "<SQL>"` (exits 0 on SQL errors, read each output).
  owner_relay_messages.conversation_id is text.
- Bump ?v= on any page script import whose JS file changes.
- Review: after major changes, run Sonnet on Termux (`python ~/ask.py <file>
  "<question>"`) and triage the answer.
- Full-tree zips (paths inside match the repo, MEMORY.md included): unzip -o ~/storage/downloads/<name>.zip -d ~/bizmate && cd ~/bizmate && git add -A && git commit -m "<message>" && git --no-pager push origin main. Run the unzip from any folder, NOT after cd with a bare zip name (that fails). Claude always gives the zip plus this exact command.
- sql.py runs ONE statement per call (Neon HTTP endpoint). Split multi-statement blocks into separate calls and read each output (an error prints ERROR, success prints [] and rowCount).
- Delivery format, every change: Claude sends one zip named after the change, full-tree (paths match the repo, MEMORY.md and any sw.js bump inside). User saves it to ~/storage/downloads/<name>.zip, then runs: unzip -o ~/storage/downloads/<name>.zip -d ~/bizmate && cd ~/bizmate && git add -A && git commit -m "<message>" && git --no-pager push origin main. Worker auto-deploys on push; no wrangler, no local build.
- Handoff: at about 90 percent of a chat's quota, write a concise handoff prompt
  and make sure this file is current first.

## Architecture (short)
- Worker (plain JS, worker/src) at api.trybizmate.online, auto-deploys on push to
  main. Pages frontend (public/) at trybizmate.online. Neon Postgres, Firebase
  Auth, WhatsApp Cloud API (Graph v21.0).
- business_id is resolved server-side (requireBusiness), never from the client.
- WhatsApp credentials: Worker-wide secrets for the owner's own numbers, or
  per-business encrypted credentials (webhook /webhooks/whatsapp/:key).
- WhatsApp connection modes: see the section WhatsApp connection modes below.
- Scheduling: no Cloudflare cron (free plan limit). cron-job.org calls
  POST /api/internal/run-scheduled every 5 minutes with a bearer token
  (secret SCHEDULER_TOKEN). It runs runDueWork in worker/src/lib/drip.js:
  scheduled sends first, then drip steps, up to TICK_BUDGET messages per tick in total
  (var in wrangler.toml, default 5), claimed 5 at a time, no new chunk after 20 s.
- Owner relay: a customer message is forwarded to the owner only while the
  chat is in human mode (Take over, or the bot hands off). Free-form inside
  the owner's 24h window, approved template customer_message_alert outside.

## WhatsApp connection modes (how tenants connect)
Two ways. Both end up as one row in whatsapp_accounts (phone_number_id is unique
across businesses, so a number can belong to only one tenant).
1. Shared (the operator's Meta account, "mode: shared" in GET /api/whatsapp-account).
   INTERIM: used until the operator's Meta business is verified. The number belongs
   to the operator's WABA and sends with the Worker-wide secret WHATSAPP_ACCESS_TOKEN.
   Inbound comes in on the shared webhook /webhooks/whatsapp, verified with
   WHATSAPP_APP_SECRET and WHATSAPP_WEBHOOK_VERIFY_TOKEN. A number counts as shared
   only if its id is WHATSAPP_PHONE_NUMBER_ID or listed in the ALLOWED_PHONE_NUMBER_IDS
   var (comma-separated; read in credentials.js, set it in wrangler.toml [vars]).
   The tenant only saves the Phone Number ID on the WhatsApp page; no token is
   stored. LIMITS while unverified: the operator's account is capped at 2 phone
   numbers, so at most 2 tenants fit here, and the 250 business-initiated
   conversation limit is shared by every tenant on it. Verification is the way out
   (see Pending); after it Meta raises these limits and shared mode can take more
   tenants if wanted. Check the new limits in Meta then, none are assumed here.
2. Own Meta app (default for everyone else, "mode: own"). The tenant brings their
   own Meta app and number. They enter Phone Number ID, access token and app secret
   on the WhatsApp page. The token is checked against Meta, then both are stored
   AES-GCM encrypted (CREDENTIALS_ENCRYPTION_KEY, context <business_id>:access_token
   and :app_secret). The tenant gets its own webhook URL
   /webhooks/whatsapp/<webhook_key> and its own verify token to paste into Meta.
   Sending uses getAccessToken(env, phoneNumberId), which picks the stored token.
   Meta limits, quality rating and billing are the tenant's own. No cap on how many
   tenants. A blank token or secret on a later save keeps the stored one.
Rule in the code: a number that is not shared must have its own stored token, or
sending throws. Disconnecting clears the stored credentials and webhook key.
Written from the code, not verified live. The 2-number cap is enforced by Meta, not
by BizMate: a third tenant pointed at shared mode would only fail at Meta.

## Build plan A: WhatsApp marketing and campaigns
- [x] 1 Contacts and opt-in/opt-out
- [x] 2 CSV import, tags, custom fields
- [x] 3 Template listing
- [x] 4 One-off template send to opted-in contacts (max 5 per request)
- [x] 5 Delivery, read and reply tracking
- [x] 6a Scheduling (verified with a 1-contact batch)
- [x] 6b Drip sequences (verified live)
- [x] 6c Edit and delete drip sequences (verified live)
- [x] 6d App-wide button feedback (verified live)
- [x] 7a Saved segments by tags and custom fields (verified live)
- [~] 7b-1 Media header (image, PDF, video link) on manual template sends.
- [~] 7b-2 Media header in scheduled sends and drip steps. Columns scheduled_sends.header_media and drip_steps.header_media (jsonb {url, filename}). Schedule and sequence steps accept media templates; the file is re-validated at send time.
- [~] 7b-3 Link buttons with a variable: one {{1}} at the very end of a URL button. Its value is an extra entry after the body variables in the same variables list (totalVars = body + link variables), so no DB change. Other variable positions stay refused.
- [~] 8a Create template from the Templates page (POST /api/templates/create, routes/templateCreate.js, public/js/template-create.js). Text header, body with {{n}} variables and examples, footer, up to 3 quick replies, 1 link button (static or {{1}} at the end), 1 call button. Named variables are not created here (media headers: see 8f). Marketing or Utility only.
- [~] 8b Delete template: POST /api/templates/delete (routes/templateDelete.js), Delete button on each template card with a confirm. Deletes one language (Meta hsm_id) and refuses with 409 while a scheduled send or a sequence with people in it still uses the name. The list now returns each template's id.
- [~] 8c Edit template: Edit button on cards that the Create form can rebuild exactly (Approved, Rejected or Paused, Marketing or Utility, text header, numbered variables, up to 3 quick replies, 1 link, 1 call button). POST /api/templates/edit (routes/templateEdit.js) sends Meta POST /<template id> with ALL components replaced; name, language and category come from the live template and cannot change. Templates with other unsupported parts (variables in the header, named variables, LOCATION header, odd buttons) show "Edit in Meta" with the reason. Media header templates are editable since 8g. If the edit changes the variable count it is refused (409) while a scheduled send or a running sequence still uses the name. Meta re-reviews an edited template.
- [~] 8d Fix and resubmit a Rejected template: the Edit button reads "Fix and resubmit" on Rejected cards, the edit form shows Meta's rejection reason, and the category is unlocked for Rejected and Paused templates (Meta does not allow it on Approved, the server refuses). Sent as one edit with the new category.
- [~] 8e Live preview in the Create and Edit card (public/js/template-create.js, text built with textContent): header, body with the example values filled into {{n}}, footer, buttons, and length counters. Front end only, no Worker change.
- [~] 8f Media header (IMAGE, VIDEO, DOCUMENT) on a NEW template. The Create card has a file box: the browser posts the sample file raw to POST /api/templates/media-sample (routes/templateMedia.js, JPEG/PNG up to 5 MB, MP4 up to 16 MB, PDF up to 10 MB, magic number check), the Worker sends it to Meta's resumable upload API (POST /<app id>/uploads, then POST /upload:<id> with OAuth header and file_offset 0) and returns the handle. Create then sends headerMedia {format, handle} and buildTemplatePayload adds a HEADER with example.header_handle. The app id comes from optional var META_APP_ID, else GET /app?fields=id with the business token. A media header replaces the text header (both is refused). Nothing is stored on our side. Edit of a media-header template is still "Edit in Meta". No DB change.
- [~] 8g Edit a template with an IMAGE, VIDEO or DOCUMENT header. editInfoOf (routes/templates.js) now returns edit.headerMedia {format}. Meta keeps no reusable handle, so the form asks for a fresh sample of the SAME format (media box limited to that type, save refused without one) and sends headerMedia with the edit. checkEditMedia in routes/templateEdit.js enforces it on the server: sample required, same format (scheduled sends and drip steps hold a file of that type), and a text or no-header template cannot gain a media header here. Name, language and category rules unchanged. No DB change.
- [~] 9a Free-form messages without a template: POST /api/messages/send (routes/freeSend.js, lib/freeMessage.js, card "Send a message without a template" on Templates, public/js/free-send.js). Types: image, video (MP4), document (PDF), reply buttons (up to 3), list menu (up to 10 items, one section), link button (cta_url). Only to opted-in contacts whose last inbound message (customers.last_message_at) is under 24 hours old, re-checked on the server; everyone else is skipped with a clear detail. {{name}} and {{field:city}} personalisation with a fallback. Recorded in template_sends under the names "(free) image", "(free) reply buttons" and so on, so delivery, read, reply, Problems in the bell, Analytics and the reports all include them. 10 minute duplicate guard per contact and type. Manual only: not schedulable or usable in sequences (the window can close before the send).
- [~] 9b Engagement report: GET /api/reports/engagement and /api/reports/sends (routes/engagementReport.js, lib/segmentMatch.js, card "Engagement report" on Templates, public/js/report.js). Per contact, per saved segment and per tag (messaged, replied, read, delivered, failed, response rate), filter by engagement, CSV download of the contacts view (filter applied) and of every send in the range (up to 10000). CSV cells starting with = + - @ get a leading quote, BOM for Excel, Malawi time.
- [~] 9c Exact reply tracking: an inbound message that carries context.id (a button tap or a swipe-reply) marks THAT send replied (markTemplateReply in lib/templateStatus.js). Other messages still use the 3 day window match against the latest send.
- [~] 9d Bigger audiences: Schedule and Enroll accept up to 1000 contacts (was 100), the picker selects up to 1000. Send now stays at 100 (the page must stay open), the page says to use Schedule for more. The schedule response gives perMinute and estimatedMinutes and the page shows them. Speed is still TICK_BUDGET per pinger call (5 a minute on Workers Free, so 1000 contacts is about 3.5 hours).
- [~] 9e Video upload: purpose=campaign accepts video/mp4 up to 16 MB (magic-number checked) on POST /api/uploads/direct. Template media headers (templates.js ?v=11) now have a file box for video too, and so does the free-form card.
- [x] 9f db/schema.sql completed: customers tags, custom_fields, opt_in_status, opt_in_at, opt_in_source, opted_out_at, plus segments, scheduled_sends, drip_sequences, drip_steps, drip_enrollments (with unique (sequence_id, customer_id) that enroll relies on) and indexes, all as idempotent CREATE/ALTER ... IF NOT EXISTS. Run against a real in-memory Postgres twice, nothing breaks. Reconstructed from the code: if it ever differs from the live database, the live database is right.
- [x] 7c Analytics (GET /api/templates/analytics, Analytics card on the Templates page; totals, per template, per day, rates from template_sends; stat tiles, per-template funnel bars and a daily bar chart added)
- [~] 7d Inbound button and list taps: a tapped quick-reply button (message type button) or reply button / list row (type interactive) is turned into its text by lib/inboundText.js and handled like a typed message (saved in the chat, assistant or human handoff, push, Stop/Start keywords). Before this they were dropped. Other types (documents, video, location, stickers, reactions) are still ignored. Worker only, no DB change.
- [x] Excel import (verified live 2026-12-02): .xlsx (and .xlsm) on the Contacts import card, first visible sheet, own reader public/js/xlsx-reader.js loaded only for Excel files, same mapping screen as CSV. A 9 digit number cell in the phone column gets a leading 0 back. .xls and .xlsb are refused with a message.

## Build plan C: shared inbox and team management (queued 2026-12-03, none built yet)
Checked against the code on 2026-12-03. Today BizMate has owner accounts only. business_members.role exists (owner or staff) but nothing enforces it: requireBusiness takes the first membership of any user, so a staff login would get full owner access. Fix that (C5) before anyone is invited. Everything below fits the stack (Worker, Neon, plain JS, Firebase Auth, push). Phone only, no build step.

Already there:
- [x] Customer tags and custom fields (Contacts page, CSV import, saved segments).
- [~] Owner monitoring and supervision: the owner sees every chat, can take over, reply, return to the bot, close, and gets relays and push (Phase 4 and 5).
- [x] Search and filtering: C1, verified by the owner 2026-12-03.
- [~] File sharing: the owner can send an image or voice note in a chat and inbound images and voice notes show. No video or document in chat, inbound documents and video are ignored. Free-form media sends exist for opted-in contacts (9a).
- [~] Conversation history: all of it is kept, but only the owner can open it.

Queue, in this order (one zip each, owner verifies before the next):
- [x] C1 Conversation search and filters (built and verified by the owner 2026-12-03, screenshot of the page shown working): GET /api/conversations now takes ?q=&status=&intent=&tag=&limit= (lib/conversationSearch.js, routes/conversations.js). Search matches customer name, number (0998 706 971 finds +265998706971), last message and any message text; tag match ignores case; limit is 500 and the page says when it hits it. The page has a search box, status, topic and tag dropdowns, a result count and Clear filters (conversations.js?v=3). Same list shape as before, so the bell is unchanged. No SQL.
- [x] C2 Saved replies (built and verified by the owner 2026-12-03 after the SQL was run): table saved_replies (business_id uuid, title, body), lib/savedReplies.js (checks, limits: title 60, text 1000, 100 per business, no duplicate titles, line breaks become spaces because the reply box is one line), routes GET/POST /api/saved-replies and PATCH/DELETE /api/saved-replies/:id, page pages/saved-replies.html + js/saved-replies.js (link under the Conversations title and a Manage button in the chat), a picker in the chat reply box (shown only when a person has taken over) that fills the box without sending and appends if the box already has text; js/saved-reply-fill.js fills {{name}} (no name gives "there") and {{field:key}} (missing gives nothing) in the browser. conversation.js?v=11, conversations.js?v=4 (the three filter dropdowns now say Status, Topic, Tag because "Any status" was cut off on a phone). Needs 3 SQL statements, one per call.
- [~] C3 Internal notes (built 2026-12-03, needs 3 SQL statements, then verify live): table conversation_notes (business_id, conversation_id with cascade delete, author_uid, body), lib/conversationNotes.js (note up to 2000 characters, 200 per chat, a note can only be read, added or deleted through its own business and chat), routes GET and POST /api/conversations/:id/notes and DELETE /api/conversations/:id/notes/:noteId, an Internal notes card under the chat on conversation.html (shown in every status, also assistant and closed; conversation.js?v=12). Notes are a separate table, never part of messages, so they cannot reach the customer. author_uid is stored so C5 can show who wrote each note. No edit, only add and delete. Owner only until C5.
- [~] C4 Follow-up reminders (built 2026-12-03, needs the SQL below, then verify live): table conversation_reminders (status pending, fired, done; due_at; note up to 200; created_by), lib/reminders.js, routes GET and POST /api/conversations/:id/reminders, POST /api/conversations/:id/reminders/:rid/done, GET /api/reminders/due. The scheduler tick (runDueWork in drip.js, so it needs the cron-job.org pinger) calls runDueReminders first: it claims up to 5 due reminders once (pending to fired, FOR UPDATE SKIP LOCKED), then sends one push per business (a single one names the customer and note and opens that chat, several give "N follow-ups are due" and open Conversations). No WhatsApp template needed, it only notifies the owner. The chat page has a Follow-up reminder card (In 1 hour, Tomorrow 9:00, In 2 days, or pick a time; the browser converts local time to UTC; Done once due, Cancel before; 20 open per chat; times from 5 minutes ago to a year ahead). The Conversations page has a Follow-ups due card based on the time, so a reminder shows even if the push never arrived (conversation.js?v=13, conversations.js?v=5). Reminders are not in the bell yet. Owner only until C5. Needs 4 SQL statements, one per call.
- [ ] C11 Video and documents in chat: send them from the reply box, show inbound documents and video (webhook ignores them today). No staff needed, can go any time.
- [ ] C5 Staff accounts and roles: invite link or code, staff sign up with Firebase and join the business, roles owner, manager, agent (business_members check constraint changes), a requireRole helper, owner only routes locked (WhatsApp credentials, billing, delete), fix requireBusiness so role is checked. Needs the first real test with a second login.
- [ ] C6 Manual assignment and the shared inbox: conversations.assigned_to and assigned_at, inbox views Mine, Unassigned, All, replies saved with who sent them (messages.sent_by), history visible to authorised members by role.
- [ ] C7 Availability, workload and automatic routing: an available toggle per member, open chats per agent, round robin or least busy among available agents with a cap. Falls back to unassigned.
- [ ] C8 Phone number masking: agents see a masked number (name or last 3 digits), only owner and manager see the full number, no export for agents. Agents reply through BizMate so they never need the number. Customers already only see the business number.
- [ ] C9 Manager and admin controls: reassign, close or reopen any chat, remove or change staff, a permission table per role.
- [ ] C10 Response time and agent reports: first response time and later replies per agent from message timestamps, chats handled, per day and per agent, CSV. Needs C6.
Notes: C7 depends on C5 and C6. C8, C9 and C10 depend on C5 and C6. Customer replies still land in one WhatsApp number, so routing is inside BizMate, not inside WhatsApp. Staff do not get the owner relay on their own phones (it forwards to the owner's number only).

## Live tests still to run
- [x] Drip: create "Test drip" (2 steps, step 2 wait 15 min, must be over the
      10 minute duplicate guard), enroll only the test contact, confirm step 1
      within 5 min, status active, then step 2 and completed.
- [x] Drip stop on reply (reply before step 2, expect stopped: Contact replied).
- [x] "Stop N waiting" button.
- [x] After refactors: one plain manual send, scheduled Cancel button,
      multi-contact batch (5 per tick).
- [x] Edit and delete sequence.
- [x] Saved segments: create, apply on contacts, templates and sequences pages.
- [x] Owner-relay template fallback. Bug found 2026-12-02: with the owner's 24h
      window closed, Meta accepted the free-form forward and failed it later
      (131047), so the template fallback never ran. Fix: businesses.owner_last_message_at
      is set on every owner message; forwards use free-form only inside 23h,
      otherwise the template. Verified live 2026-12-02: window closed gave the
      template, swipe-reply reached the customer, next customer message came
      as a normal free-form forward.

- [ ] Media header send (7b-1): needs an approved template with an IMAGE or DOCUMENT header
      (create it in Meta). On the Templates page pick it, upload a JPEG, PNG or PDF (or
      paste an https link), send to the test contact, expect the file plus text on the phone.
      (Schedule no longer refuses media templates since 7b-2, see the next test.)

- [ ] Media header in schedule and drip (7b-2): needs media_promo_test Active. On Templates pick it, add the
      file, fill {{1}}, Schedule for the test contact 3 minutes ahead, expect file plus text. On Sequences make
      a 1 step sequence with that template and a file, enroll the test contact, expect file plus text, and
      Edit shows the saved link. Also schedule a plain text template to confirm nothing else changed.

- [ ] Inbound button tap (7d): needs an approved template with a quick-reply button (create it in Meta, e.g. utility, body with one button named Yes please). Send it to the test contact, tap the button on the phone. Expect Chats to show a customer message Yes please and the assistant to answer (or, in human mode, a push and the owner forward). A drip with stop on reply stops. A button named Stop or Start changes consent like typing it. Also type a normal text message to confirm nothing else changed. Reply buttons and lists can now be sent from the free-form card (9a): see the 9a live test.

- [ ] Send rate (TICK_BUDGET): set the cron-job.org job to every 1 minute. With 6 or more opted-in test contacts, schedule one approved template to all of them for the same minute (the 10 minute duplicate guard stops repeats to one contact). Expect about 5 sent in the first minute and the rest in the next, none twice, no row left on sending in Recent scheduled. Failure pushes still come once per business per tick.

- [ ] Link button variable (7b-3): needs an approved template with a URL button like https://trybizmate.online/?r={{1}}
      (create it in Meta, add a sample value). On Templates it shows "2 variable(s)" if the body has one. Pick it,
      the last row is the link button value (use Fixed text, e.g. test1), send to the test contact, tap the button
      on the phone and check the opened link ends with test1. Then try Schedule and a sequence step the same way.

- [x] Bell Problems (alerts), verified live 2026-12-02: open the bell on any page. Any failed send of the last 7 days (see Recent sends on
      Templates) shows under "Problems" with a count and the Meta reason, newest first, and the badge counts them.
      Tap a row, it opens Templates (or Sequences). Clear problems empties the list and the badge on this device.
      To force a new one: opt in the fake contact Ben on Contacts, send an approved utility template to Ben only,
      wait a minute, reload: a row appears. Then set Ben back to Unknown.

- [x] Analytics (7c): open Templates page, Analytics card shows counts matching Recent sends; 7, 30 and 90 day
      pickers reload; a template with no sends in range is absent; per-day rows use Malawi time.

- [x] Analytics visuals: tiles show the same totals as the old text line; each template shows Sent, Delivered,
      Read, Replied bars (Failed bar only when failed > 0); the daily chart has one bar per calendar day,
      tapping a bar shows that day's numbers; 7, 30 and 90 day pickers redraw; works in dark mode.

- [x] Excel import: on Contacts, pick a small .xlsx (3 rows, your test contact with the phone typed as a number
      without the leading 0), Read file, check the phone column is detected, Import, confirm the contact shows the
      full number (265...) and no duplicate is created. Also try a .xls file (expect the refusal message) and a CSV.

- [x] Push notifications (v1), verified live 2026-12-03: Settings, Notifications card, Turn on (allow the prompt), Send test, expect "BizMate: A customer is waiting for you." in the phone's notification shelf within seconds. Tap it, expect the Chats page. Then put a test chat in human mode (Take over) and send a customer message, expect the push (and the owner WhatsApp forward as before). Turn off, Send test is gone and no push arrives.

- [x] Push for photos and voice notes, verified live 2026-12-03: with notifications on, send a photo (then a voice note) from the test customer number. Expect the push "A customer is waiting for you." plus the WhatsApp forward as before.

- [x] Push with the customer name, verified live 2026-12-03: Settings, Send test shows "Test notification. Push is working." (proves encryption). Then a customer message in a human chat shows "<name> is waiting for you.", a photo shows "<name> sent a photo." and a voice note "<name> sent a voice note.". Tapping opens that chat directly. If a push shows the old fixed text, encryption fell back to an empty push (check Worker logs for "encryption failed").

- [x] Push for failed sends, delivery failure path verified live 2026-12-03: with notifications on, opt in the fake contact Ben on Contacts, send an approved utility template to Ben only (Templates page), wait about a minute. Expect a push 'Template "<name>" could not be delivered. See Problems in the bell.' and the same row under Problems in the bell. Tapping the push opens Templates. Then set Ben back to Unknown. The scheduled send and sequence step pushes (failures before Meta, one push per business per tick, tags problem-sched and problem-seq) are covered by a mocked code test only.

- [x] Retry for stuck "sending", verified live 2026-12-03: SQL attempts columns must exist first. Schedule a send to the test contact 3 minutes ahead (Templates, Schedule), note its id from Recent scheduled (or run: python ~/sql.py "SELECT id, status FROM scheduled_sends ORDER BY created_at DESC LIMIT 3"). Before it runs, fake a dead Worker: python ~/sql.py "UPDATE scheduled_sends SET status = 'sending', processed_at = now() - interval '20 minutes' WHERE id = '<id>'". Within 5 minutes the tick requeues it and sends it: expect the message on the phone, status sent, detail starting "Step"/"Accepted". Nothing is sent twice. The other outcomes (sent already accepted, pending, failed, 3 attempts, sequences) are covered by a pglite code test only.

- [~] Wrangler 4 and rate limits: after the deploy, Cloudflare, Workers, bizmate, Settings, Bindings must list RL_API, RL_CUSTOMER and RL_LLM. The build log must show wrangler 4.170.0 and no Node error. Then send 9 messages in a minute from the test customer number: expect the assistant silent after the 8th. Normal use of the app must still work (RL_API is 120 requests a minute per user).
- [ ] Template create (8a): Templates page, Create a template. Try a bad name (capital letters) and a body starting with {{1}}, expect a clear message, nothing sent to Meta. Then create utility template create_test_1 with body "Hello {{1}}, your order is ready today.", example Ben, one quick reply button "Thanks". Expect "Sent to Meta as create_test_1 (PENDING...)" and it in the list as Pending, then Approved in Meta's review. Then make a marketing one with a link button https://trybizmate.online/?r={{1}} and full sample link https://trybizmate.online/?r=test1 (this is the link_promo_test replacement if that one is rejected).
- [ ] Template delete (8b): create a throwaway template (create_test_2), then tap Delete on its card, confirm. Expect it gone after the list reloads. Then schedule a send with an approved template for 30 minutes ahead and try to delete that template: expect "scheduled send(s) still use this template". Cancel the send and the delete works. Deleting only removes the one language shown.
- [ ] Template edit (8c): on a Pending or Approved test template (create_test_1) the Edit button shows once it is Approved (or Rejected or Paused). Tap Edit: the Create card switches to edit mode with the fields filled, name, category and language greyed out. Change the body text and Save: expect "Saved", then the list shows it Pending or Approved again after a minute. A media header template shows no Edit button but "Edit in Meta: Has a media header". Cancel edit empties the form. Meta may refuse a second edit within its own edit limits, the message is passed through. Add a variable while a scheduled send uses the template: expect the 409 message.
- [ ] Fix and resubmit (8d): needs a Rejected template (a deliberately wrong one, for example a Utility template with promo wording). The card button says Fix and resubmit, the form shows the rejection reason and the Category box is open. Change it to Marketing (and fix the text), save, expect it Pending again. On an Approved template the Category box is greyed out.
- [ ] Template preview (8e): Templates page, Create a template. Type a body with {{1}} and an example, the bubble shows the example in place of {{1}} (the {{1}} marker until you type one). Header shows bold, footer small, quick reply, link and call buttons show as rows, counters change as you type. Tap Edit on a template: the bubble fills in. Dark mode looks fine.
- [ ] Media header create (8f): Templates page, Create a template. Pick a small JPEG or PNG in the media box: expect "Image sample ready" and the picture in the bubble, the text header box greys out. Fill name (media_test_1), body and Send to Meta: expect Sent to Meta as media_test_1 (PENDING). Then Approved in the list, and it shows as an Image header template. Try a PDF and an MP4 the same way. A WebP or a file over the size cap is refused with a clear message. If it says it cannot find the app id, set META_APP_ID (Meta app dashboard, App settings, Basic) as a Worker var and redeploy. Tap Edit on a text template: the media box is greyed out. Note: after approval, run the media header send tests (7b-1, 7b-2) with this template.
- [ ] Media header edit (8g): needs an Approved template with an image header (media_test_1 from 8f). Tap Edit: the media box opens for images only, the text header box is greyed, the bubble shows "Image header (pick a new sample to save)". Save without a file: expect "Pick a new sample image for the header first". Pick a PDF: refused before upload. Pick a JPEG or PNG, change the body, Save: expect "Saved", then Pending or Approved again after a minute. Same for a PDF template with a PDF. If Meta refuses a second edit inside its edit limits the message is passed through.
- [ ] Send fairness (regression only, no SQL): schedule a send to the test contact 3 minutes ahead and enroll the test contact in a 2 step sequence. Both still go out as before (scheduled send sent, drip step 1 then step 2). The round-robin across several businesses is covered by a pglite code test only (needs more than one business with due rows).

- [ ] Free-form message (9a): needs a test contact opted in who messaged you in the last 24 hours (send "hi" from the phone first). Templates page, select that contact in Send a template, then "Send a message without a template". 1) Reply buttons: text "Hello {{name}}", buttons Yes and No, fallback "there". Expect the message with two buttons on the phone. Tap Yes: Chats shows a customer message Yes and the assistant answers (or human mode push), and in Recent sends the "(free) reply buttons" row becomes replied at once (exact match). 2) List: button "See options", items "Tea | hot" and "Coffee": the list opens on the phone, tapping an item behaves like typing its title. 3) Link button with an https link. 4) Image (upload a JPEG), video (upload an MP4 under 16 MB) and a PDF document with a caption. 5) Select Ben, whose last message is older than 24 hours, and send: expect "Outside the 24 hour window" and nothing delivered. 6) A contact who is not opted in is skipped. 7) Send the same type to the same contact twice within 10 minutes: the second says it was already sent.
- [ ] Engagement report (9b): Templates page, Engagement report. After the 9a test it shows the test contact as replied. Tiles match Analytics for the same range. By segment shows your saved segments with members and response rate; By tag lists tags. The filter and search narrow By contact. Download contacts CSV opens in Excel or Sheets with the right columns and Malawi times, a name starting with = shows as text, not a formula. Download all sends CSV has one row per send including the "(free) ..." rows and Meta errors.
- [ ] Exact reply (9c): send a template with a quick-reply button to the test contact, tap the button: its send row shows replied. Send another message to the same contact, answer the OLDER template with a swipe-reply: only the older row is marked.
- [ ] Bigger audiences (9d): import or tag 150 fake opted-in contacts (numbers you do not own will fail at Meta, so use a throw-away approved utility template and a short delay, or just schedule far ahead and cancel). Select all shown: expect 150 selected. Send now: expect the "limited to 100" message. Schedule: expect "Scheduled 150 message(s)" with "about 30 minutes", then Cancel the batch. Sequences: enroll 150 contacts, check Contacts count, then Stop.
- [ ] Video upload (9e): Templates, Send a template with a video-header template (or the free-form card, type Video): pick an MP4 under 16 MB, expect Uploaded. A 20 MB MP4 and a MOV are refused with a clear message.

## Known issues and limits
- Consent keywords match the WHOLE message or tapped button text exactly (case and punctuation ignored). Out: stop, stop all, stopall, unsubscribe, opt out, optout, stop promotions, stop promotion, stop marketing, stop messages. In: start, subscribe, opt in, optin, start promotions. Any other wording (for example Stop sending me this) is NOT a keyword. List is OPT_OUT_WORDS / OPT_IN_WORDS in inboundMessage.js.
- Meta review pending, submitted 2 Dec: media_promo_test (22:13) and link_promo_test (23:30, Marketing, body "Hello {{1}}, here is the link to our test offer.", URL button https://trybizmate.online/?r={{1}}). Needed for the 7b live tests.
- Bell Problems: a delivery failure that Meta reports after you tapped Clear for an older send stays hidden (the row keeps its send time). Clearing is per device.
- public/js/csv.js is unused: contacts.js has its own inline copy of the CSV code.
- Stuck "sending" rows (older than 15 minutes) are settled every tick by lib/recover.js: nothing sent yet gets requeued (3 claims max), a send that Meta accepted is marked sent, an unknown outcome (pending) is marked failed and NOT resent, so no double messages. Costs one extra DB query per tick.
- Send speed: Workers Free allows 50 subrequests per request and one send uses about 6, so TICK_BUDGET must stay 5 there. Speed comes from the pinger interval (cron-job.org, every 1 minute = 5 per minute, about 300 an hour). On Workers Paid (10,000 subrequests) set TICK_BUDGET higher in wrangler.toml, for example 40. Meta limits still apply (unverified: 250 business-initiated conversations a day).
- The per-tick send budget (5) is still shared across tenants, but rows are now claimed round-robin per business (each business's oldest due row first, then the second, and so on). Scheduled sends still use the budget before drip steps, so a long scheduled queue can delay drips (no reserved slot).
- Seen once: customer chat got the bot fallback "Sorry, I'm having trouble
  right now". Cause not investigated.
- Templates page search placeholder is cut off on a small phone.
- No marketing template exists yet (only utility). hello_world cannot be sent
  from the test number (error 131058).
- Actual Meta charges for utility sends not checked (card only shows billed).
- Failure pushes: one per business per scheduler tick (scheduled sends, sequence steps) and one per late Meta delivery failure. Same kind replaces the previous notification on the device (tag). A manual send that fails shows on screen and is not pushed.
- The Worker has an unused scheduled() handler.

- Free-form messages (9a) only reach contacts inside the 24 hour window and cannot be scheduled or put in a sequence. Only text headers on reply buttons, list and link button messages (no media header). Interactive messages use one list section ("Options"). The list is 10 items maximum.
- Bulk speed is still the Workers Free limit: TICK_BUDGET 5 sends per pinger call. 1000 contacts take about 3.5 hours. Raise TICK_BUDGET on Workers Paid.
- "Replied" is exact only for button taps and swipe-replies. A plain typed message still marks the contact's latest send from the last 3 days.
- Engagement report is capped at 5000 contacts and 10000 sends per CSV, and covers 7, 30 or 90 days.
- db/schema.sql is rebuilt from the code, not dumped from the live database: tables that live only in Neon and never reached the code are not in it.

## Pending, not started
- Decide how shared tenants get a catalogue at all (one catalogue per WhatsApp account, not checked whether per number; see docs/catalogue-guide.md). Today they use the CSV and the operator uploads it.
- Set the cron-job.org pinger to every 1 minute (was 5). Safe: claims cannot overlap. Do this after the send rate patch is deployed. Operator task (dashboard only, not done yet).
- Check the deploy in Cloudflare (operator task): build log shows wrangler 4.170.0 with no errors; Settings, Bindings lists RL_API, RL_CUSTOMER, RL_LLM; Variables shows TICK_BUDGET = 5.
- Review whether RL_CUSTOMER (8 per minute per customer number) can cut off a real customer who sends several photos or voice notes in a row. It silently drops them past 8. Consider a higher limit or not dropping media.
- Meta business verification (add business address, currently unverified, 250
  business-initiated conversation limit) Verification also lifts the 2 number cap on shared mode.
- Renew the domain trybizmate.online (around Nov 2027) and the card on the
  WhatsApp account (expires 4/2027).
- Automate DB backups to Drive (Termux cron 02:00, ~/backup.log).
- Real push notifications: deployed with an encrypted payload (RFC 8291, customer name, tap opens that chat), see the live tests. Failure pushes for scheduled sends, sequences and late delivery failures added 2026-12-03.
- Failure alerts: Worker exceptions that are not stored in the DB are still not covered (see Problems in the bell below). cron-job.org failure emails are on (done 2026-12-03).
- Sequence-level pause.

## Skipped on purpose
- Duplicate-send guard for media sends, rate limiting on uploads, in-app admin
  page.

## Change log (newest first)
- 2026-12-03: C4 follow-up reminders built. Tested: the real Worker code against a real Postgres engine (PGlite, stubbed fetch, push replaced by a recorder), 28 cases (time checks, add and list, other business blocked, due list, the tick claims once and groups pushes per business, 5 per tick, a failing push does not break the tick, done and cancel, 20 open cap, removed with the chat); the chat card and the Conversations page card in jsdom (14 cases, notes shown as text, quick buttons, local time to ISO); the filter tests again; the Worker entry and drip.js load with their packages. Not tested: the live Worker and Neon, the real push on a phone, the table does not exist until the SQL is run. Push only arrives if push is switched on for this device and the cron-job.org pinger is running. C3 not yet verified by the owner (said he will test later). Next in the queue: C11 video and documents in chat, then C5.
- 2026-12-03: C3 internal notes built. Tested: the real Worker code against a real Postgres engine (PGlite, stubbed fetch), 15 cases (add, blank lines squeezed, newest first, empty and too long, another business cannot list, add or delete, delete through the wrong chat, 200 cap, notes removed with the chat); the notes block of the page in jsdom (loads once, shown as text not HTML, add, empty blocked, delete), 5 cases. Not tested: the live Worker and Neon, a real phone; the table does not exist until the SQL is run. C2 marked verified by the owner. Next in the queue: C4 follow-up reminders.
- 2026-12-03: C2 saved replies built. Tested: the real Worker code against a real Postgres engine (PGlite) with a stubbed fetch, 19 cases (create, list sorted, duplicate titles, empty and too long, update, rename, another business cannot read, change or delete, bad id, 100 cap, odd characters); placeholder fill, the picker (loads once, fills, appends, resets) and the manage page (add, edit, delete, html shown as text) in jsdom. Not tested: the live Worker and Neon, a real phone, the table does not exist until the SQL is run. C1 marked verified by the owner. Next in the queue: C3 internal notes.
- 2026-12-03: C1 conversation search and filters. New lib/conversationSearch.js (filter parsing and one joined SQL query, replaces one query per customer, which could hit the 50 subrequest limit on Workers Free above about 50 chats), listConversations uses it, conversations.html and conversations.js?v=3 get the search box and filters. Tested: 15 SQL cases on a real Postgres engine (PGlite: filters, number formats, % and _ taken literally, an injection string, other business excluded, 500 cap logic) and 13 page cases in jsdom with a stubbed API (debounce, stale response ignored, clear, counts). Not tested: the live Worker and Neon, a real phone. Message text search is a plain ILIKE scan of the business's messages: fine at this size, add a trigram index if it gets slow.
- 2026-12-03: shared inbox and team management planned (Build plan C above). Checked the code, queued C1 to C11, nothing built. Next: C1 search and filters.
- 2026-12-03: catalogue Sync blocked for shared numbers. New lib/catalogGuard.js (syncBlock: a number counts as shared when isAllowedPhoneNumberId is true), called first in syncCatalog in routes/catalog.js, refuses with 403 and a message pointing to the CSV download. Own Meta app tenants unaffected. Includes the operator's own business if it runs on a shared number: it uses the CSV route. The guard logic was tested with 6 cases in Node; the full route was not run. No UI or DB change. Shop icon on a customer phone still not shown (owner, 2026-12-03). Guide updated.
- 2026-12-03: catalogue connection guide written (docs/catalogue-guide.md, no code change): own Meta app tenants do the Meta steps themselves, shared tenants send the CSV to the operator. Live on the owner's own account: Commerce Manager data feed from the BizMate CSV worked (2 items added, Eligible; the other products lack a price or https photo), catalogue then connected in WhatsApp Manager (Account tools, Catalog; search by name, the ID search found nothing) to the real number after disconnecting it from the test account (Meta allows one WhatsApp account per catalogue), catalogue icon switched on. Not yet confirmed: the shop icon showing on a customer phone. Sync button still untested with a system user token. Risk found reading the code (not tested): for shared numbers the Sync button sends with the operator's Worker-wide token and the catalogue ID is typed by the tenant, so a shared tenant who knows the operator's catalogue ID could push products into it. Keep shared tenants on the CSV route until sync is blocked for shared numbers.
- 2026-12-03: close the campaign gaps (9a to 9f): free-form messages (image, video, document, reply buttons, list, link button, 24 hour window), engagement report with CSV export, exact reply tracking by context id, schedule and enroll up to 1000, MP4 upload, completed db/schema.sql. New files: routes/freeSend.js, routes/engagementReport.js, lib/freeMessage.js, lib/segmentMatch.js, public/js/free-send.js, public/js/report.js. No DB change needed on the live database (schema.sql only documents what exists). Worker and front end. Tested against an in-memory Postgres with Meta stubbed; not verified live.
- 2026-12-03: edit media header templates (8g): editInfoOf returns headerMedia, checkEditMedia in templateEdit.js, media box in edit mode with the format locked (template-create.js ?v=6). No DB change. Not verified live.
- 2026-12-03: media header on template create (8f): new routes/templateMedia.js (POST /api/templates/media-sample, Meta resumable upload, optional META_APP_ID), headerMedia in buildTemplatePayload (templateCreate.js), media file box and preview in the Create card (template-create.js ?v=5, templates.html). Worker and front end, no DB change. Not verified live (the Meta upload calls are covered by a mocked test only).
- 2026-12-03: template preview (8e): renderPreview in template-create.js, preview box and bubble styles in templates.html (template-create.js ?v bumped). Front end only. Not verified live.
- 2026-12-03: fix and resubmit (8d): templateEdit.js accepts a category change for non-approved templates, postEdit sends it, Rejected cards say Fix and resubmit and show the reason, category unlocked in edit mode for non-approved (templates.js and template-create.js versions bumped). No DB change. Not verified live.
- 2026-12-03: template edit (8c): new routes/templateEdit.js, route /api/templates/edit, editable and edit fields on each listed template (editInfoOf in routes/templates.js), Edit button and edit mode in the Create card (template-create.js ?v=2, templates.js bumped). No DB change. Not verified live.
- 2026-12-03: template delete (8b): new routes/templateDelete.js, route /api/templates/delete, Delete button on the Templates page (templates.js ?v=8), template id added to the list. No DB change. Not verified live.
- 2026-12-03: open tests (rate limits 9 in a minute, send rate with 6+ contacts, media header, link button, inbound tap, Stop promotions) wait on Meta template approval and are for the operator to run. Docs only.
- 2026-12-03: template create (8a): new routes/templateCreate.js (buildTemplatePayload validates, postTemplate calls Meta), verifyWaba added to routes/templates.js, route /api/templates/create, Create card and public/js/template-create.js on the Templates page. No DB change. Not verified live.
- 2026-12-03: send rate: TICK_BUDGET var (wrangler.toml, default 5 so nothing changes on Free), chunked claims of 5 with a 20 s deadline in scheduler.js and drip.js, one failure push per business per tick kept. Pinger to every 1 minute is the Free-plan speedup. Not verified live.
- 2026-12-03: consent keywords extended (a tapped Stop promotions button now opts the customer out). Exact match only, Worker only, no DB change. Not verified live.
- 2026-12-03: inbound button and list taps (7d): new worker/src/lib/inboundText.js, used in whatsappWebhook.js instead of the text-only check. Worker only. Not verified live (needs a template with a quick-reply button).
- 2026-12-03: connection modes doc: shared mode is interim until the operator's Meta business is verified (2 number cap and 250 conversation limit while unverified). Docs only.
- 2026-12-03: documented the two ways tenants connect WhatsApp (shared operator account, now capped at 2 numbers, vs own Meta app) and the undocumented ALLOWED_PHONE_NUMBER_IDS var. Docs only.
- 2026-12-03: upgraded wrangler to ~4.170.0 (worker/package.json), added worker/.node-version (22, wrangler 4 needs Node 22.12+). Wrangler 3 ignored [[ratelimits]], so RL_API (120/min per user), RL_CUSTOMER (8/min per customer number, over it the assistant stays silent and photos or voice notes are dropped) and RL_LLM (30/min per business) were probably never live. Wrangler 4 turns them on. Code fails open if a binding is missing. Bundle size unchanged (217 KiB). The traces setting is now honored; issue_detection still warns, harmless. If the build fails on Node, the live Worker is untouched.
- 2026-12-03: per-business send fairness: CLAIM_SQL in scheduler.js and the drip claim in drip.js rank due rows per business with row_number() and take rn = 1 of every business first. No DB change. Retry for stuck "sending" verified live.
- 2026-12-03: retry for stuck "sending": new worker/src/lib/recover.js (recoverStuck, runs first in runDueWork), attempts counted at claim time, afterAccepted shared in drip.js. SQL run first: ALTER TABLE scheduled_sends ADD COLUMN IF NOT EXISTS attempts integer NOT NULL DEFAULT 0; ALTER TABLE drip_enrollments ADD COLUMN IF NOT EXISTS attempts integer NOT NULL DEFAULT 0;
- 2026-12-03: failed send push verified live (delivery failure path); wording shortened to 'Template "<name>" could not be delivered. See Problems in the bell.'
- 2026-12-03: push for failed sends: pushProblem, noteFailure and pushFailures in webpush.js (one push per business per tick for failed scheduled sends and sequence steps, one push per late Meta delivery failure in recordTemplateStatus), buildMessage takes tag and url. Worker only, no DB change, no page script change. Push with the customer name verified live. Housekeeping done: Ben back to Unknown, cron-job.org failure emails on, inactive scheduler copy job deleted.
- 2026-12-03: push with the customer name: RFC 8291 encrypted payload in webpush.js (encryptPayload, falls back to an empty push on error), per chat Topic and tag, notification opens conversation.html?id=..., sw.js parses the JSON payload. Test route sends a text push.
- 2026-12-03: push for inbound photos and voice notes (pushToBusiness in inboundMedia.js before the owner forward).
- 2026-12-03: notification small icon: public/icons/badge-96.png (white chat bubble on transparent) used as the push badge in sw.js. Push v1 verified live.
- 2026-12-03: fix: the Settings page never started Firebase (error app/no-app on Turn on, and the bell showed nothing there). push-ui.js now initializes it (push-ui.js ?v=2).
- 2026-12-03: push notifications v1: table push_subscriptions (SQL run first), secrets VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT, worker/src/lib/webpush.js, routes GET /api/push/key, POST /api/push/subscribe, /unsubscribe, /test, push before the owner forward in whatsappWebhook.js, push and notificationclick handlers in sw.js, Notifications card on Settings (push-ui.js ?v=1). Empty payload for now.
- 2026-12-03: bell shows "No problems in the last 7 days." or "Problems could not load: <reason>" instead of staying silent; bell.js ?v=2 on all 12 pages (the service worker serves stale scripts once after a deploy).
- 2026-12-02: failure alerts in the bell (GET /api/alerts built from template_sends, scheduled_sends and drip_enrollments, Problems section with Clear in bell.js). No DB change.
- 2026-12-02: link button variable support (7b-3): worker shape adds buttonVars and totalVars, send adds the button component, forms show one extra row per link variable (templates.js ?v=7, sequences.js ?v=5).
- 2026-12-02: media header in scheduled sends and drip steps (7b-2). SQL run first: ALTER TABLE scheduled_sends ADD COLUMN IF NOT EXISTS header_media jsonb; ALTER TABLE drip_steps ADD COLUMN IF NOT EXISTS header_media jsonb; (templates.js ?v=6, schedule.js ?v=2, sequences.js ?v=4).
- 2026-12-02: Excel import verified live (one contact for the 3 number formats, .xls refusal, CSV ok).
- 2026-12-02: Excel (.xlsx) import on the Contacts page (xlsx-reader.js, contacts.js ?v=3).
- 2026-12-02: analytics (7c) and its visuals verified live.
- 2026-12-02: analytics visuals: stat tiles, per-template funnel bars, daily bar chart with tap detail (analytics.js ?v=2).
- 2026-12-02: template analytics (7c): GET /api/templates/analytics and Analytics card on the Templates page. template_sends DDL added to db/schema.sql.
- 2026-12-02: media header support on manual template sends (7b-1).
- 2026-12-02: owner relay now tracks the owner's 24h window and sends the template when it is closed.
- 2026-12-02: post-refactor re-tests (manual send, scheduled Cancel, multi-contact batch) passed.
- 2026-12-02: marked drip, stop on reply, Stop N waiting, edit/delete sequence and saved segments as verified live.
- 2026-12-02: added MEMORY.md.
- 2026-12-03: keyword auto-replies (B2). Table keyword_rules (run the new block at the end of db/schema.sql in Neon first). Worker: lib/keywordReply.js (matcher), routes/keywordRules.js (CRUD at /api/keyword-rules), hook in lib/inboundMessage.js after the human check and before the LLM (fixed reply, no LLM, optional handoff, hit counter). Dashboard page public/pages/keywords.html (Auto-replies in the nav). Exact rules beat contains rules, then longest keyword wins. Not verified live.
- 2026-12-03: keyword_rules table created in Neon (3 statements run, all OK). Keyword auto-replies pushed (966458d). Still to verify live: add a rule on Auto-replies, simulate a matching message.
- 2026-12-03: keyword auto-replies verified working by the owner. Flows (B8/B9, info collection with branching) built: SQL (one statement per sql.py call) = tables flows, flow_sessions and column customers.collected, see the Conversation flows block at the end of db/schema.sql. Worker: lib/flowEngine.js (start on trigger keyword, ask steps, validate text/number/choice, branch on choice, 24h session expiry, 50 step loop guard, cancel word), routes/flows.js (CRUD /api/flows), hook in lib/inboundMessage.js before keyword rules, owner push + WhatsApp relay on completion in routes/whatsappWebhook.js. Choices are sent as a numbered text list (no interactive buttons yet). Answers saved to customers.collected and shown on the conversation page. Dashboard page flows.html. Not verified live.
- 2026-12-03: flows verified working by the owner (simulate tool). Appointment booking built. SQL (one statement per sql.py call): tables booking_settings, appointments, booking_sessions (block at the end of db/schema.sql). Worker: lib/booking.js (pure slot and time zone helpers, tested), lib/bookingEngine.js (chat: keyword, service from enabled products of type service, day, time, creates pending appointment; CANCEL word; 24h expiry; re-checks the slot), routes/appointments.js (/api/booking-settings, /api/appointments, PATCH status confirmed/declined/cancelled sends the customer a free-form WhatsApp, which only works inside the 24h window), hook in lib/inboundMessage.js before flows, owner push + relay on a new request in routes/whatsappWebhook.js. Page appointments.html. Bookings are off until the owner ticks Accept bookings. No reminders yet (they need an approved template). Not verified live.
- 2026-12-03: appointment booking verified working by the owner. Lead qualification built on flows. SQL (one statement per call, see the Lead qualification block at the end of db/schema.sql): flows.hot_threshold, flow_sessions.score, customers.lead_score/lead_status/lead_flow/lead_at. Choice steps carry points (step.scores), number steps add points above a minimum (score_min, score_points). Finished flow: hot if score >= hot_threshold, warm if >= half, else cold (0 = scoring off). lib/flowEngine.js (pointsFor, leadStatus), routes/leads.js (GET /api/leads), owner alert says HOT LEAD, page leads.html, lead shown on the conversation page. Not verified live.
- 2026-12-03: lead qualification verified working by the owner. Translation and reply help built, no SQL needed. routes/assist.js: POST /api/conversations/:id/assist with action translate (one customer message, default English), suggest (draft a reply from business data in the customer's language, [ADD DETAIL] where a fact is missing), rewrite (polish, shorter, friendlier, formal), translate_out (owner's draft into the customer's language). Per business RL_LLM rate limit. Conversation page: Translate link under customer messages, assist buttons above the reply box (shown in human mode only). On demand only, never automatic, so no AI cost unless the owner taps. Not verified live.
- 2026-12-03: translation and reply help verified working by the owner. Product recommendations built, no SQL needed. Assistant prompt rule 8 (recommend 1 to 3 available items, ask a question if the need is unclear, never unlisted or unavailable items); the model returns recommend: [exact names] (lib/assistantReply.js cleans it, max 3). lib/inboundMessage.js matches names to enabled available products with an https image (max 2), stores each as an assistant image message (caption = name and price) and returns recommendedMedia; routes/whatsappWebhook.js sends them after the text reply (sendWhatsAppMedia). Simulate tool and Test Chat do not send photos. Not verified live.
- 2026-12-03: recommendations: the text part works live. Photos did not send on the first test. Fix: product matching is now loose (model name contained in product name or the reverse, or the product name appears in the reply). Only JPEG and PNG product photos are sent (WhatsApp rejects WebP); a WebP product photo is skipped silently, re-upload it as JPG or PNG. Not verified live.
- 2026-12-03: product photo recommendations verified working by the owner. Website import built. SQL (one statement): alter table knowledge_items add column if not exists source_url text. lib/webPage.js (public http(s) URLs only, no IPs or internal hosts, 8s timeout, 1.5MB cap, HTML to text), routes/knowledgeImport.js (POST /api/knowledge/import-url: fetches the page, the AI condenses it to notes, nothing saved), lib/llm.js now takes maxTokens. Knowledge page: Import from a website card, owner reviews and edits the notes, then saves them as an instruction with source_url. Pages that need JavaScript to load return an error. PDF and catalogue import not built yet. Not verified live.
- 2026-12-03: website import pushed and SQL run (ecb32da). Intent detection built. SQL (one statement): alter table conversations add column if not exists intent text. No extra AI call: the assistant reply JSON now carries intent (sales, support, complaint, booking, other), cleaned in lib/assistantReply.js, stored on conversations.intent by lib/inboundMessage.js (booking chats are tagged booking). A chat that turns into a complaint triggers a push, plus a WhatsApp relay to the owner when it is not already handed to a person (routes/whatsappWebhook.js). Conversations page: intent badge and filter. Routing to specific staff is not built (no staff accounts exist). PDF and catalogue import still not built. Not verified live.
- 2026-12-03: intent detection pushed and SQL run by the owner (verify the complaint alert live). PDF and catalogue import built, no SQL needed. public/js/fileText.js reads PDF (pdf.js 3.11.174 from cdnjs, first 40 pages), CSV or TXT in the browser, 10 MB max; scanned PDFs have no text and are rejected. Server: POST /api/knowledge/import-text (same condense step as website import, owner reviews then saves as an instruction) and POST /api/products/extract (routes/catalogue.js: AI lists up to 40 products from catalogue text, cleaned by cleanItems, nothing saved until the owner ticks and taps Add selected; items already in the list are unticked). Excel must be saved as CSV first. Not verified live.
- 2026-12-03: PDF and catalogue import pushed (verify live). WhatsApp catalogue sync built. SQL (one statement): create table catalog_settings (block at the end of db/schema.sql). lib/catalogItems.js (products to Meta items: needs price and https photo, link = website_url, brand, availability in stock/out of stock, price like 45000.00 MWK; CSV and items_batch entry builders), routes/catalog.js: /api/catalog-settings, POST /api/catalog/export (CSV for manual upload in Commerce Manager, needs no token permission), POST /api/catalog/sync (items_batch with item_type PRODUCT_ITEM and allow_upsert, uses the access token saved on the WhatsApp page, batches of 500, id = BizMate product id), POST /api/catalog/visibility (whatsapp_commerce_settings is_catalog_visible). UI: Catalogue card on the WhatsApp page. The token needs catalogue management permission (error code 200 from Meta means it lacks it). Disabled or deleted products are not removed from Meta by sync; delete them in Commerce Manager. The owner had already uploaded a manual CSV feed (bizmate-meta-catalog.csv, 20 items) from elsewhere: if its ids differ from BizMate product ids, syncing creates duplicates. Not verified live.
