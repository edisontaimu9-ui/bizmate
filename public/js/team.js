import { firebaseConfig } from "./firebase-config.js";
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { apiFetch } from "./api.js";

initializeApp(firebaseConfig);
onAuthStateChanged(getAuth(), (user) => {
  if (!user) window.location.href = "../login.html";
  else load();
});

const $ = (id) => document.getElementById(id);
let you = { uid: "", role: "" };
let lastCode = "";
let allMembers = [];
let numberInfo = { numbers: [], byUid: {} }; // D3: connected numbers and each agent's coverage
let channelInfo = { channels: [], byUid: {} }; // E10: channels in use and each agent's coverage

function el(tag, text, cls) {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}
function cap(s) { return s ? s[0].toUpperCase() + s.slice(1) : ""; }
function when(iso) {
  const d = new Date(iso);
  return isNaN(d) ? "" : d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}
function say(id, msg) {
  const e = $(id);
  e.textContent = msg || "";
  e.classList.toggle("visible", !!msg);
}

async function load() {
  try {
    const data = await apiFetch("/api/team");
    you = data.you;
    // A manager cannot invite managers.
    $("inv-manager-opt").hidden = you.role !== "owner";
    if (you.role !== "owner") $("inv-role").value = "agent";
    allMembers = data.members;
    renderRouting(data.routing);
    loadHandoff(); // H5, never blocks the page
    await loadNumbers(); // D3, never blocks the page
    await loadChannels(); // E10, never blocks the page
    renderMembers(data.members);
    renderInvites(data.invites);
    renderPerms(data.permissions || []);
    loadActivity();
  } catch (err) {
    // An agent has no business on this page: nav.js moves them, this covers a slow redirect.
    $("members").textContent = err.message;
    $("invites").textContent = "";
  }
}

// D3: the numbers and who covers what. A failed read just means no number controls.
async function loadNumbers() {
  numberInfo = { numbers: [], byUid: {} };
  try {
    const d = await apiFetch("/api/team/numbers");
    numberInfo.numbers = Array.isArray(d.numbers) ? d.numbers : [];
    for (const m of d.members || []) numberInfo.byUid[m.uid] = m;
  } catch (err) {
    numberInfo = { numbers: [], byUid: {} };
  }
}

// E10: the channels in use and who covers what. A failed read just means no channel controls.
async function loadChannels() {
  channelInfo = { channels: [], byUid: {} };
  try {
    const d = await apiFetch("/api/team/channels");
    channelInfo.channels = Array.isArray(d.channels) ? d.channels : [];
    for (const m of d.members || []) channelInfo.byUid[m.uid] = m;
  } catch (err) {
    channelInfo = { channels: [], byUid: {} };
  }
}

// "all channels" or "channels: A, B" for an agent row. Empty when the business has fewer than 2 channels.
function channelText(m) {
  if (channelInfo.channels.length < 2 || m.role !== "agent") return "";
  const c = channelInfo.byUid[m.uid];
  if (!c || !c.limited) return " · all channels";
  const names = channelInfo.channels.filter((n) => c.channels.includes(n.id)).map((n) => n.label);
  return " · channels: " + (names.length ? names.join(", ") : "none");
}

