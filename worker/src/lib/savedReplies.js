import { selectMany, selectOne, insertOne, updateOne, deleteOne } from "./db.js";
import { HttpError } from "./http.js";
import { isKnownChannel } from "./channels/index.js";

export const MAX_REPLIES = 100;
const MAX_TITLE = 60;
const MAX_BODY = 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The reply box is a one line field, so line breaks become spaces here and what
// is saved is exactly what gets sent.
const oneLine = (s) => String(s).replace(/\s*[\r\n]+\s*/g, " ").replace(/[ \t]+/g, " ").trim();

// E9: a reply can be limited to one channel. null means every channel. Rows from before the E9 SQL
// have no channel key at all, which also means every channel.
const NEED_SQL = "Channel specific replies need the E9 SQL statement first. Run it, then try again.";
const chanOf = (r) => (r && r.channel) || null;
const overlaps = (a, b) => !a || !b || a === b;

export function cleanSavedReply(body, partial) {
  const data = {};
  if (!partial || "title" in body) {
    const title = oneLine(body.title ?? "");
    if (!title) throw new HttpError("Give the reply a short title", 422);
    if (title.length > MAX_TITLE) throw new HttpError(`The title can be at most ${MAX_TITLE} characters`, 422);
    data.title = title;
  }
  if (!partial || "body" in body) {
    const text = oneLine(body.body ?? "");
    if (!text) throw new HttpError("Write the reply text", 422);
    if (text.length > MAX_BODY) throw new HttpError(`The reply can be at most ${MAX_BODY} characters`, 422);
    data.body = text;
  }
  if (!partial || "channel" in body) {
    const c = body.channel;
    if (c === undefined || c === null || c === "" || c === "all") data.channel = null;
    else if (typeof c === "string" && isKnownChannel(c)) data.channel = c;
    else throw new HttpError("Pick all channels, WhatsApp, Website chat or Telegram", 422);
  }
  return data;
}

function checkId(id) {
  if (!UUID_RE.test(String(id || ""))) throw new HttpError("Invalid reply id", 422);
}

// The same title may be used twice only when the two replies can never appear in the same chat.
function sameTitle(rows, title, exceptId, channel) {
  const t = title.toLowerCase();
  return rows.some((r) => r.id !== exceptId && String(r.title).toLowerCase() === t && overlaps(chanOf(r), channel));
}

export async function listSavedReplies(env, businessId) {
  const rows = await selectMany(env, "saved_replies", { business_id: businessId }, { order: "title.asc" });
  return rows.map((r) => ({ ...r, channel: chanOf(r) }));
}

export async function createSavedReply(env, businessId, input) {
  const data = cleanSavedReply(input || {}, false);
  const existing = await selectMany(env, "saved_replies", { business_id: businessId });
  if (existing.length >= MAX_REPLIES) throw new HttpError(`You can save at most ${MAX_REPLIES} replies. Delete one first.`, 409);
  if (sameTitle(existing, data.title, null, data.channel)) throw new HttpError("A saved reply with this title already exists for this channel", 409);
  const row = { business_id: businessId, ...data };
  if (row.channel === null) delete row.channel; // works before the E9 SQL too
  try {
    return await insertOne(env, "saved_replies", row);
  } catch (err) {
    if (row.channel && /channel/i.test(err instanceof Error ? err.message : String(err))) throw new HttpError(NEED_SQL, 409);
    throw err;
  }
}

export async function updateSavedReply(env, businessId, id, input) {
  checkId(id);
  const current = await selectOne(env, "saved_replies", { id, business_id: businessId });
  if (!current) throw new HttpError("Saved reply not found", 404);
  const data = cleanSavedReply(input || {}, true);
  if ("channel" in data && !("channel" in current)) {
    // The column is not there yet (E9 SQL not run): all channels is what every row already is.
    if (data.channel) throw new HttpError(NEED_SQL, 409);
    delete data.channel;
  }
  if (data.title || "channel" in data) {
    const title = data.title || current.title;
    const channel = "channel" in data ? data.channel : chanOf(current);
    const existing = await selectMany(env, "saved_replies", { business_id: businessId });
    if (sameTitle(existing, title, id, channel)) throw new HttpError("A saved reply with this title already exists for this channel", 409);
  }
  return updateOne(env, "saved_replies", { id, business_id: businessId }, { ...data, updated_at: new Date().toISOString() });
}

export async function deleteSavedReply(env, businessId, id) {
  checkId(id);
  const current = await selectOne(env, "saved_replies", { id, business_id: businessId });
  if (!current) throw new HttpError("Saved reply not found", 404);
  await deleteOne(env, "saved_replies", { id, business_id: businessId });
  return { deleted: true };
}
