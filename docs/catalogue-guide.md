# WhatsApp catalogue guide

How to show a business's products in the catalogue on its WhatsApp profile.
Written from the code and from the first live setup on 2026-12-03. Steps in
Meta's screens are from that session and may move around.

## The basics (both tenant types)

- The catalogue lives in Meta (Commerce Manager). BizMate only feeds it.
- A product goes to Meta only if it is turned on, has a price above 0 and an
  https photo. Others are skipped, and the card tells you how many.
- Every item links to the business website (https). Save it on the card first.
- One catalogue can be linked to ONE WhatsApp Business Account. Meta refuses
  a second link ("Product Catalog Already Linked").
- The catalogue and the WhatsApp account must be in the same Meta business
  portfolio, or the catalogue will not show in the picker.

## Which type is the tenant?

- **Own Meta app** (default). The tenant has their own Meta app, number and
  token on the WhatsApp page. They do all the Meta steps themselves.
- **Shared** (interim). The number belongs to the operator's WhatsApp account
  and uses the operator's token. The OPERATOR does the Meta steps.

## A. Own Meta app tenant

### 1. Prepare in BizMate
1. Products page: each product needs a price and a photo.
2. WhatsApp page, Catalogue card: type the website (https://...) and an
   optional brand, tap Save.

### 2. Create the catalogue
1. Open business.facebook.com/commerce (Desktop site on a phone).
2. Make sure the business portfolio is the one that owns the WhatsApp
   account. Create a catalogue (type: Ecommerce).
3. Copy its ID (Catalog > Settings). Paste it on the BizMate card, Save.

### 3. Put the products in (pick one route)

**Route 1: CSV by hand (works, no token needed)**
1. BizMate WhatsApp page: "Download catalogue file (CSV)".
2. Commerce Manager > Catalog > Data sources > Add items > Data File > Next.
3. Choose "Upload from your computer", pick the CSV, Next.
4. Data sources shows "Updated or added: N". Catalog > Products lists them as
   Eligible.
5. After you change products, download a new CSV and upload it again.
6. If an old manual feed exists with different ids, delete it first or you
   will get duplicates.

**Route 2: Sync button (own Meta app tenants only, needs a system user token)**
1. Business Settings > Users > System users: add or pick a system user.
2. Add assets > Catalogs: give it the catalogue with full control.
3. Generate a token with: catalog_management, whatsapp_business_management,
   whatsapp_business_messaging.
4. Paste it on the BizMate WhatsApp page (access token field), Save.
5. Tap "Sync products to WhatsApp catalogue". The card shows how many were
   sent and any Meta rejections.
6. Sync adds and updates only. Deleted or turned off products stay in Meta.
   Remove them in Commerce Manager (Catalog > Products).

### 4. Connect it to the WhatsApp number
1. Open business.facebook.com/wa/manage/home.
2. Top right dropdown: pick the WhatsApp account that holds the number.
3. Account tools > Catalog > Choose a Catalog > pick it > Connect Catalog.
   Search by NAME if the ID finds nothing (the ID search failed for us, the
   name worked).
4. Switch on "Show catalog icon in chat header".
5. If Meta says it is already linked: switch to the other WhatsApp account,
   Account tools > Catalog > Disconnect, then connect again here.

### 5. Check
From another phone, open a chat with the business number. The shop icon should
show in the chat header and list the products. It can take a few minutes. A
test number (+1 555...) only shows it to test chats.

## B. Shared tenant (operator's WhatsApp account)

The tenant cannot do the Meta steps, because the number is not in their Meta
account. So:

1. Tenant: fills the website and brand on the Catalogue card, adds prices and
   photos to products, downloads the CSV and sends it to the operator.
2. Operator: creates (or reuses) a catalogue in the operator's portfolio,
   uploads the tenant's CSV (A.3 Route 1), then connects it to the WhatsApp
   account that holds the tenant's number (A.4).
3. Catalogue links per WhatsApp Business Account. If two shared tenants have
   numbers in the same account, they would show the SAME catalogue and mix
   products. Check which account each number sits in. Not verified whether
   Meta allows a different catalogue per number inside one account.

The Sync button is blocked on shared numbers (refused by the Worker with a
message pointing to the CSV). Reason: for shared numbers it would send with the
operator's Worker-wide token while the tenant types the catalogue ID, so a tenant
who knew the operator's catalogue ID could push products into it. This also
means the operator's own business, if it runs on a shared number, uses the CSV
route too. Sync is for own Meta app tenants only.

## Troubleshooting

| What you see | Cause and fix |
|---|---|
| Sync: "Meta said no ... object does not exist, cannot be loaded due to missing permissions" | The saved token cannot see the catalogue. Use Route 1, or make a system user token with the catalogue assigned (Route 2). |
| Sync: Meta rejected the token | Token expired. Save a new one. |
| "No catalogs found" in Connect a Catalog | Search by name. Check the portfolio and the WhatsApp account in the top right dropdown. |
| "Product Catalog Already Linked" | Disconnect it from the other WhatsApp account first (A.4 step 5). |
| Fewer items than products | Skipped: turned off, no price or no https photo. |
| Duplicates | An older feed with different ids. Delete that feed. |
| Icon not on the profile | Switch on "Show catalog icon in chat header". Wait a few minutes. Test from another phone. |