function toggleChannels(m, row) {
  const next = row.nextElementSibling;
  if (next && next.classList.contains("tm-move")) { const same = next.dataset.kind === "channels"; next.remove(); if (same) return; }
  const c = channelInfo.byUid[m.uid] || { limited: false, channels: [] };
  const panel = el("div", undefined, "tm-move");
  panel.dataset.kind = "channels";
  panel.appendChild(el("div", "Which channels does this agent cover? They only see new and unassigned chats on these channels. Chats already assigned to them stay theirs.", "tm-sub"));
  const all = el("label", undefined, "tm-chk");
  const allBox = el("input");
  allBox.type = "checkbox";
  allBox.checked = !c.limited;
  all.append(allBox, document.createTextNode(" All channels"));
  panel.appendChild(all);
  const boxes = [];
  for (const n of channelInfo.channels) {
    const l = el("label", undefined, "tm-chk");
    const b = el("input");
    b.type = "checkbox";
    b.value = n.id;
    b.checked = c.limited && c.channels.includes(n.id);
    b.disabled = allBox.checked;
    l.append(b, document.createTextNode(" " + n.label));
    boxes.push(b);
    panel.appendChild(l);
  }
  allBox.addEventListener("change", () => { for (const b of boxes) { b.disabled = allBox.checked; if (allBox.checked) b.checked = false; } });
  const acts = el("div", undefined, "tm-acts");
  const go = el("button", "Save", "small-btn");
  go.type = "button";
  const cancel = el("button", "Cancel", "small-btn secondary-btn");
  cancel.type = "button";
  cancel.addEventListener("click", () => panel.remove());
  go.addEventListener("click", async () => {
    say("mem-error", "");
    const picked = boxes.filter((b) => b.checked).map((b) => b.value);
    if (!allBox.checked && !picked.length) { say("mem-error", "Pick at least one channel, or choose all channels."); return; }
    go.disabled = true;
    try {
      await apiFetch("/api/team/members/" + encodeURIComponent(m.uid) + "/channels", {
        method: "PATCH",
        body: { channels: allBox.checked ? null : picked },
      });
      panel.textContent = "Saved.";
      setTimeout(load, 700);
    } catch (err) {
      say("mem-error", err.message);
      go.disabled = false;
    }
  });
  acts.append(go, cancel);
  panel.appendChild(acts);
  row.after(panel);
}

// "All numbers" or "Numbers: A, B" for an agent row. Empty when the business has fewer than 2 numbers.
function coverText(m) {
  if (numberInfo.numbers.length < 2 || m.role !== "agent") return "";
  const c = numberInfo.byUid[m.uid];
  if (!c || !c.limited) return " · all numbers";
  const names = numberInfo.numbers.filter((n) => c.numberIds.includes(n.id)).map((n) => n.label);
  return " · numbers: " + (names.length ? names.join(", ") : "none");
}

function toggleNumbers(m, row) {
  const next = row.nextElementSibling;
  if (next && next.classList.contains("tm-move")) { const same = next.dataset.kind === "numbers"; next.remove(); if (same) return; }
  const c = numberInfo.byUid[m.uid] || { limited: false, numberIds: [] };
  const panel = el("div", undefined, "tm-move");
  panel.dataset.kind = "numbers";
  panel.appendChild(el("div", "Which WhatsApp numbers does this agent cover? They only see new and unassigned chats of these numbers. Chats already assigned to them stay theirs.", "tm-sub"));
  const all = el("label", undefined, "tm-chk");
  const allBox = el("input");
  allBox.type = "checkbox";
  allBox.checked = !c.limited;
  all.append(allBox, document.createTextNode(" All numbers"));
  panel.appendChild(all);
  const boxes = [];
  for (const n of numberInfo.numbers) {
    const l = el("label", undefined, "tm-chk");
    const b = el("input");
    b.type = "checkbox";
    b.value = n.id;
    b.checked = c.limited && c.numberIds.includes(n.id);
    b.disabled = allBox.checked;
    l.append(b, document.createTextNode(" " + n.label + (n.is_default ? " (default)" : "")));
    boxes.push(b);
    panel.appendChild(l);
  }
  allBox.addEventListener("change", () => { for (const b of boxes) { b.disabled = allBox.checked; if (allBox.checked) b.checked = false; } });
  const acts = el("div", undefined, "tm-acts");
  const go = el("button", "Save", "small-btn");
  go.type = "button";
  const cancel = el("button", "Cancel", "small-btn secondary-btn");
  cancel.type = "button";
  cancel.addEventListener("click", () => panel.remove());
  go.addEventListener("click", async () => {
    say("mem-error", "");
    const picked = boxes.filter((b) => b.checked).map((b) => b.value);
    if (!allBox.checked && !picked.length) { say("mem-error", "Pick at least one number, or choose all numbers."); return; }
    go.disabled = true;
    try {
      await apiFetch("/api/team/members/" + encodeURIComponent(m.uid) + "/numbers", {
        method: "PATCH",
        body: { numberIds: allBox.checked ? null : picked },
      });
      panel.textContent = "Saved.";
      setTimeout(load, 700);
    } catch (err) {
      say("mem-error", err.message);
      go.disabled = false;
    }
  });
  acts.append(go, cancel);
  panel.appendChild(acts);
  row.after(panel);
}

