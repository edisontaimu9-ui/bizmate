import { getKeys, postKey, deleteKey, getKeyLog, v1Ping } from "./routes/apiKeys.js";
import { V1_ROUTES, v1Openapi } from "./routes/apiV1.js";
import { getWebhooks, postWebhook, patchWebhook, removeWebhook, testWebhook, webhookDeliveries } from "./routes/webhooks.js";
import { getHooks, postHook, deleteHook, receiveHook } from "./routes/inboundHooks.js";
import { getConnect, patchConnect, postConnect, postConnectCheck, deleteConnect, connectCallback, connectConfirmPage, connectConfirm, connectWebhook, payReturn } from "./routes/paychanguConnect.js";
import { listContacts, createContact, updateContact, importContacts, exportContacts, exportChats } from "./routes/contacts.js";
import { exportBusiness } from "./routes/businessExport.js";
import { getIntegrations } from "./routes/integrations.js";
import { getAutomations, postAutomation, patchAutomation, deleteAutomation } from "./routes/automations.js";
import { listTemplates } from "./routes/templates.js";
import { sendTemplate } from "./routes/templateSend.js";
import { createTemplate } from "./routes/templateCreate.js";
import { templateMediaSample } from "./routes/templateMedia.js";
import { editTemplate } from "./routes/templateEdit.js";
import { deleteTemplate } from "./routes/templateDelete.js";
import { listTemplateSends } from "./routes/templateHistory.js";
import { templateAnalytics } from "./routes/templateAnalytics.js";
import { listAlerts } from "./routes/alerts.js";
import { sendFreeMessage } from "./routes/freeSend.js";
import { engagementReport, sendsReport } from "./routes/engagementReport.js";
import { agentReport } from "./routes/agentReport.js";
import { channelReport } from "./routes/channelReport.js";
import { handoffReport } from "./routes/handoffReport.js";
import { botReport } from "./routes/botReport.js";
import { workloadReport } from "./routes/workloadReport.js";
import { interactionReport } from "./routes/interactionReport.js";
import { campaignReport } from "./routes/campaignReport.js";
import { leadReport } from "./routes/leadReport.js";
import { paymentReport } from "./routes/paymentReport.js";
import { acquisitionReport } from "./routes/acquisitionReport.js";
import { attributionReport } from "./routes/attributionReport.js";
import { automationReport } from "./routes/automationReport.js";
import { getDashboardLayout, saveDashboardLayout, resetDashboardLayout, dashboardTile } from "./routes/dashboardLayout.js";
import { salesReport, salesOrders } from "./routes/salesReport.js";
import { buyingInsights } from "./routes/buyingInsights.js";
import { getBilling, postCheckout, postCheckPayments, paychanguBillingWebhook, billingCallback, billingReturn } from "./routes/billing.js";
import { channelHealth } from "./routes/channelHealth.js";
import { getPushKey, subscribePush, unsubscribePush, testPush } from "./routes/push.js";
import { scheduleTemplate, listScheduled, cancelScheduled } from "./routes/scheduledSends.js";
import { runDueWork } from "./lib/drip.js";
import { createSequence, listSequences, enrollContacts, stopSequence, updateSequence, deleteSequence } from "./routes/sequences.js";
import { listSegments, createSegment, deleteSegment } from "./routes/segments.js";
import { listSavedRepliesRoute, createSavedReplyRoute, updateSavedReplyRoute, deleteSavedReplyRoute } from "./routes/savedReplies.js";
import { listNotesRoute, addNoteRoute, deleteNoteRoute, listMentionableRoute, presenceRoute } from "./routes/conversationNotes.js";
import { listRemindersRoute, addReminderRoute, finishReminderRoute, listDueRemindersRoute } from "./routes/reminders.js";
import { getTeam, postInvite, deleteInvite, joinTeam, patchMember, deleteMember, getActivity, postMoveChats, getTeamNumbers, putMemberNumbers, getTeamChannels, putMemberChannels } from "./routes/team.js";
import { getAvailability, patchMyAvailability, patchMemberAvailability, patchRouting } from "./routes/routing.js";
import { getHandoff, patchHandoff } from "./routes/handoff.js";
import { runScheduledHttp } from "./routes/runScheduled.js";
import { widgetLoader, widgetPage, widgetConfig, widgetPoll, widgetSend, widgetOffline } from "./routes/widget.js";
import { getWidgetSettings, updateWidgetSettings } from "./routes/widgetSettings.js";
import { receiveTelegram } from "./routes/telegramWebhook.js";
import { getChannels, connectTelegram, disconnectTelegram, refreshTelegram, setChannelAssistant, setStartChips } from "./routes/channels.js";
import { getCustomerProfile, getTimeline, searchForMerge, mergeProfiles, undoProfileMerge, getPurchases } from "./routes/customerProfile.js";
import { updateCustomerConsent } from "./routes/conversations.js";
import { json, errorResponse, HttpError } from "./lib/http.js";
import { createProfile, getProfile, updateProfileName } from "./routes/auth.js";
import { createBusiness, getBusiness, updateBusiness, updateBusinessSettings } from "./routes/business.js";
import { listProducts, createProduct, updateProduct, deleteProduct } from "./routes/products.js";
import { listKnowledge, createKnowledge, updateKnowledge, deleteKnowledge } from "./routes/knowledge.js";
import { listGaps, gapToFaq, gapDismiss, exportGaps } from "./routes/knowledgeGaps.js";
import { listKeywordRules, createKeywordRule, updateKeywordRule, deleteKeywordRule } from "./routes/keywordRules.js";
import { listFlows, createFlow, updateFlow, deleteFlow } from "./routes/flows.js";
import { getBookingSettings, updateBookingSettings, listAppointments, updateAppointment } from "./routes/appointments.js";
import { listLeads, exportLeads } from "./routes/leads.js";
import { getCommerceSettings, patchCommerceSettings, listOrdersRoute, getOrderRoute, createOrderRoute, patchOrderRoute, sendPayLinkRoute, searchOrderCustomers, waitingOrdersRoute, reorderRoute, exportOrdersRoute } from "./routes/orders.js";
import { assist } from "./routes/assist.js";
import { extractProducts } from "./routes/catalogue.js";
import { getHubspot, postHubspotConnect, deleteHubspot } from "./routes/hubspot.js";
import { getShopify, postShopifyConnect, deleteShopify, postShopifyImport } from "./routes/shopify.js";
import { getWoo, postWooConnect, deleteWoo, postWooImport } from "./routes/woocommerce.js";
import { importUrl, importText } from "./routes/knowledgeImport.js";
import { getCatalogSettings, updateCatalogSettings, exportCatalog, syncCatalog, setCatalogVisibility } from "./routes/catalog.js";
import { signUpload, uploadDirect } from "./routes/uploads.js";
import { testChat } from "./routes/assistant.js";
import {
  listConversations,
  conversationCounts,
  inboxNumbers,
  inboxChannels,
  getConversation,
  updateConversationStatus,
  updateKeepHuman,
  updateConversationAssignment,
  sendOwnerMessage,
} from "./routes/conversations.js";
import { simulateMessage } from "./routes/simulate.js";
import { getWhatsAppAccount, updateWhatsAppAccount, disconnectWhatsAppAccount } from "./routes/whatsappAccount.js";
import { getNumbers, postNumber, postDefaultNumber, deleteNumber } from "./routes/whatsappNumbers.js";
import { getEmbedded, postEmbeddedComplete, postEmbeddedSync } from "./routes/embeddedSignup.js";
import { verifyWebhook, receiveWebhook } from "./routes/whatsappWebhook.js";
import { getAdminWhatsapp, updateAdminWhatsapp, addSharedNumber, removeSharedNumber } from "./routes/adminWhatsapp.js";
import { getNumberHealth, getAdminHealth, refreshAdminHealth } from "./routes/numberHealth.js";

