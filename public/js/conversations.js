import { firebaseConfig } from "./firebase-config.js";
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { apiFetch } from "./api.js";
import { statusLabel } from "./human-phase.js?v=2";

initializeApp(firebaseConfig);
onAuthStateChanged(getAuth(), (user) => {
  if (!user) window.location.href = "../login.html";
  else start();
});

// The inbox opens on the view that fits the person: an agent on their own
// chats (or on the unassigned ones when they have none), owner and manager on all.
async function start() {
  loadFollowUps();
  await loadCounts(true);
  loadConversations();
  loadNumbers();
  loadChannels();
  if (role !== "agent") loadPeople();
  else loadAvailability();
}

// An agent's Available switch. While Away they get no automatic chats and no push
// for chats nobody holds yet. Chats they already hold stay theirs.
const availBar = document.getElementById("avail-bar");
const availText = document.getElementById("avail-text");
const availBtn = document.getElementById("avail-btn");
const availError = document.getElementById("avail-error");
let availNow = true;
const AUTO_TEXT = { round_robin: "New chats are shared out in turn.", least_busy: "New chats go to whoever has the fewest open chats.", off: "" };

async function loadAvailability() {
  try {
    const d = await apiFetch("/api/availability");
    if (d.you.role !== "agent") return;
    availNow = d.you.available;
    const open = d.you.open_chats;
    const cap = d.routing.mode !== "off" ? ` of ${d.routing.max_open}` : "";
    availText.textContent =
      (availNow ? "You are available. " : "You are away: no new chats are assigned to you. ") +
      `${open}${cap} open chat${open === 1 && !cap ? "" : "s"}. ` +
      (AUTO_TEXT[d.routing.mode] || "");
    availBtn.textContent = availNow ? "Go away" : "I am available";
    availBar.style.display = "block";
  } catch (err) {
    console.error(err);
  }
}

availBtn.addEventListener("click", async () => {
  availError.textContent = "";
  availError.classList.remove("visible");
  availBtn.disabled = true;
  try {
    await apiFetch("/api/availability", { method: "PATCH", body: { available: !availNow } });
    await loadAvailability();
    await loadCounts();
    loadConversations();
  } catch (err) {
    availError.textContent = err.message;
    availError.classList.add("visible");
  } finally {
    availBtn.disabled = false;
  }
});

const listEl = document.getElementById("conv-list");
const emptyState = document.getElementById("empty-state");
const simForm = document.getElementById("simulate-form");
const simBtn = document.getElementById("simulate-btn");
const simError = document.getElementById("sim-error");

const followCard = document.getElementById("followups-card");
const followList = document.getElementById("followups-list");

// Reminders that are due now. Based on the time, so it shows even if the push never arrived.
async function loadFollowUps() {
  try {
    const list = await apiFetch("/api/reminders/due");
    followList.innerHTML = "";
    followCard.style.display = list.length ? "block" : "none";
    for (const r of list) {
      const a = document.createElement("a");
      a.href = `conversation.html?id=${r.conversation_id}`;
      a.className = "conv-item";
      a.innerHTML = `
        <div class="conv-top">
          <span class="conv-name">${escapeHtml(r.customer_name || "Customer")}</span>
          <span class="conv-time">${escapeHtml(formatTime(r.due_at))}</span>
        </div>
        ${r.note ? `<div class="conv-preview">${escapeHtml(r.note)}</div>` : ""}`;
      followList.appendChild(a);
    }
  } catch (err) {
    console.error(err);
  }
}

let allConversations = [];
let role = "";
let myUid = "";
let view = "all";
const tabsEl = document.getElementById("inbox-tabs");
const personFilter = document.getElementById("person-filter");
const searchInput = document.getElementById("conv-search");
const statusFilter = document.getElementById("status-filter");
const intentFilter = document.getElementById("intent-filter");
const tagFilter = document.getElementById("tag-filter");
const numberFilter = document.getElementById("number-filter");
let numbers = []; // D2: connected numbers, only used when the business has more than one
const channelFilter = document.getElementById("channel-filter");
let channels = []; // E1: channels this business has chats on, only used when there are two or more
const countEl = document.getElementById("conv-count");
const clearLink = document.getElementById("conv-clear");
const EMPTY_TEXT = emptyState.textContent;
let requestId = 0;
let searchTimer = null;

function filterQuery(withView = false) {
  const p = new URLSearchParams();
  if (withView && view) p.set("view", view);
  if (personFilter.value && role !== "agent") p.set("assignee", personFilter.value);
  const q = searchInput.value.trim();
  if (q) p.set("q", q);
  if (statusFilter.value) p.set("status", statusFilter.value);
  if (intentFilter.value) p.set("intent", intentFilter.value);
  if (tagFilter.value) p.set("tag", tagFilter.value);
  if (numberFilter.value) p.set("number", numberFilter.value);
  if (channelFilter.value) p.set("channel", channelFilter.value);
  return p.toString();
}

