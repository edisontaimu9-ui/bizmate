import { requireAuth } from "../middleware/requireAuth.js";
import { requireBusiness } from "../middleware/requireBusiness.js";
import { selectOne, insertOne, updateOne } from "../lib/db.js";
import { json } from "../lib/http.js";
import { cleanSettings, newPublicKey } from "../lib/widget.js";

// E2: the owner's side of the website chat widget (owner and manager).

const DEFAULTS = {
  enabled: false,
  allowed_origins: [],
  color: "#0f7a6e",
  title: "Chat with us",
  greeting: "Hi! How can we help you today?",
  offline_message: "We are offline right now. Leave your message and how to reach you, and we will get back to you.",
  hours: null,
  tz: "Africa/Blantyre",
  ask_contact: false,
};

function shape(row, request) {
  const origin = new URL(request.url).origin;
  const r = row || { ...DEFAULTS, public_key: null };
  return {
    exists: Boolean(row),
    public_key: r.public_key,
    enabled: r.enabled,
    allowed_origins: r.allowed_origins || [],
    color: r.color,
    title: r.title,
    greeting: r.greeting,
    offline_message: r.offline_message,
    hours: r.hours || null,
    tz: r.tz,
    ask_contact: r.ask_contact,
    // Everything the page needs to show the embed code and the preview link.
    script_url: `${origin}/widget.js`,
    preview_url: r.public_key ? `${origin}/widget/${r.public_key}` : null,
  };
}

// GET /api/widget-settings
export async function getWidgetSettings(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);
  return json(shape(await selectOne(env, "widget_settings", { business_id: businessId }), request));
}

// PATCH /api/widget-settings   any of the fields; rotate_key: true makes a new public key
// (old embed codes stop working). The first save creates the row and the key.
export async function updateWidgetSettings(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);
  const body = await request.json().catch(() => ({}));
  const data = cleanSettings(body && typeof body === "object" ? body : {});
  const rotate = body && body.rotate_key === true;

  let row = await selectOne(env, "widget_settings", { business_id: businessId });
  if (!row) {
    try {
      row = await insertOne(env, "widget_settings", { business_id: businessId, public_key: newPublicKey(), ...data });
      return json(shape(row, request));
    } catch (err) {
      row = await selectOne(env, "widget_settings", { business_id: businessId });
      if (!row) throw err;
    }
  }
  const patch = { ...data, updated_at: new Date().toISOString() };
  if (rotate) patch.public_key = newPublicKey();
  const updated = await updateOne(env, "widget_settings", { business_id: businessId }, patch);
  return json(shape(updated || { ...row, ...patch }, request));
}
