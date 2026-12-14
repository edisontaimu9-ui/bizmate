import { requireAuth } from "../middleware/requireAuth.js";
import { requireMember, MANAGER_UP } from "../middleware/requireBusiness.js";
import { assertFeature } from "../lib/planFeatures.js";
import { planFor } from "../lib/planLimits.js";
import { json, HttpError } from "../lib/http.js";
import { TILES, MAX_TILES, tileById, cleanDays, cleanTiles, catalogFor, loadLayout, saveLayout, resetLayout, buildTile } from "../lib/dashboardTiles.js";

// J11: custom dashboard (owner and manager; agents get 403, like the reports).
//   GET  /api/dashboard/layout          { saved, tiles, days, max, catalog } (saved = false means the standard dashboard)
//   POST /api/dashboard/layout          { tiles: [ids], days: 7|30|90 }  saves this person's layout
//   POST /api/dashboard/layout/reset    back to the standard dashboard
//   GET  /api/dashboard/tile?id=&days=  one tile's headline numbers (the same builders as the Team page reports)
// The layout belongs to the signed-in person only. business_id comes from the membership row, never the client.
export async function getDashboardLayout(request, env) {
  const { uid } = await requireAuth(request, env);
  const m = await requireMember(env, uid, MANAGER_UP);
  const [saved, plan] = await Promise.all([loadLayout(env, m.businessId, uid), planFor(env, m.businessId)]);
  return json({ saved: !!saved, tiles: saved ? saved.tiles : [], days: saved ? saved.days : 30, max: MAX_TILES, catalog: catalogFor(plan) });
}

export async function saveDashboardLayout(request, env) {
  const { uid } = await requireAuth(request, env);
  const m = await requireMember(env, uid, MANAGER_UP);
  const body = await request.json().catch(() => ({}));
  const tiles = cleanTiles(body.tiles);
  const days = cleanDays(body.days, 30);
  await saveLayout(env, m.businessId, uid, tiles, days);
  return json({ saved: true, tiles, days });
}

export async function resetDashboardLayout(request, env) {
  const { uid } = await requireAuth(request, env);
  const m = await requireMember(env, uid, MANAGER_UP);
  await resetLayout(env, m.businessId, uid);
  return json({ saved: false });
}

export async function dashboardTile(request, env) {
  const { uid } = await requireAuth(request, env);
  const m = await requireMember(env, uid, MANAGER_UP);
  const params = new URL(request.url).searchParams;
  const tile = tileById(params.get("id") || "");
  if (!tile) throw new HttpError("Unknown tile", 404);
  await assertFeature(env, m.businessId, tile.needs);
  return json(await buildTile(env, m.businessId, tile.id, cleanDays(params.get("days"), 30)));
}
