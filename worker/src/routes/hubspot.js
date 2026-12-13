import { requireAuth } from "../middleware/requireAuth.js";
import { requireBusiness, OWNER } from "../middleware/requireBusiness.js";
import { json, HttpError } from "../lib/http.js";
import { hubspotStatus, connectHubspot, disconnectHubspot } from "../lib/hubspot.js";

// I10d. The token is write-only: no route returns it. Owner only.
const owner = async (request, env) => {
  const { uid } = await requireAuth(request, env);
  return requireBusiness(env, uid, { roles: OWNER });
};

export async function getHubspot(request, env) {
  const businessId = await owner(request, env);
  try { return json(await hubspotStatus(env, businessId), 200, { "Cache-Control": "no-store" }); }
  catch (err) {
    console.error("hubspot status failed", err instanceof Error ? err.message : String(err));
    throw new HttpError("HubSpot is not set up yet", 503);
  }
}
export async function postHubspotConnect(request, env) {
  const businessId = await owner(request, env);
  const body = await request.json().catch(() => ({}));
  return json(await connectHubspot(env, businessId, body.token), 200, { "Cache-Control": "no-store" });
}
export async function deleteHubspot(request, env) {
  const businessId = await owner(request, env);
  return json(await disconnectHubspot(env, businessId), 200, { "Cache-Control": "no-store" });
}
