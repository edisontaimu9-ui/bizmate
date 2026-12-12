// Share Target: text or a link shared from another app lands here (manifest "share_target").
// A link is read like on the Knowledge page; plain text is used as it is (long text is condensed by the server).
import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { firebaseConfig } from "./firebase-config.js";
import { apiFetch } from "./api.js";

if (getApps().length === 0) initializeApp(firebaseConfig);

const $ = (id) => document.getElementById(id);
const statusEl = $("share-status");
const errEl = $("share-error");
const LONG_TEXT = 1500;

function fail(msg, needSignIn) {
  statusEl.textContent = "";
  errEl.textContent = msg;
  errEl.classList.add("visible");
  if (needSignIn) $("share-signin").style.display = "block";
}

function firstUrl(s) {
  const m = String(s || "").match(/https?:\/\/[^\s<>"']+/i);
  return m ? m[0] : "";
}

(async function () {
  const q = new URLSearchParams(location.search);
  const title = (q.get("title") || "").trim();
  const text = (q.get("text") || "").trim();
  const sharedUrl = (q.get("url") || "").trim();
  const url = firstUrl(sharedUrl) || firstUrl(text);
  // Android often puts the link inside "text". Anything left once the link is removed is the person's own words.
  const rest = url ? text.replace(url, "").trim() : text;

  if (!title && !text && !url) {
    return fail("Nothing was shared. Share some text or a link to BizMate from another app.");
  }

  let content = "";
  let sourceUrl = "";
  try {
    if (url) {
      statusEl.textContent = "Reading the page…";
      const r = await apiFetch("/api/knowledge/import-url", { method: "POST", body: { url } });
      content = r.text || "";
      sourceUrl = r.url || url;
      if (r.truncated) $("share-src").textContent = "The page was long, so only the first part was used. ";
    } else if (rest.length > LONG_TEXT) {
      statusEl.textContent = "Reading the text…";
      const r = await apiFetch("/api/knowledge/import-text", { method: "POST", body: { text: rest, name: title || "Shared text" } });
      content = r.text || "";
    } else {
      content = (title && !rest.startsWith(title) ? title + "\n\n" : "") + rest;
    }
  } catch (err) {
    const signedOut = /not signed in|session has expired/i.test(err.message || "");
    return fail(err.message || "Could not read what you shared.", signedOut);
  }

  if (!content.trim()) return fail("Could not find any text in what you shared.");

  statusEl.textContent = "";
  $("share-text").value = content;
  if (sourceUrl) $("share-src").textContent += "From " + sourceUrl;
  $("share-edit").style.display = "block";

  $("share-save").addEventListener("click", async () => {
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
  });
})();