function canRemove(target) {
  if (target.role === "owner" || target.uid === you.uid) return false;
  return you.role === "owner" || (you.role === "manager" && target.role === "agent");
}

function renderMembers(members) {
  const box = $("members");
  box.textContent = "";
  for (const m of members) {
    const row = el("div", undefined, "tm-row");
    const who = el("div", undefined, "tm-who");
    const label = (m.display_name || m.email || m.uid) + (m.uid === you.uid ? " (you)" : "");
    who.append(el("div", label, "tm-name"), el("div", cap(m.role) + (m.email && m.display_name ? " · " + m.email : "") + (m.created_at ? " · joined " + when(m.created_at) : ""), "tm-sub"));
    if (m.role === "agent") {
      const pill = el("span", m.available ? "Available" : "Away", "tm-pill " + (m.available ? "on" : "off"));
      who.firstChild.appendChild(pill);
      const n = Number(m.open_chats) || 0;
      who.lastChild.textContent += " · " + n + " open chat" + (n === 1 ? "" : "s") + coverText(m) + channelText(m);
    }
    row.appendChild(who);
    const acts = el("div", undefined, "tm-acts");
    if ((Number(m.open_chats) || 0) > 0) {
      const mv = el("button", "Move chats", "small-btn secondary-btn");
      mv.type = "button";
      mv.addEventListener("click", () => toggleMove(m, row));
      acts.appendChild(mv);
    }
    if (m.role === "agent" && numberInfo.numbers.length >= 2) {
      const nb = el("button", "Numbers", "small-btn secondary-btn");
      nb.type = "button";
      nb.addEventListener("click", () => toggleNumbers(m, row));
      acts.appendChild(nb);
    }
    if (m.role === "agent" && channelInfo.channels.length >= 2) {
      const cb = el("button", "Channels", "small-btn secondary-btn");
      cb.type = "button";
      cb.addEventListener("click", () => toggleChannels(m, row));
      acts.appendChild(cb);
    }
    if (m.role === "agent") {
      const t = el("button", m.available ? "Set away" : "Set available", "small-btn secondary-btn");
      t.type = "button";
      t.addEventListener("click", () => setAvailable(m, !m.available, t));
      acts.appendChild(t);
    }
    if (you.role === "owner" && m.role !== "owner") {
      const sel = el("select");
      for (const r of ["manager", "agent"]) {
        const o = el("option", cap(r));
        o.value = r;
        if (r === m.role) o.selected = true;
        sel.appendChild(o);
      }
      sel.addEventListener("change", () => changeRole(m, sel));
      acts.appendChild(sel);
    }
    if (canRemove(m)) {
      const b = el("button", "Remove", "small-btn secondary-btn");
      b.type = "button";
      b.addEventListener("click", () => removeMember(m, b));
      acts.appendChild(b);
    }
    row.appendChild(acts);
    box.appendChild(row);
  }
}

function renderHandoff(h) {
  $("ho-in-on").checked = !!h.step_in_enabled;
  $("ho-in-min").value = h.step_in_minutes;
  $("ho-ret-on").checked = !!h.auto_return_enabled;
  $("ho-ret-min").value = h.auto_return_minutes;
}

async function loadHandoff() {
  try {
    const data = await apiFetch("/api/handoff");
    renderHandoff(data.handoff);
  } catch (err) {
    say("ho-error", err.message);
  }
}

