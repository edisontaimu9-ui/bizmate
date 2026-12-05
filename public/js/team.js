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
    renderRouting(data.routing);
    renderMembers(data.members);
    renderInvites(data.invites);
  } catch (err) {
    // An agent has no business on this page: nav.js moves them, this covers a slow redirect.
    $("members").textContent = err.message;
    $("invites").textContent = "";
  }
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
      who.lastChild.textContent += " · " + n + " open chat" + (n === 1 ? "" : "s");
    }
    row.appendChild(who);
    const acts = el("div", undefined, "tm-acts");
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
  if (!confirm("Remove " + name + " from the team? They lose access at once.")) return;
  say("mem-error", "");
  btn.disabled = true;
  try {
    await apiFetch("/api/team/members/" + encodeURIComponent(m.uid), { method: "DELETE" });
  } catch (err) {
    say("mem-error", err.message);
  }
  load();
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
