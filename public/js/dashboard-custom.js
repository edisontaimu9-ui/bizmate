// J11: custom dashboard on the My Business page (owner and manager). Each person picks tiles, their order and one
// date range; it is saved for that person only. No saved layout = the standard dashboard, exactly as before.
// Every tile is a short summary of a report that already exists (GET /api/dashboard/tile). All text goes in with
// textContent, never innerHTML.

const $ = (id) => document.getElementById(id);
const STANDARD = ["sales", "channels"]; // what the standard dashboard shows, the starting point when someone first customises
const LINK_NAME = { "sales.html": "the Sales page", "team.html": "the Team page" };

function el(tag, text, cls) {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

function button(text, onClick, cls = "small-btn secondary-btn") {
  const b = el("button", text, cls);
  b.type = "button";
  b.addEventListener("click", onClick);
  return b;
}

function cell(value, label) {
  const d = el("div");
  d.append(el("b", value), document.createTextNode(label));
  return d;
}

// Runs the jobs a few at a time, so a dashboard of 12 tiles does not open 12 requests at once.
async function pool(jobs, size) {
  let next = 0;
  const run = async () => { while (next < jobs.length) await jobs[next++](); };
  await Promise.all(Array.from({ length: Math.min(size, jobs.length) }, run));
}

export async function initCustomDashboard(apiFetch) {
  const box = $("cd");
  if (!box) return false;
  let layout;
  try {
    layout = await apiFetch("/api/dashboard/layout");
  } catch (err) {
    box.style.display = "none"; // agents (403) and failures: the standard dashboard stays
    return false;
  }
  const byId = new Map(layout.catalog.map((t) => [t.id, t]));
  if (!layout.saved && !layout.catalog.some((t) => t.available)) {
    box.style.display = "none"; // nothing in this plan to pick
    return false;
  }

  let editing = false;
  let draft = null; // { tiles, days } while the editor is open

  const tilesBox = $("cd-tiles"), editor = $("cd-editor"), err = $("cd-error"), range = $("cd-range"), title = $("cd-title");
  const showError = (msg) => { err.textContent = msg || ""; err.classList.toggle("visible", !!msg); };

  function drawTiles() {
    tilesBox.replaceChildren();
    for (const id of layout.tiles) {
      const meta = byId.get(id);
      if (!meta) continue;
      const card = el("div", undefined, "cs");
      card.append(el("h3", meta.label), el("div", `Last ${layout.days} days`, "cs-sub"));
      const body = el("div", "Loading…", "cs-sub");
      card.append(body);
      tilesBox.append(card);
      card._load = async () => {
        try {
          const t = await apiFetch(`/api/dashboard/tile?id=${encodeURIComponent(id)}&days=${layout.days}`);
          const grid = el("div", undefined, "cs-grid");
          for (const s of t.stats) grid.append(cell(s.value, s.label));
          body.replaceWith(grid);
          if (t.note) grid.after(el("div", t.note, "cs-sub"));
          const name = LINK_NAME[t.link] || "its page";
          const a = el("a", `Full report on ${name}`, "cd-link");
          a.href = t.link;
          card.append(a);
        } catch (e) {
          body.textContent = e && e.message ? e.message : "This tile could not be loaded.";
        }
      };
    }
    const jobs = [...tilesBox.children].map((c) => c._load).filter(Boolean);
    pool(jobs, 4);
  }

  function drawHead() {
    const saved = layout.saved;
    title.textContent = saved ? "Your dashboard" : "Make this dashboard yours";
    range.style.display = saved && !editing ? "" : "none";
    range.value = String(layout.days);
    $("cd-edit").textContent = saved ? "Customise" : "Choose tiles";
    $("cd-edit").style.display = editing ? "none" : "";
    $("cd-sub").textContent = saved
      ? "Tiles, order and date range are saved for you only."
      : "Pick the tiles you want, their order and the date range. Until you do, the standard dashboard stays as it is.";
  }

  function drawEditor() {
    editor.replaceChildren();
    if (!editing) { editor.style.display = "none"; return; }
    editor.style.display = "";
    const chosen = el("div", undefined, "cd-chosen");
    chosen.append(el("div", `Your tiles (${draft.tiles.length} of ${layout.max})`, "cd-h"));
    if (!draft.tiles.length) chosen.append(el("div", "No tiles yet. Add one below.", "cs-sub"));
    draft.tiles.forEach((id, i) => {
      const meta = byId.get(id);
      const row = el("div", undefined, "cd-row");
      row.append(el("span", meta ? meta.label : id, "cd-name"));
      const acts = el("span", undefined, "cd-acts");
      const up = button("Up", () => { [draft.tiles[i - 1], draft.tiles[i]] = [draft.tiles[i], draft.tiles[i - 1]]; drawEditor(); });
      const down = button("Down", () => { [draft.tiles[i + 1], draft.tiles[i]] = [draft.tiles[i], draft.tiles[i + 1]]; drawEditor(); });
      up.disabled = i === 0;
      down.disabled = i === draft.tiles.length - 1;
      acts.append(up, down, button("Remove", () => { draft.tiles.splice(i, 1); drawEditor(); }));
      row.append(acts);
      chosen.append(row);
    });
    editor.append(chosen);

    const add = el("div", undefined, "cd-add");
    add.append(el("div", "Add a tile", "cd-h"));
    let group = "";
    for (const t of layout.catalog) {
      if (draft.tiles.includes(t.id)) continue;
      if (t.group !== group) { group = t.group; add.append(el("div", group, "cd-group")); }
      const row = el("div", undefined, "cd-row");
      const txt = el("span", undefined, "cd-name");
      txt.append(el("b", t.label), el("span", t.available ? t.about : `${t.about} Not in your plan.`, "cs-sub"));
      const b = button("Add", () => {
        if (draft.tiles.length >= layout.max) { showError(`You can have up to ${layout.max} tiles.`); return; }
        showError("");
        draft.tiles.push(t.id);
        drawEditor();
      });
      b.disabled = !t.available;
      row.append(txt, b);
      add.append(row);
    }
    editor.append(add);

    const bar = el("div", undefined, "cd-bar");
    const sel = el("select");
    for (const d of [7, 30, 90]) { const o = el("option", `Last ${d} days`); o.value = String(d); sel.append(o); }
    sel.value = String(draft.days);
    sel.addEventListener("change", () => { draft.days = Number(sel.value); });
    const save = button("Save", async () => {
      showError("");
      if (!draft.tiles.length) { showError("Pick at least one tile, or use the standard dashboard."); return; }
      save.disabled = true;
      try {
        await apiFetch("/api/dashboard/layout", { method: "POST", body: { tiles: draft.tiles, days: draft.days } });
        layout.saved = true;
        layout.tiles = [...draft.tiles];
        layout.days = draft.days;
        editing = false;
        $("ss").style.display = "none";
        $("cs").style.display = "none";
        redraw();
      } catch (e) {
        showError(e.message || "Could not save.");
        save.disabled = false;
      }
    }, "small-btn");
    bar.append(sel, save, button("Cancel", () => { editing = false; showError(""); redraw(); }));
    if (layout.saved) {
      bar.append(button("Use the standard dashboard", async () => {
        try {
          await apiFetch("/api/dashboard/layout/reset", { method: "POST", body: {} });
          window.location.reload();
        } catch (e) { showError(e.message || "Could not reset."); }
      }));
    }
    editor.append(bar);
  }

  function redraw() {
    drawHead();
    drawEditor();
    tilesBox.style.display = layout.saved && !editing ? "" : "none";
    if (layout.saved && !editing) drawTiles();
  }

  // onclick and onchange (not addEventListener) so a second init on the same page replaces the handlers instead of stacking them
  $("cd-edit").onclick = () => {
    const keep = layout.tiles.filter((id) => byId.has(id));
    const start = layout.saved ? keep : STANDARD.filter((id) => byId.get(id) && byId.get(id).available);
    draft = { tiles: [...start], days: layout.saved ? layout.days : 7 };
    editing = true;
    showError("");
    redraw();
  };
  range.onchange = async () => {
    const before = layout.days;
    layout.days = Number(range.value);
    showError("");
    try {
      await apiFetch("/api/dashboard/layout", { method: "POST", body: { tiles: layout.tiles, days: layout.days } });
    } catch (e) {
      layout.days = before;
      range.value = String(before);
      showError(e.message || "Could not save the date range.");
      return;
    }
    drawTiles();
  };

  box.style.display = "";
  redraw();
  return layout.saved;
}