// path patterns support a single ":id" segment — enough for this API's shape.
const routes = [
  ["POST", "/api/auth/profile", createProfile],
  ["GET", "/api/auth/profile", getProfile],
  ["PATCH", "/api/auth/profile", updateProfileName],

  ["POST", "/api/business", createBusiness],
  ["GET", "/api/business", getBusiness],
  ["PATCH", "/api/business", updateBusiness],
  ["PATCH", "/api/business/settings", updateBusinessSettings],

  ["GET", "/api/products", listProducts],
  ["POST", "/api/products", createProduct],
  ["PATCH", "/api/products/:id", updateProduct],
  ["DELETE", "/api/products/:id", deleteProduct],

  ["GET", "/api/knowledge", listKnowledge],
  ["GET", "/api/knowledge/gaps", listGaps],
  ["GET", "/api/knowledge/gaps/export", exportGaps],
  ["POST", "/api/knowledge/gaps/:id/faq", gapToFaq],
  ["POST", "/api/knowledge/gaps/:id/dismiss", gapDismiss],
  ["POST", "/api/knowledge", createKnowledge],
  ["POST", "/api/knowledge/import-url", importUrl],
  ["POST", "/api/knowledge/import-text", importText],
  ["POST", "/api/products/extract", extractProducts],
  // F12: Shopify product import (stock copied once, then BizMate owns it)
  ["GET", "/api/hubspot", getHubspot],
  ["POST", "/api/hubspot/connect", postHubspotConnect],
  ["DELETE", "/api/hubspot", deleteHubspot],
  ["GET", "/api/shopify", getShopify],
  ["POST", "/api/shopify/connect", postShopifyConnect],
  ["DELETE", "/api/shopify", deleteShopify],
  ["POST", "/api/shopify/import", postShopifyImport],
  // F13: WooCommerce product import (same rules as F12)
  ["GET", "/api/woocommerce", getWoo],
  ["POST", "/api/woocommerce/connect", postWooConnect],
  ["DELETE", "/api/woocommerce", deleteWoo],
  ["POST", "/api/woocommerce/import", postWooImport],
  ["PATCH", "/api/knowledge/:id", updateKnowledge],
  ["DELETE", "/api/knowledge/:id", deleteKnowledge],

  ["GET", "/api/keyword-rules", listKeywordRules],
  ["POST", "/api/keyword-rules", createKeywordRule],
  ["PATCH", "/api/keyword-rules/:id", updateKeywordRule],
  ["DELETE", "/api/keyword-rules/:id", deleteKeywordRule],

  ["GET", "/api/flows", listFlows],
  ["POST", "/api/flows", createFlow],
  ["PATCH", "/api/flows/:id", updateFlow],
  ["DELETE", "/api/flows/:id", deleteFlow],

  ["GET", "/api/booking-settings", getBookingSettings],
  ["PATCH", "/api/booking-settings", updateBookingSettings],
  ["GET", "/api/appointments", listAppointments],
  ["PATCH", "/api/appointments/:id", updateAppointment],

  ["GET", "/api/leads", listLeads],
  ["GET", "/api/leads/export", exportLeads],

  // F1: orders. Fixed paths first, then the :id ones.
  ["GET", "/api/commerce-settings", getCommerceSettings],
  ["PATCH", "/api/commerce-settings", patchCommerceSettings],
  ["GET", "/api/order-customers", searchOrderCustomers],
  ["GET", "/api/orders/waiting", waitingOrdersRoute],
  ["GET", "/api/orders/reorder", reorderRoute],
  ["GET", "/api/orders/export", exportOrdersRoute],
  ["GET", "/api/orders", listOrdersRoute],
  ["POST", "/api/orders", createOrderRoute],
  ["GET", "/api/orders/:id", getOrderRoute],
  ["PATCH", "/api/orders/:id", patchOrderRoute],
  ["POST", "/api/orders/:id/payment-link", sendPayLinkRoute],

  ["GET", "/api/catalog-settings", getCatalogSettings],
  ["PATCH", "/api/catalog-settings", updateCatalogSettings],
  ["POST", "/api/catalog/export", exportCatalog],
  ["POST", "/api/catalog/sync", syncCatalog],
  ["POST", "/api/catalog/visibility", setCatalogVisibility],

  ["POST", "/api/uploads/sign", signUpload],
  ["POST", "/api/uploads/direct", uploadDirect],

  ["POST", "/api/assistant/test-chat", testChat],

  ["GET", "/api/business-export", exportBusiness],
  ["GET", "/api/integrations", getIntegrations],
  ["GET", "/api/automations", getAutomations],
  ["POST", "/api/automations", postAutomation],
  ["PATCH", "/api/automations/:id", patchAutomation],
  ["DELETE", "/api/automations/:id", deleteAutomation],
  ["GET", "/api/contacts", listContacts],
  ["GET", "/api/contacts/export", exportContacts],
  ["GET", "/api/contacts/chats-export", exportChats],
  ["POST", "/api/contacts", createContact],
  ["POST", "/api/contacts/import", importContacts],
  ["PATCH", "/api/contacts/:id", updateContact],
  ["GET", "/api/templates", listTemplates],
  ["POST", "/api/templates/send", sendTemplate],
  ["POST", "/api/templates/create", createTemplate],
  ["POST", "/api/templates/media-sample", templateMediaSample],
  ["POST", "/api/templates/edit", editTemplate],
  ["POST", "/api/templates/delete", deleteTemplate],
  ["GET", "/api/templates/sends", listTemplateSends],
  ["GET", "/api/templates/analytics", templateAnalytics],
  ["GET", "/api/alerts", listAlerts],
  ["POST", "/api/messages/send", sendFreeMessage],
  ["GET", "/api/reports/engagement", engagementReport],
  ["GET", "/api/reports/sends", sendsReport],
  ["GET", "/api/reports/agents", agentReport],
  ["GET", "/api/reports/channels", channelReport],
  ["GET", "/api/reports/handoffs", handoffReport],
  ["GET", "/api/reports/bot", botReport],
  ["GET", "/api/reports/workload", workloadReport],
  ["GET", "/api/reports/interaction", interactionReport],
  ["GET", "/api/reports/campaigns", campaignReport],
  ["GET", "/api/reports/leads", leadReport],
  ["GET", "/api/reports/payments", paymentReport],
  ["GET", "/api/reports/acquisition", acquisitionReport],
  ["GET", "/api/reports/attribution", attributionReport],
  ["GET", "/api/reports/automation", automationReport],
  ["GET", "/api/dashboard/layout", getDashboardLayout],
  ["POST", "/api/dashboard/layout", saveDashboardLayout],
  ["POST", "/api/dashboard/layout/reset", resetDashboardLayout],
  ["GET", "/api/dashboard/tile", dashboardTile],
  ["GET", "/api/reports/sales", salesReport],
  ["GET", "/api/reports/sales/orders", salesOrders],
  ["GET", "/api/reports/buying", buyingInsights],
  ["GET", "/api/billing", getBilling],
  ["POST", "/api/billing/checkout", postCheckout],
  ["POST", "/api/billing/check", postCheckPayments],
  ["GET", "/api/push/key", getPushKey],
  ["POST", "/api/push/subscribe", subscribePush],
  ["POST", "/api/push/unsubscribe", unsubscribePush],
  ["POST", "/api/push/test", testPush],
  ["POST", "/api/templates/schedule", scheduleTemplate],
  ["GET", "/api/templates/scheduled", listScheduled],
  ["POST", "/api/templates/scheduled/cancel", cancelScheduled],
  ["POST", "/api/sequences", createSequence],
  ["GET", "/api/sequences", listSequences],
  ["POST", "/api/sequences/enroll", enrollContacts],
  ["POST", "/api/sequences/stop", stopSequence],
  ["POST", "/api/sequences/update", updateSequence],
  ["POST", "/api/sequences/delete", deleteSequence],
  ["GET", "/api/segments", listSegments],
  ["POST", "/api/segments", createSegment],
  ["POST", "/api/segments/delete", deleteSegment],
  ["GET", "/api/saved-replies", listSavedRepliesRoute],
  ["POST", "/api/saved-replies", createSavedReplyRoute],
  ["PATCH", "/api/saved-replies/:id", updateSavedReplyRoute],
  ["DELETE", "/api/saved-replies/:id", deleteSavedReplyRoute],
  ["POST", "/api/internal/run-scheduled", runScheduledHttp],
  ["GET", "/api/conversations", listConversations],
  ["GET", "/api/conversations/numbers", inboxNumbers],
  ["GET", "/api/conversations/channels", inboxChannels],
  ["GET", "/api/conversations/counts", conversationCounts],
  ["GET", "/api/conversations/:id", getConversation],
  ["PATCH", "/api/conversations/:id/consent", updateCustomerConsent],
  ["PATCH", "/api/conversations/:id/assignment", updateConversationAssignment],
  ["PATCH", "/api/conversations/:id/keep-human", updateKeepHuman],
  ["PATCH", "/api/conversations/:id", updateConversationStatus],
  ["POST", "/api/conversations/:id/messages", sendOwnerMessage],
  ["POST", "/api/conversations/:id/assist", assist],
  ["GET", "/api/conversations/:id/notes", listNotesRoute],
  ["POST", "/api/conversations/:id/notes", addNoteRoute],
  ["DELETE", "/api/conversations/:id/notes/:noteId", deleteNoteRoute],
  ["GET", "/api/conversations/:id/mentionable", listMentionableRoute],
  ["POST", "/api/conversations/:id/presence", presenceRoute],
  ["GET", "/api/conversations/:id/reminders", listRemindersRoute],
  ["POST", "/api/conversations/:id/reminders", addReminderRoute],
  ["POST", "/api/conversations/:id/reminders/:rid/done", finishReminderRoute],
  ["GET", "/api/reminders/due", listDueRemindersRoute],

  ["GET", "/api/team", getTeam],
  ["POST", "/api/team/invites", postInvite],
  ["DELETE", "/api/team/invites/:id", deleteInvite],
  ["POST", "/api/team/join", joinTeam],
  ["PATCH", "/api/team/members/:uid", patchMember],
  ["DELETE", "/api/team/members/:uid", deleteMember],
  ["PATCH", "/api/team/members/:uid/availability", patchMemberAvailability],
  ["POST", "/api/team/members/:uid/reassign", postMoveChats],
  ["GET", "/api/team/activity", getActivity],
  ["GET", "/api/team/numbers", getTeamNumbers],
  ["PATCH", "/api/team/members/:uid/numbers", putMemberNumbers],
  ["GET", "/api/team/channels", getTeamChannels],
  ["PATCH", "/api/team/members/:uid/channels", putMemberChannels],
  ["GET", "/api/availability", getAvailability],
  ["PATCH", "/api/availability", patchMyAvailability],
  ["PATCH", "/api/routing", patchRouting],
  ["GET", "/api/handoff", getHandoff],
  ["PATCH", "/api/handoff", patchHandoff],

  ["GET", "/api/customers/:id/profile", getCustomerProfile],
  ["GET", "/api/customers/:id/timeline", getTimeline],
  ["GET", "/api/customers/:id/purchases", getPurchases],
  ["GET", "/api/customers/:id/search", searchForMerge],
  ["POST", "/api/customers/:id/merge", mergeProfiles],
  ["POST", "/api/customer-merges/:id/undo", undoProfileMerge],

  ["GET", "/api/channels/health", channelHealth],
  ["GET", "/api/channels", getChannels],
  ["POST", "/api/channels/telegram", connectTelegram],
  ["POST", "/api/channels/telegram/refresh", refreshTelegram],
  ["DELETE", "/api/channels/telegram", disconnectTelegram],
  ["PATCH", "/api/channels/assistant", setChannelAssistant],
  ["PATCH", "/api/channels/start-chips", setStartChips],

  ["GET", "/api/widget-settings", getWidgetSettings],
  ["PATCH", "/api/widget-settings", updateWidgetSettings],

  // Public: the website chat widget (E2). No bearer token; the public key picks the business and
  // the visitor secret picks the chat. The chat page is served here so it can carry its own
  // frame-ancestors header.
  ["GET", "/widget.js", widgetLoader],
  ["GET", "/widget/:key", widgetPage],
  ["GET", "/api/widget/:key/config", widgetConfig],
  ["POST", "/api/widget/:key/poll", widgetPoll],
  ["POST", "/api/widget/:key/messages", widgetSend],
  ["POST", "/api/widget/:key/offline", widgetOffline],

  ["POST", "/api/dev/simulate-message", simulateMessage],

  ["GET", "/api/whatsapp", getWhatsAppAccount],
  ["PATCH", "/api/whatsapp", updateWhatsAppAccount],
  ["DELETE", "/api/whatsapp", disconnectWhatsAppAccount],
  ["GET", "/api/whatsapp/health", getNumberHealth],
  ["GET", "/api/whatsapp/numbers", getNumbers],
  ["POST", "/api/whatsapp/numbers", postNumber],
  ["POST", "/api/whatsapp/numbers/:id/default", postDefaultNumber],
  ["DELETE", "/api/whatsapp/numbers/:id", deleteNumber],
  ["GET", "/api/whatsapp/embedded", getEmbedded],
  ["POST", "/api/whatsapp/embedded/complete", postEmbeddedComplete],
  ["POST", "/api/whatsapp/embedded/sync", postEmbeddedSync],

  // Platform admin: shared WhatsApp numbers and token, kept in the database.
  ["GET", "/api/admin/whatsapp", getAdminWhatsapp],
  ["PATCH", "/api/admin/whatsapp", updateAdminWhatsapp],
  ["GET", "/api/admin/whatsapp/health", getAdminHealth],
  ["POST", "/api/admin/whatsapp/health/refresh", refreshAdminHealth],
  ["POST", "/api/admin/whatsapp/numbers", addSharedNumber],
  ["DELETE", "/api/admin/whatsapp/numbers/:id", removeSharedNumber],

  // Public — no bearer token. Meta calls these directly; auth is via the
  // verify token (GET) and X-Hub-Signature-256 (POST) instead.
  // /webhooks/whatsapp: your own (shared) numbers, Worker-wide secrets.
  // /webhooks/whatsapp/:key: one business's own Meta app, own secrets.
  // G3: BizMate's own PayChangu webhook (plan payments only; tenants' customer payments use a separate path later).
  ["POST", "/webhooks/paychangu/billing", paychanguBillingWebhook],
  // G2: PayChangu sends the customer's browser back here. Redirect only, never activates a plan.
  // G5: tenant's own PayChangu (Connect). Callback and confirm are browser redirects, no bearer.
  // I1: API keys (owner) and the public API v1 (Bearer bzk_ key, never a Firebase token).
  ["GET", "/api/developer/keys", getKeys],
  ["POST", "/api/developer/keys", postKey],
  ["DELETE", "/api/developer/keys/:id", deleteKey],
  ["GET", "/api/developer/keys/:id/log", getKeyLog],
  ["GET", "/api/v1/ping", v1Ping],
  // I2: public API v1 (list lives in routes/apiV1.js, also feeds the OpenAPI file).
  ["GET", "/api/v1/openapi.json", v1Openapi],
  // I3: outgoing webhooks (owner, Firebase login).
  ["GET", "/api/developer/webhooks", getWebhooks],
  ["POST", "/api/developer/webhooks", postWebhook],
  ["PATCH", "/api/developer/webhooks/:id", patchWebhook],
  ["DELETE", "/api/developer/webhooks/:id", removeWebhook],
  ["POST", "/api/developer/webhooks/:id/test", testWebhook],
  ["GET", "/api/developer/webhooks/:id/deliveries", webhookDeliveries],
  // I4: inbound hooks. Owner routes (Firebase login) and the public receiver (the key in the address is the secret).
  ["GET", "/api/developer/hooks", getHooks],
  ["POST", "/api/developer/hooks", postHook],
  ["DELETE", "/api/developer/hooks/:id", deleteHook],
  ["POST", "/hooks/in/:key", receiveHook],
  ...V1_ROUTES.map(([m, p, h]) => [m, p, h]),
  ["GET", "/api/payments/paychangu", getConnect],
  ["POST", "/api/payments/paychangu/connect", postConnect],
  ["POST", "/api/payments/paychangu/check", postConnectCheck],
  ["PATCH", "/api/payments/paychangu", patchConnect],
  ["DELETE", "/api/payments/paychangu", deleteConnect],
  ["GET", "/connect/paychangu/callback", connectCallback],
  ["GET", "/connect/paychangu/confirm", connectConfirmPage],
  ["POST", "/connect/paychangu/confirm", connectConfirm],
  ["POST", "/webhooks/paychangu/connect/:key", connectWebhook],
  ["GET", "/billing/callback", billingCallback],
  ["POST", "/billing/callback", billingCallback],
  ["GET", "/pay/return", payReturn],
  ["GET", "/billing/return", billingReturn],
  ["POST", "/billing/return", billingReturn],
  ["GET", "/webhooks/whatsapp", verifyWebhook],
  ["POST", "/webhooks/whatsapp", receiveWebhook],
  ["GET", "/webhooks/whatsapp/:key", verifyWebhook],
  ["POST", "/webhooks/whatsapp/:key", receiveWebhook],
  // Telegram (E3): one URL per business bot, checked with the secret token header.
  ["POST", "/webhooks/telegram/:key", receiveTelegram],
];

