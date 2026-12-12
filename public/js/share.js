// Save to Knowledge. Two ways in:
//  - Share Target (manifest "share_target"): text or a link shared from another app, in the URL.
//  - File Handlers (manifest "file_handlers", desktop): a PDF or TXT opened with BizMate, via launchQueue.
// A link is read like on the Knowledge page; a file or long text is condensed by the server; short text is used as is.
import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { firebaseConfig } from "./firebase-config.js";
import { apiFetch } from "./api.js";
import { readFileText } from "./fileText.js";

if (getApps().length === 0) initializeApp(firebaseConfig);

const $ = (id) => document.getElementById(id);
const statusEl = $("share-status");
const errEl = $("share-error");
const LONG_TEXT = 1500;
let handled = false;

function fail(msg, needSignIn) {
  statusEl.textContent = "";
  errEl.textContent = msg;
  errEl.classList.add("visible");
  if (needSignIn) $("share-signin").style.display = "block";
}
function failFrom(err) {
  const signedOut = /not signed in|session has expired/i.test((err && err.message) || "");
  fail((err && err.message) || "Could not read what you shared.", signedOut);
}

function firstUrl(s) {
  const m = String(s || "").match(/https?:\/\/[^\s<>"']+/i);
  return m ? m[0] : "";
}

// Shows the text for review and wires the Save button.
function present(content, sourceUrl, note) {
  if (!content.trim()) return fail("Could not find any text in what you shared.");
  errEl.classList.remove("visible");
  statusEl.textContent = "";
  $("share-text").value = content;
  $("share-src").textContent = (note ? note + " " : "") + (sourceUrl ? "From " + sourceUrl : "");
  $("share-edit").style.display = "block";
  $("share-save").onclick = async () => {
    const body = $("share-text").value.trim();
    if (!body) return fail("There is nothing to save.");
    const btn = $("share-save");
    btn.disabled = true;
    errEl.classList.remove("visible");
    try {
      await apiFetch("/api/knowledge", {
        method: "POST",
        body: sourceUrl ? { type: "instruction", content: body, source_url: sourceUrl } : { type: "instruction", content: body },
      });
      $("share-edit").style.display = "none";
      statusEl.textContent = "Saved. Your assistant can use it now.";
      $("share-done").style.display = "block";
    } catch (err) {
      btn.disabled = false;
      fail(err.message || "Could not save. Try again.");
    }
  };
}

async function fromShare(q) {
  const title = (q.get("title") || "").trim();
  const text = (q.get("text") || "").trim();
  const url = firstUrl((q.get("url") || "").trim()) || firstUrl(text);
  // Android often puts the link inside "text". Anything left once the link is removed is the person's own words.
  const rest = url ? text.replace(url, "").trim() : text;
  try {
    if (url) {
      statusEl.textContent = "Reading the page…";
      const r = await apiFetch("/api/knowledge/import-url", { method: "POST", body: { url } });
      present(r.text || "", r.url || url, r.truncated ? "The page was long, so only the first part was used." : "");
    } else if (rest.length > LONG_TEXT) {
      statusEl.textContent = "Reading the text…";
      const r = await apiFetch("/api/knowledge/import-text", { method: "POST", body: { text: rest, name: title || "Shared text" } });
      present(r.text || "", "", r.truncated ? "The text was long, so only the first part was used." : "");
    } else {
      present((title && !rest.startsWith(title) ? title + "\n\n" : "") + rest, "", "");
    }
  } catch (err) {
    failFrom(err);
  }
}

async function fromFile(file) {
  try {
    statusEl.textContent = "Reading " + file.name + "…";
    const text = await readFileText(file);
    const r = await apiFetch("/api/knowledge/import-text", { method: "POST", body: { text, name: file.name } });
    present(r.text || "", "", r.truncated ? "The file was long, so only the first part was used." : "");
  } catch (err) {
    failFrom(err);
  }
}

(function start() {
  const q = new URLSearchParams(location.search);
  const sharedSomething = q.get("title") || q.get("text") || q.get("url");

  if ("launchQueue" in window) {
    window.launchQueue.setConsumer(async (params) => {
      if (handled || !params || !params.files || !params.files.length) return;
      handled = true;
      try {
        await fromFile(await params.files[0].getFile());
      } catch (err) {
        failFrom(err);
      }
    });
  }

  if (sharedSomething) {
    handled = true;
    fromShare(q);
    return;
  }
  // Opened with no text and no link: a file launch may still be about to arrive.
  setTimeout(() => {
    if (!handled) fail("Nothing was shared. Share some text or a link to BizMate, or open a PDF or TXT file with BizMate.");
  }, 1500);
})();
