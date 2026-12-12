# BizMate and Google Sheets (no OAuth, Apps Script recipe)

Two small scripts, both run in your own Google account. Nothing is shared with BizMate except what you paste below.
Needs the Growth or Business plan (webhooks and API).

## Part 1: new orders and customers into a sheet

Rows land in the tabs `Orders` (one row per order, updated when the status or payment changes) and `Customers`.
BizMate sends events within about 5 minutes, not instantly.

1. Make a new Google Sheet. Extensions, Apps Script. Delete the sample code and paste the script below. Save.
2. Project Settings (gear), Script properties, Add script property: name `K`, value a long random text you make up (letters and digits, 20 or more). Save.
3. Deploy, New deployment, type Web app. Execute as: Me. Who has access: Anyone. Deploy, allow access, copy the Web app URL (ends in `/exec`).
4. In BizMate, Settings, Developer (webhooks): paste the URL, then add `?k=` and your secret at the end, like `https://script.google.com/macros/s/XXXX/exec?k=YOURSECRET`. Choose events `order.created`, `order.status_changed`, `order.paid`, `customer.created`. Add address. Keep the secret from BizMate's own `whsec_` box too, you do not need it here.
5. Tap Send test. The log shows delivered. A test writes no row.
6. Place a test order. Within 5 minutes a row appears in `Orders`.

If you change the script later, Deploy, Manage deployments, Edit (pencil), Version: New version, Deploy. Otherwise the old code keeps running.

```js
// BizMate webhook receiver. Script property K must match ?k= in the address BizMate calls.
var ORDER_HEAD = ["order_id", "order_no", "status", "payment_status", "payment_method", "total", "currency", "customer_name", "customer_phone", "channel", "created_at", "updated_at"];
var CUST_HEAD = ["customer_id", "phone", "name", "source", "created_at"];

function doPost(e) {
  var key = PropertiesService.getScriptProperties().getProperty("K");
  if (!key || !e || !e.parameter || e.parameter.k !== key) return out_("denied");
  var ev;
  try { ev = JSON.parse(e.postData.contents); } catch (err) { return out_("bad json"); }
  if (!ev || !ev.id || !ev.type) return out_("bad event");
  if (ev.type === "webhook.test") return out_("ok");
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var seen = sheet_("_seen", ["event_id", "type", "at"], []);
    if (seen.getRange("A:A").createTextFinder(ev.id).matchEntireCell(true).findNext()) return out_("repeat");
    var d = ev.data || {};
    if (ev.type.indexOf("order.") === 0) {
      upsert_(sheet_("Orders", ORDER_HEAD, [9]), d.id, [d.id, d.order_no, d.status, d.payment_status, d.payment_method, d.total, d.currency, d.customer_name, d.customer_phone, d.channel, d.created_at, ev.created_at]);
    } else if (ev.type === "customer.created") {
      upsert_(sheet_("Customers", CUST_HEAD, [2]), d.id, [d.id, d.phone, d.name, d.source, ev.created_at]);
    }
    seen.appendRow([ev.id, ev.type, new Date()]);
  } finally {
    lock.releaseLock();
  }
  return out_("ok");
}

function out_(t) { return ContentService.createTextOutput(t); }

// A cell starting with = + - @ would run as a formula, so it gets a leading '.
function safe_(v) {
  var s = v === null || v === undefined ? "" : String(v);
  return /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
}

// textCols: 1-based columns kept as text (phone numbers).
function sheet_(name, head, textCols) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(name);
  if (sh) return sh;
  sh = ss.insertSheet(name);
  if (head.length) { sh.appendRow(head); sh.setFrozenRows(1); }
  textCols.forEach(function (c) { sh.getRange(1, c, sh.getMaxRows(), 1).setNumberFormat("@"); });
  return sh;
}

function upsert_(sh, id, values) {
  var row = values.map(safe_);
  var hit = sh.getRange("A:A").createTextFinder(String(id)).matchEntireCell(true).findNext();
  if (hit && hit.getRow() > 1) sh.getRange(hit.getRow(), 1, 1, row.length).setValues([row]);
  else sh.appendRow(row);
}
```