// The tag list comes from the unfiltered list, so it never shrinks while filtering.
function fillTags(list) {
  const keep = tagFilter.value;
  const tags = [...new Set(list.flatMap((c) => (c.customer && c.customer.tags) || []))].sort((a, b) => a.localeCompare(b));
  tagFilter.innerHTML = '<option value="">Tag</option>';
  for (const t of tags) {
    const o = document.createElement("option");
    o.value = t;
    o.textContent = t;
    tagFilter.appendChild(o);
  }
  if (keep && tags.includes(keep)) tagFilter.value = keep;
}

function applyFilter() {
  loadConversations();
}
searchInput.addEventListener("input", () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(applyFilter, 350);
});
for (const el of [statusFilter, intentFilter, tagFilter, personFilter, numberFilter, channelFilter]) el.addEventListener("change", applyFilter);
clearLink.addEventListener("click", (e) => {
  e.preventDefault();
  searchInput.value = "";
  statusFilter.value = "";
  intentFilter.value = "";
  tagFilter.value = "";
  personFilter.value = "";
  numberFilter.value = "";
  channelFilter.value = "";
  applyFilter();
});

// Tab counts (open chats) and who is asking. The first call also picks the starting view.
async function loadCounts(first = false) {
  try {
    const c = await apiFetch("/api/conversations/counts");
    role = (c.you && c.you.role) || role;
    myUid = (c.you && c.you.uid) || myUid;
    document.getElementById("cnt-mine").textContent = ` ${c.mine}`;
    document.getElementById("cnt-unassigned").textContent = ` ${c.unassigned}`;
    document.getElementById("cnt-all").textContent = ` ${c.all}`;
    // An agent works from Mine and Unassigned. "All" is for owner and manager.
    document.getElementById("tab-all").style.display = role === "agent" ? "none" : "";
    personFilter.style.display = role === "agent" ? "none" : "";
    if (first) {
      view = role === "agent" ? (c.mine === 0 && c.unassigned > 0 ? "unassigned" : "mine") : "all";
      markTab();
    }
  } catch (err) {
    console.error(err);
    if (first) {
      view = "all";
      markTab();
    }
  }
}

// D2: with two or more numbers the inbox gets a Number filter and each chat shows its number.
async function loadNumbers() {
  try {
    const list = await apiFetch("/api/conversations/numbers");
    numbers = Array.isArray(list) ? list : [];
  } catch (err) {
    console.error(err);
    numbers = [];
  }
  const keep = numberFilter.value;
  numberFilter.innerHTML = '<option value="">Number</option>';
  for (const n of numbers) {
    const o = document.createElement("option");
    o.value = n.id;
    o.textContent = n.label;
    numberFilter.appendChild(o);
  }
  numberFilter.value = numbers.some((n) => n.id === keep) ? keep : "";
  numberFilter.style.display = numbers.length > 1 ? "" : "none";
  if (allConversations.length) renderList(allConversations);
}

// E1: with two or more channels the inbox gets a Channel filter and each chat shows its channel.
// With only WhatsApp nothing is shown, so the inbox looks exactly as before.
async function loadChannels() {
  try {
    const list = await apiFetch("/api/conversations/channels");
    channels = Array.isArray(list) ? list : [];
  } catch (err) {
    console.error(err);
    channels = [];
  }
  const keep = channelFilter.value;
  channelFilter.innerHTML = '<option value="">Channel</option>';
  for (const ch of channels) {
    const o = document.createElement("option");
    o.value = ch.id;
    o.textContent = ch.label;
    channelFilter.appendChild(o);
  }
  channelFilter.value = channels.some((x) => x.id === keep) ? keep : "";
  channelFilter.style.display = channels.length > 1 ? "" : "none";
  if (allConversations.length) renderList(allConversations);
}

function channelBadge(c) {
  if (channels.length < 2) return "";
  const ch = channels.find((x) => x.id === (c.channel || "whatsapp"));
  return ch ? `<span class="assign-badge">${escapeHtml(ch.label)}</span>` : "";
}

// The number a chat uses. No number on the chat means the business default.
function numberBadge(c) {
  if (numbers.length < 2) return "";
  const n = numbers.find((x) => x.id === c.number_id) || numbers.find((x) => x.is_default);
  return n ? `<span class="assign-badge">${escapeHtml(n.label)}</span>` : "";
}