$("ho-save").addEventListener("click", async () => {
  const btn = $("ho-save");
  say("ho-error", "");
  $("ho-ok").style.display = "none";
  btn.disabled = true;
  try {
    const data = await apiFetch("/api/handoff", {
      method: "PATCH",
      body: {
        step_in_enabled: $("ho-in-on").checked,
        step_in_minutes: Number($("ho-in-min").value),
        auto_return_enabled: $("ho-ret-on").checked,
        auto_return_minutes: Number($("ho-ret-min").value),
      },
    });
    renderHandoff(data.handoff);
    $("ho-ok").style.display = "block";
    loadActivity();
  } catch (err) {
    say("ho-error", err.message);
  } finally {
    btn.disabled = false;
  }
});

function renderRouting(r) {
  r = r || { mode: "off", max_open: 10, sticky: true };
  $("rt-mode").value = r.mode;
  $("rt-max").value = r.max_open;
  $("rt-sticky").checked = !!r.sticky;
}

$("rt-save").addEventListener("click", async () => {
  const btn = $("rt-save");
  say("rt-error", "");
  $("rt-ok").style.display = "none";
  btn.disabled = true;
  try {
    const data = await apiFetch("/api/routing", {
      method: "PATCH",
      body: { mode: $("rt-mode").value, max_open: Number($("rt-max").value), sticky: $("rt-sticky").checked },
    });
    renderRouting(data.routing);
    $("rt-ok").style.display = "block";
    await load(); // a saved "on" can hand out waiting chats, so refresh the workload
  } catch (err) {
    say("rt-error", err.message);
  } finally {
    btn.disabled = false;
  }
});

async function setAvailable(m, available, btn) {
  say("mem-error", "");
  btn.disabled = true;
  try {
    await apiFetch("/api/team/members/" + encodeURIComponent(m.uid) + "/availability", {
      method: "PATCH",
      body: { available },
    });
    await load();
  } catch (err) {
    say("mem-error", err.message);
    btn.disabled = false;
  }
}

function renderInvites(invites) {
  const box = $("invites");
  box.textContent = "";
  if (!invites.length) { box.appendChild(el("div", "No open invites.", "tm-sub")); return; }
  for (const i of invites) {
    const row = el("div", undefined, "tm-row");
    const who = el("div", undefined, "tm-who");
    who.append(el("div", cap(i.role) + " invite", "tm-name"), el("div", "Expires " + when(i.expires_at), "tm-sub"));
    row.appendChild(who);
    const canCancel = you.role === "owner" || (you.role === "manager" && i.role === "agent");
    if (canCancel) {
      const b = el("button", "Cancel", "small-btn secondary-btn");
      b.type = "button";
      b.addEventListener("click", () => cancelInvite(i, b));
      row.appendChild(b);
    }
    box.appendChild(row);
  }
}

$("inv-btn").addEventListener("click", async () => {
  const btn = $("inv-btn");
  say("inv-error", "");
  btn.disabled = true;
  try {
    const r = await apiFetch("/api/team/invites", { method: "POST", body: { role: $("inv-role").value } });
    lastCode = r.code;
    $("inv-code").textContent = r.code;
    $("inv-result").style.display = "block";
    load();
  } catch (err) {
    say("inv-error", err.message);
  } finally {
    btn.disabled = false;
  }
});

async function copy(text, btn) {
  const old = btn.textContent;
  try {
    await navigator.clipboard.writeText(text);
    btn.textContent = "Copied";
  } catch {
    btn.textContent = "Press and hold to copy";
  }
  setTimeout(() => { btn.textContent = old; }, 1800);
}
$("copy-code").addEventListener("click", (e) => copy(lastCode, e.target));
$("copy-link").addEventListener("click", (e) => copy(location.origin + "/pages/setup.html?code=" + encodeURIComponent(lastCode), e.target));

async function changeRole(m, sel) {
  say("mem-error", "");
  const next = sel.value;
  try {
    await apiFetch("/api/team/members/" + encodeURIComponent(m.uid), { method: "PATCH", body: { role: next } });
  } catch (err) {
    say("mem-error", err.message);
  }
  load();
}

