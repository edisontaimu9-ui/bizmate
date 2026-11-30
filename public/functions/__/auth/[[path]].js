// Serves Firebase auth helper pages on our own domain, so Google sign-in
// shows trybizmate.online instead of firebaseapp.com.
export async function onRequest({ request }) {
  const url = new URL(request.url);
  url.hostname = "bizmate-3a18b.firebaseapp.com";
  url.protocol = "https:";
  url.port = "";
  return fetch(new Request(url.toString(), request), { redirect: "manual" });
}
