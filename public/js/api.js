import { API_BASE_URL } from "./firebase-config.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";

export async function apiFetch(path, { method = "GET", body } = {}) {
  const auth = getAuth();
  // Wait for Firebase to finish restoring the saved session; currentUser is
  // briefly null right after a page load even when the user IS signed in.
  await auth.authStateReady();
  const user = auth.currentUser;
  if (!user) throw new Error("Not signed in — please sign in again");

  const idToken = await user.getIdToken();
  const res = await fetch(`${API_BASE_URL}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${idToken}`,
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}