async function removeMember(m, btn) {
  const name = m.display_name || m.email || "this person";
  const open = Number(m.open_chats) || 0;
  const note = open ? ` Their ${open} open chat${open === 1 ? "" : "s"} will be left unassigned (use Move chats first to hand them to someone).` : "";
  if (!confirm("Remove " + name + " from the team? They lose access at once." + note)) return;
  say("mem-error", "");
  btn.disabled = true;
  try {
    await apiFetch("/api/team/members/" + encodeURIComponent(m.uid), { method: "DELETE" });
  } catch (err) {
    say("mem-error", err.message);
  }
  load();
}

// Hand all of one person's open chats to someone else, or back to nobody.
function toggleMove(m, row) {
  const next = row.nextElementSibling;
  if (next && next.classList.contains("tm-move")) { next.remove(); return; }
  const panel = el("div", undefined, "tm-move");
  const n = Number(m.open_chats) || 0;
  panel.appendChild(el("div", `Move ${n} open chat${n === 1 ? "" : "s"} to:`, "tm-sub"));
  const sel = el("select");
  const none = el("option", "Nobody (back to the queue)");
  none.value = "";
  sel.appendChild(none);
  for (const o of allMembers) {
    if (o.uid === m.uid) continue;
    const opt = el("option", (o.display_name || o.email || o.uid) + " (" + o.role + ")");
    opt.value = o.uid;
    sel.appendChild(opt);
  }
  const acts = el("div", undefined, "tm-acts");
  const go = el("button", "Move", "small-btn");
  go.type = "button";
  const cancel = el("button", "Cancel", "small-btn secondary-btn");
  cancel.type = "button";
  cancel.addEventListener("click", () => panel.remove());
  go.addEventListener("click", async () => {
    say("mem-error", "");
    go.disabled = true;
    try {
      const r = await apiFetch("/api/team/members/" + encodeURIComponent(m.uid) + "/reassign", {
        method: "POST",
        body: { to: sel.value || null },
      });
      panel.textContent = r.moved + " chat" + (r.moved === 1 ? "" : "s") + " moved." +
        (r.skipped ? " " + r.skipped + " stayed because that agent does not cover their channel or WhatsApp number." : "");
      setTimeout(load, 900);
    } catch (err) {
      say("mem-error", err.message);
      go.disabled = false;
    }
  });
  acts.append(go, cancel);
  panel.append(sel, acts);
  row.after(panel);
}

const MARK = { true: ["Yes", "yes"], false: ["No", "no"], own: ["Own chats", "own"] };
function renderPerms(rows) {
  const box = $("perms");
  box.textContent = "";
  if (!rows.length) return;
  const table = el("table");
  const head = el("tr");
  for (const h of ["", "Owner", "Manager", "Agent"]) head.appendChild(el("th", h));
  table.appendChild(head);
  let group = "";
  for (const p of rows) {
    if (p.group !== group) {
      group = p.group;
      const g = el("tr", undefined, "grp");
      const c = el("td", group);
      c.colSpan = 4;
      g.appendChild(c);
      table.appendChild(g);
    }
    const tr = el("tr");
    tr.appendChild(el("td", p.label));
    for (const role of ["owner", "manager", "agent"]) {
      const [text, cls] = MARK[String(p[role])];
      tr.appendChild(el("td", text, cls));
    }
    table.appendChild(tr);
  }
  box.appendChild(table);
}

