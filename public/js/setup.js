// An invite link is setup.html?code=XXXX. The person may have to sign in or sign
// up first, which leaves this page, so the code is kept until they are back.
(function () {
  try {
    const c = new URLSearchParams(location.search).get("code");
    if (c) localStorage.setItem("bizmate_invite", c.slice(0, 40));
  } catch {}
})();

import { firebaseConfig } from "./firebase-config.js";
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { apiFetch } from "./api.js";

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);

onAuthStateChanged(auth, (user) => {
  if (!user) window.location.href = "../login.html";
});

const form = document.getElementById("setup-form");
const joinCode = document.getElementById("join-code");
const joinBtn = document.getElementById("join-btn");
const joinError = document.getElementById("join-error");
try { joinCode.value = localStorage.getItem("bizmate_invite") || ""; } catch {}

joinBtn.addEventListener("click", async () => {
  joinError.classList.remove("visible");
  if (!joinCode.value.trim()) {
    joinError.textContent = "Enter the invite code";
    joinError.classList.add("visible");
    return;
  }
  joinBtn.disabled = true;
  try {
    await apiFetch("/api/team/join", { method: "POST", body: { code: joinCode.value } });
    try { localStorage.removeItem("bizmate_invite"); localStorage.removeItem("bizmate_role"); localStorage.removeItem("bizmate_role_at"); } catch {}
    window.location.href = "conversations.html";
  } catch (err) {
    joinError.textContent = err.message;
    joinError.classList.add("visible");
    joinBtn.disabled = false;
  }
});
const submitBtn = document.getElementById("submit-btn");
const errorText = document.getElementById("error-text");

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  submitBtn.disabled = true;
  errorText.classList.remove("visible");

  try {
    await apiFetch("/api/business", {
      method: "POST",
      body: {
        name: document.getElementById("name").value,
        description: document.getElementById("description").value,
        location: document.getElementById("location").value,
        phone: document.getElementById("phone").value,
      },
    });
    window.location.href = "dashboard.html";
  } catch (err) {
    errorText.textContent = err.message;
    errorText.classList.add("visible");
    submitBtn.disabled = false;
  }
});
