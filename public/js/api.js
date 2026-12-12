import { API_BASE_URL } from "./firebase-config.js";
import { saveSyncCreds } from "./bg-sync.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";

export const NETWORK_MSG = "No internet connection. Check your network and try again.";
const SESSION_MSG = "Your session has expired. Please sign in again.";

function networkError() {
  const e = new Error(NETWORK_MSG);
  e.isNetwork = true;
  return e;
}

export async function apiFetch(path, { method = "GET", body } = {}) {
  if (typeof navigator !== "undefined" && navigator.onLine === false) throw networkError();

  const auth = getAuth();
  // Wait for Firebase to finish restoring the saved session; currentUser is
  // briefly null right after a page load even when the user IS signed in.
  await auth.authStateReady();
  const user = auth.currentUser;
  if (!user) throw new Error("Not signed in — please sign in again");

  let idToken;
  try {
    idToken = await user.getIdToken();
  } catch (err) {
    const code = (err && err.code) || "";
    if (code.includes("network-request-failed")) throw networkError();
    throw new Error(SESSION_MSG);
  }

  saveSyncCreds(user); // lets the service worker check in the background (Periodic Sync)

  let res;
  try {
    res = await fetch(`${API_BASE_URL}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${idToken}`,
        "Content-Type": "application/json",
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    // fetch only rejects when the request never got an answer (offline, DNS, dropped signal).
    throw networkError();
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}
