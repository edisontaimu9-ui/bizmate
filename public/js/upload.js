import { API_BASE_URL } from "./firebase-config.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";

// Uploads a File through the Worker (POST /api/uploads/direct). The Worker
// validates it and stores it in Neon Object Storage, so the browser never
// talks to the bucket directly (no storage CORS needed).
// Returns the public URL to save on the product/knowledge/message record.
export async function uploadFile(file, purpose) {
  const auth = getAuth();
  await auth.authStateReady();
  const user = auth.currentUser;
  if (!user) throw new Error("Not signed in, please sign in again");
  const idToken = await user.getIdToken();

  const qs = new URLSearchParams({ purpose, name: file.name || "file" });
  const res = await fetch(`${API_BASE_URL}/api/uploads/direct?${qs}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${idToken}`, "Content-Type": file.type },
    body: file,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Upload failed (${res.status})`);
  return data.publicUrl;
}
