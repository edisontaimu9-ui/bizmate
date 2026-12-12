import { API_BASE_URL } from "./firebase-config.js";
import { saveSyncCreds, queueWrite } from "./bg-sync.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";

export const NETWORK_MSG = "No internet connection. Check your network and try again.";
const SESSION_MSG = "Your session has expired. Please sign in again.";

const QUEUED_MSG = "No connection. Saved on this phone and it will be sent when you are back online.";

function networkError() {
  const e = new Error(NETWORK_MSG);
  e.isNetwork = true;
  return e;
}

// A safe edit made offline is kept and sent later (Background Sync). The caller still gets an error,
// with queued = true, so it does not pretend the change already reached the server.
async function offlineError(path, method, body) {
  if (method !== "GET" && (await queueWrite(path, method, body))) {
    const e = new Error(QUEUED_MSG);
    e.isNetwork = true;
    e.queued = true;
    return e;
  }
  return networkError();
}

export async function apiFetch(path, { method = "GET", body } = {}) {
  if (typeof navigator !== "undefined" && navigator.onLine === false) throw await offlineError(path, method, body);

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
    if (code.includes("network-request-failed")) throw await offlineError(path, method, body);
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
    throw await offlineError(path, method, body);
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}