function sentence(a) {
  const who = a.actor_name || "Someone";
  const to = a.target_name || "someone";
  const d = a.detail || {};
  switch (a.action) {
    case "role_changed": return `${who} changed ${to} from ${d.from} to ${d.to}.`;
    case "member_removed": return `${who} removed ${to} (${d.role || "member"}).`;
    case "member_joined": return `${to} joined as ${d.role}.`;
    case "chats_moved": return `${who} moved ${d.count} chat${d.count === 1 ? "" : "s"} from ${to} to ${d.to ? a.to_name || "a team member" : "nobody"}.`;
    case "invite_created": return `${who} created a ${d.role} invite.`;
    case "invite_revoked": return `${who} cancelled an invite.`;
    case "routing_changed": return `${who} set automatic assignment to ${String(d.mode || "").replace("_", " ")}${d.mode !== "off" ? `, up to ${d.max_open} open chats each` : ""}.`;
    case "numbers_set": return d.all ? `${who} set ${to} to cover all numbers.` : `${who} limited ${to} to ${d.count} number${d.count === 1 ? "" : "s"}.`;
    case "channels_set": return d.all ? `${who} set ${to} to cover all channels.` : `${who} limited ${to} to ${d.count} channel${d.count === 1 ? "" : "s"}.`;
    case "customers_merged": return `${who} merged two contact profiles (${d.a || "one"} and ${d.b || "another"}) into one.`;
    case "customers_unmerged": return `${who} undid a profile merge.`;
    case "customers_auto_linked": return `A Telegram contact${d.name ? " was linked to " + d.name : " was linked to a WhatsApp profile"} automatically, using a phone number Telegram verified.`;
    case "assistant_set": return `${who} turned the automatic replies ${d.enabled ? "on" : "off"} for ${d.channel === "web" ? "website chat" : d.channel === "telegram" ? "Telegram" : "WhatsApp"}.`;
    case "commerce_set": return `${who} changed the order settings (${Object.keys(d.changes || {}).map((k) => ({ enabled: "orders", require_address: "address required", min_order: "smallest order", browse_enabled: "product menu", browse_meta: "catalogue messages", chat_orders: "ordering in chat", browse_keywords: "menu words", notify_customers: "order updates to customers", notify_statuses: "which updates customers get", notify_template: "update template" }[k] || k)).join(", ") || "settings"}).`;
    case "order_pay_link": return `${who} ${d.sent ? "sent" : "made"} an online payment link for an order.`;
    case "api_key_created": return `${who} created an API key${d.name ? " named " + d.name : ""}${d.write ? " (read and write)" : " (read only)"}.`;
    case "api_key_revoked": return `${who} revoked an API key.`;
    case "hook_created": return `${who} created an inbound hook${d.name ? " named " + d.name : ""}.`;
    case "hook_revoked": return `${who} removed an inbound hook.`;
    case "contacts_exported": return `${who} downloaded the contacts file (${d.count} contacts).`;
    case "orders_exported": return `${who} downloaded the ${d.what === "lines" ? "order lines" : "orders"} file (${d.count} ${d.what === "lines" ? "lines" : "orders"}).`;
    case "chats_exported": return `${who} downloaded the chats summary file (${d.count} chats).`;
    case "leads_exported": return `${who} downloaded the leads file (${d.count} leads).`;
    case "gaps_exported": return `${who} downloaded the unanswered questions file (${d.count} questions).`;
    case "business_exported": return `${who} downloaded all the business data.`;
    case "online_pay_set": return `${who} turned online payment ${d.enabled ? "on" : "off"}.`;
    case "handoff_set": return `${who} changed the handoff settings: the assistant ${d.step_in_enabled ? `steps in after ${d.step_in_minutes} minutes` : "does not step in"}, and a quiet chat ${d.auto_return_enabled ? `goes back to it after ${d.auto_return_minutes} minutes` : "is not handed back"}.`;
    case "order_assigned": return d.to ? `${who} assigned order #${d.order_no} to ${to}.` : `${who} took order #${d.order_no} off ${to}.`;
    case "availability_set": return `${who} set ${to} ${d.available ? "Available" : "Away"}.`;
    default: return `${who}: ${a.action}.`;
  }
}

async function loadActivity() {
  const box = $("activity");
  try {
    const rows = await apiFetch("/api/team/activity?limit=20");
    box.textContent = "";
    if (!rows.length) { box.appendChild(el("div", "Nothing yet.", "tm-sub")); return; }
    for (const a of rows) {
      const r = el("div", undefined, "tm-act-row");
      r.append(el("span", sentence(a)), el("span", new Date(a.created_at).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }), "tm-sub"));
      box.appendChild(r);
    }
  } catch (err) {
    box.textContent = err.message;
  }
}

async function cancelInvite(i, btn) {
  btn.disabled = true;
  try {
    await apiFetch("/api/team/invites/" + encodeURIComponent(i.id), { method: "DELETE" });
  } catch (err) {
    say("mem-error", err.message);
  }
  load();
}