function matchRoute(method, pathname) {
  for (const [routeMethod, pattern, handler] of routes) {
    if (routeMethod !== method) continue;
    const patternParts = pattern.split("/").filter(Boolean);
    const pathParts = pathname.split("/").filter(Boolean);
    if (patternParts.length !== pathParts.length) continue;

    const params = {};
    let matched = true;
    for (let i = 0; i < patternParts.length; i++) {
      if (patternParts[i].startsWith(":")) {
        params[patternParts[i].slice(1)] = pathParts[i];
      } else if (patternParts[i] !== pathParts[i]) {
        matched = false;
        break;
      }
    }
    if (matched) return { handler, params };
  }
  return null;
}

const handler = {
  async fetch(request, env, ctx) {
    if (request.method === "OPTIONS") {
      // A 204 response must not have a body — the Workers runtime throws if
      // constructed with one (json() always sends a body). This was
      // crashing every CORS preflight request, which broke every write
      // endpoint (anything sending Authorization + Content-Type headers).
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Headers": "Authorization, Content-Type",
          "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
        },
      });
    }

    const url = new URL(request.url);
    const match = matchRoute(request.method, url.pathname);

    if (!match) {
      return errorResponse("Not found", 404);
    }

    try {
      return await match.handler(request, env, match.params);
    } catch (err) {
      if (err instanceof HttpError) {
        return errorResponse(err.message, err.status);
      }
      // Log full detail server-side only — never return internals to the client.
      console.error(err);
      return errorResponse("Internal server error", 500);
    }
  },
};

// CORS: only origins listed in ALLOWED_ORIGINS (comma-separated, set in
// wrangler.toml [vars]) get CORS headers; everything else is blocked by the
// browser. Server-to-server callers (Meta's webhook) send no Origin and are
// unaffected.
function allowedOrigin(request, env) {
  const origin = request.headers.get("Origin");
  if (!origin) return null;
  const allowed = String(env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
  return allowed.includes(origin) ? origin : null;
}

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runDueWork(env));
  },
  async fetch(request, env, ctx) {
    const res = await handler.fetch(request, env, ctx);
    const headers = new Headers(res.headers);
    for (const h of ["Access-Control-Allow-Origin", "Access-Control-Allow-Headers", "Access-Control-Allow-Methods", "Access-Control-Max-Age"]) {
      headers.delete(h);
    }
    const origin = allowedOrigin(request, env);
    if (origin) {
      headers.set("Access-Control-Allow-Origin", origin);
      headers.set("Access-Control-Allow-Headers", "Authorization, Content-Type");
      headers.set("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS");
      headers.set("Access-Control-Max-Age", "86400");
    }
    headers.append("Vary", "Origin");
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
  },
};