Notes
- Apps Script cannot read request headers, so it cannot check `BizMate-Signature`. The secret in the address is what keeps strangers out. Anyone who has the full address can post fake rows, so keep it private. To change it: edit the script property `K`, then edit the address in BizMate (remove and add again).
- BizMate accepts the redirect that Apps Script answers with as delivered (only for addresses on `script.google.com`). It cannot see script errors. If rows stop arriving, open Apps Script, Executions.
- Events can arrive twice; the `_seen` tab makes the script ignore repeats. Do not delete that tab.
- Phone numbers are full numbers and are kept as text. Treat the sheet like your customer list: only share it with people who may see phones.

## Part 2: customers from a sheet into BizMate

Add or update customers from a tab named `Send to BizMate` with the header row `phone, name, tags, opt_in, result`.
`tags` is comma separated. Put `yes` in `opt_in` only when the customer agreed to messages from you. Leave `result` empty.

1. In BizMate, Settings, Developer: create a key with the write scope. Copy it once.
2. In the same Apps Script project: Project Settings, Script properties, add `BIZMATE_KEY` with that key.
3. Paste the script below (same file or a new one). Run `sendCustomers` from the editor once, allow access.
4. Rows with an empty `result` are sent; the answer is written in `result` (`created`, `updated` or the error). Run again to send new rows. Up to 100 rows per run.

```js
var API = "https://api.trybizmate.online/api/v1";

function sendCustomers() {
  var key = PropertiesService.getScriptProperties().getProperty("BIZMATE_KEY");
  if (!key) throw new Error("Add the script property BIZMATE_KEY");
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName("Send to BizMate");
  if (!sh) throw new Error("Make a tab named Send to BizMate");
  var rows = sh.getDataRange().getValues();
  var head = rows[0].map(function (h) { return String(h).trim().toLowerCase(); });
  var col = function (n) { return head.indexOf(n); };
  if (col("phone") < 0 || col("result") < 0) throw new Error("Header row needs phone and result");
  var sent = 0;
  for (var i = 1; i < rows.length && sent < 100; i++) {
    var r = rows[i];
    if (!String(r[col("phone")]).trim() || String(r[col("result")]).trim()) continue;
    var body = { phone: String(r[col("phone")]).trim() };
    if (col("name") >= 0 && String(r[col("name")]).trim()) body.name = String(r[col("name")]).trim();
    if (col("tags") >= 0 && String(r[col("tags")]).trim()) body.tags = String(r[col("tags")]).split(",").map(function (t) { return t.trim(); }).filter(String);
    if (col("opt_in") >= 0 && String(r[col("opt_in")]).trim().toLowerCase() === "yes") { body.opt_in_status = "opted_in"; body.opt_in_source = "google sheet"; }
    var text = JSON.stringify(body);
    var idem = "sheet-" + Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, text).map(function (b) { return ("0" + (b & 255).toString(16)).slice(-2); }).join("");
    var res = UrlFetchApp.fetch(API + "/customers", {
      method: "post", contentType: "application/json", payload: text, muteHttpExceptions: true,
      headers: { Authorization: "Bearer " + key, "Idempotency-Key": idem },
    });
    var code = res.getResponseCode(), msg;
    if (code === 201) msg = "created";
    else if (code === 200) msg = "updated";
    else if (code === 429) { sh.getRange(i + 1, col("result") + 1).setValue("slow down, run again later"); break; }
    else { try { msg = "error: " + JSON.parse(res.getContentText()).error; } catch (e) { msg = "error " + code; } }
    sh.getRange(i + 1, col("result") + 1).setValue(msg);
    sent++;
  }
}
```

Notes
- Malawi numbers starting with 0 get 265. Format the `phone` column as plain text so Sheets keeps leading zeros.
- The same row sent twice does nothing twice (the idempotency key comes from the row content). Change a cell and clear `result` to send it again.
- Nothing is ever sent as a message here. This only adds or updates customers.