// People for the Person filter (owner and manager). Agents never call this.
async function loadPeople() {
  try {
    const t = await apiFetch("/api/team");
    const keep = personFilter.value;
    personFilter.innerHTML = '<option value="">Person</option>';
    for (const m of t.members || []) {
      const o = document.createElement("option");
      o.value = m.uid;
      o.textContent = personLabel(m);
      personFilter.appendChild(o);
    }
    personFilter.value = keep;
  } catch (err) {
    console.error(err);
  }
}

function personLabel(m) {
  const n = (m.display_name || "").trim() || String(m.email || "").split("@")[0] || "Team member";
  return n;
}

function markTab() {
  for (const b of tabsEl.querySelectorAll("button")) b.classList.toggle("active", b.dataset.view === view);
}
tabsEl.addEventListener("click", (e) => {
  const b = e.target.closest("button[data-view]");
  if (!b || b.dataset.view === view) return;
  view = b.dataset.view;
  markTab();
  applyFilter();
});

const VIEW_EMPTY = {
  mine: "Nothing is assigned to you.",
  unassigned: "No unassigned conversations.",
};

async function loadConversations() {
  const id = ++requestId;
  const qs = filterQuery();
  const fullQs = filterQuery(true);
  try {
    const list = await apiFetch("/api/conversations" + (fullQs ? "?" + fullQs : ""));
    if (id !== requestId) return; // a newer search is already running
    allConversations = list;
    // With no search or filter on, the tag list is built from the current view.
    if (!qs) fillTags(list);
    loadCounts();
    const n = list.length;
    countEl.textContent = qs
      ? `${n} found${n >= 500 ? " (showing the newest 500)" : ""}.`
      : `${n} conversation${n === 1 ? "" : "s"}${n >= 500 ? " (showing the newest 500)" : ""}.`;
    clearLink.style.display = qs ? "inline" : "none";
    emptyState.textContent = qs ? "No conversations match." : VIEW_EMPTY[view] || EMPTY_TEXT;
    renderList(list);
  } catch (err) {
    if (id !== requestId) return;
    console.error(err);
    countEl.textContent = `Could not load: ${err.message}`;
  }
}

function renderList(conversations) {
  listEl.innerHTML = "";
  emptyState.style.display = conversations.length === 0 ? "block" : "none";

  for (const c of conversations) {
    const name = c.customer?.name || c.customer?.whatsapp_number || ({ web: "Web visitor", telegram: "Telegram contact" }[c.channel] ? { web: "Web visitor", telegram: "Telegram contact" }[c.channel] + " " + String(c.external_id || "").slice(-4) : "Unknown customer");
    const time = c.last_message_at ? formatTime(c.last_message_at) : "";
    const a = document.createElement("a");
    a.href = `conversation.html?id=${c.id}`;
    a.className = "conv-item";
    a.innerHTML = `
      <div class="conv-top">
        <span class="conv-name">${escapeHtml(name)}</span>
        <span class="conv-time">${escapeHtml(time)}</span>
      </div>
      <div class="conv-preview">${escapeHtml(c.last_message_preview || "")}</div>
      <span class="status-badge ${c.status}">${escapeHtml(statusLabel(c))}</span>
      ${assignBadge(c)}
      ${channelBadge(c)}
      ${numberBadge(c)}
      ${c.intent ? `<span class="status-badge ${c.intent === "complaint" ? "human" : ""}">${escapeHtml(c.intent)}</span>` : ""}
    `;
    listEl.appendChild(a);
  }
}

// Who has the chat. "You" for your own, the name for anyone else, "Unassigned" for nobody.
function assignBadge(c) {
  if (!c.assigned_to) return '<span class="assign-badge free">Unassigned</span>';
  if (c.assigned_to === myUid) return '<span class="assign-badge mine">You</span>';
  return `<span class="assign-badge">${escapeHtml(c.assigned_name || "Team member")}</span>`;
}

simForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  simError.classList.remove("visible");
  simBtn.disabled = true;

  try {
    const result = await apiFetch("/api/dev/simulate-message", {
      method: "POST",
      body: {
        whatsappNumber: document.getElementById("whatsapp-number").value,
        customerName: document.getElementById("customer-name").value,
        message: document.getElementById("sim-message").value,
      },
    });
    document.getElementById("sim-message").value = "";
    await loadConversations();
    if (result.conversation?.id) {
      window.location.href = `conversation.html?id=${result.conversation.id}`;
    }
  } catch (err) {
    simError.textContent = err.message;
    simError.classList.add("visible");
  } finally {
    simBtn.disabled = false;
  }
});

function formatTime(iso) {
  const d = new Date(iso);
  return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}
function escapeHtml(str) {
  return String(str ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
