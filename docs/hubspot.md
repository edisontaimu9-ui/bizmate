# HubSpot (one way, BizMate to HubSpot)

Settings, HubSpot card (owner only).

## Connect
1. In HubSpot: Development, Keys, Service keys, Create service key (also found under Settings, Integrations, Service Keys). Needs a super admin or Developer Tools access. Older private app tokens still work.
2. Scopes: `crm.objects.contacts.read` and `crm.objects.contacts.write`.
3. Open the key, copy it, paste it in the HubSpot card in BizMate, tap Connect.

The key is checked with HubSpot, then stored encrypted. BizMate never shows it again. Disconnect removes it. Contacts already in HubSpot stay.

## What is sent
- A new or changed BizMate customer with a phone number becomes a HubSpot contact: BizMate looks for a HubSpot contact with the same phone (written as `+265...`), links it, or creates one.
- When an order is paid, a note "BizMate order #N paid: MWK ..." is added to that contact.
- Everything goes out from the 5 minute tick, a few items per run, with retries (10 minutes, 30 minutes, 2 hours, 6 hours, 1 day).

## Who owns what
HubSpot owns what it already holds. BizMate only fills a blank first name, last name or phone and never overwrites. The phone and opt in always belong to BizMate. The link is saved as the `hubspot` entry in the customer's `external_ids` (API).

## Not included
Nothing comes back from HubSpot to BizMate. No deals, companies, tags, opt in or custom properties. A HubSpot contact whose phone is stored in another format (for example `0881234567` instead of `+265881234567`) is not found, so a second contact is created.

## Problems
The card shows the last problem. A refused token stops syncing until you connect again with a new token.
