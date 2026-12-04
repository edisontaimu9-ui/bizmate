import { firebaseConfig } from "./firebase-config.js";
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import {
  getAuth,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  GoogleAuthProvider,
  signInWithPopup,
  onAuthStateChanged,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { apiFetch } from "./api.js";

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const googleProvider = new GoogleAuthProvider();

let mode = "signin"; // "signin" | "signup"

const form = document.getElementById("auth-form");
const emailEl = document.getElementById("email");
const passwordEl = document.getElementById("password");
const displayNameEl = document.getElementById("displayName");
const nameField = document.getElementById("name-field");
const submitBtn = document.getElementById("submit-btn");
const errorText = document.getElementById("error-text");
const switchLink = document.getElementById("switch-link");
const switchCopy = document.getElementById("switch-copy");
const googleBtn = document.getElementById("google-btn");
const cardTitle = document.getElementById("card-title");
const cardSub = document.getElementById("card-sub");
const loaderEl = document.getElementById("loader");
const loaderText = document.getElementById("loader-text");

// Full-screen loader: shown while the saved session is checked, and from a
// successful sign-in until the redirect happens.
function showLoader(msg) {
  loaderText.textContent = msg || "Loading…";
  loaderEl.classList.add("visible");
}
function hideLoader() {
  loaderEl.classList.remove("visible");
}
// Spinner inside a button while its request runs.
function setLoading(btn, on) {
  btn.classList.toggle("loading", on);
  btn.disabled = on;
}
function resetButtons() {
  setLoading(submitBtn, false);
  setLoading(googleBtn, false);
}

// The page starts with the loader up (see index.html). If Firebase never
// answers, do not leave it up forever.
let firstAuthEvent = true;
const bootTimer = setTimeout(hideLoader, 8000);

switchLink.addEventListener("click", (e) => {
  e.preventDefault();
  mode = mode === "signin" ? "signup" : "signin";
  const isSignup = mode === "signup";
  submitBtn.textContent = isSignup ? "Create account" : "Sign in";
  switchCopy.textContent = isSignup ? "Already have an account?" : "Don't have an account?";
  switchLink.textContent = isSignup ? "Sign in" : "Sign up";
  cardTitle.textContent = isSignup ? "Create your account" : "Welcome back";
  cardSub.textContent = isSignup ? "Set up your business assistant." : "Sign in to manage your assistant.";
  nameField.style.display = isSignup ? "block" : "none";
  hideError();
});

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  hideError();
  setLoading(submitBtn, true);
  googleBtn.disabled = true;

  try {
    if (mode === "signup") {
      await createUserWithEmailAndPassword(auth, emailEl.value, passwordEl.value);
      showLoader("Creating your account…");
    } else {
      await signInWithEmailAndPassword(auth, emailEl.value, passwordEl.value);
      showLoader("Signing you in…");
    }
    // onAuthStateChanged below ensures the profile row exists and redirects.
  } catch (err) {
    showError(friendlyError(err));
    resetButtons();
    hideLoader();
  }
});

googleBtn.addEventListener("click", async () => {
  hideError();
  setLoading(googleBtn, true);
  submitBtn.disabled = true;

  try {
    await signInWithPopup(auth, googleProvider);
    showLoader("Signing you in…");
    // onAuthStateChanged below ensures the profile row exists and redirects.
  } catch (err) {
    const msg = friendlyError(err);
    if (msg) showError(msg);
    resetButtons();
    hideLoader();
  }
});

onAuthStateChanged(auth, async (user) => {
  if (firstAuthEvent) {
    firstAuthEvent = false;
    clearTimeout(bootTimer);
  }
  if (!user) {
    hideLoader();
    resetButtons();
    return;
  }
  showLoader("Signing you in…");

  // If the backend does not answer, do not trap the person behind the loader.
  const watchdog = setTimeout(() => {
    hideLoader();
    resetButtons();
    showError("This is taking too long. Check your connection and try again.");
  }, 15000);

  // Ensure our own `users` row exists before anything else — runs on EVERY
  // sign-in (not just signup), so an account that ended up authenticated
  // in Firebase without a matching profile row (e.g. from a transient
  // backend error during signup) self-heals here instead of staying
  // permanently broken. createProfile is idempotent: a no-op if the row
  // already exists.
  try {
    await apiFetch("/api/auth/profile", {
      method: "POST",
      body: { displayName: displayNameEl.value || user.displayName || "" },
    });
  } catch (err) {
    clearTimeout(watchdog);
    showError(`Couldn't set up your account: ${err.message}`);
    resetButtons();
    hideLoader();
    return;
  }

  try {
    // Does this account already have a business? If yes, go to the dashboard.
    // If not, send them to business setup. A 404 from /api/business means "no business yet".
    const biz = await apiFetch("/api/business");
    clearTimeout(watchdog);
    try {
      localStorage.setItem("bizmate_role", biz.role || "");
      localStorage.setItem("bizmate_role_at", String(Date.now()));
    } catch {}
    window.location.href = biz.role === "agent" ? "pages/conversations.html" : "pages/dashboard.html";
  } catch {
    clearTimeout(watchdog);
    window.location.href = "pages/setup.html";
  }
});

function showError(msg) {
  errorText.textContent = msg;
  errorText.classList.add("visible");
}
function hideError() {
  errorText.classList.remove("visible");
}
function friendlyError(err) {
  const code = err.code || "";
  if (code.includes("email-already-in-use")) return "An account with this email already exists.";
  if (code.includes("invalid-credential") || code.includes("wrong-password")) return "Incorrect email or password.";
  if (code.includes("weak-password")) return "Password should be at least 6 characters.";
  if (code.includes("user-not-found")) return "No account found with this email.";
  if (code.includes("popup-closed-by-user") || code.includes("cancelled-popup-request")) return "";
  if (code.includes("popup-blocked")) return "Your browser blocked the sign-in popup. Please allow popups for this site and try again.";
  return err.message || "Something went wrong. Please try again.";
}
