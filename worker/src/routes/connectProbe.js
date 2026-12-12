// G5a: TEMPORARY probe to see what PayChangu Connect sends back to the redirect URL.
// Stores nothing, logs nothing and never shows a value: only the parameter names, their
// lengths and whether our two test markers came back. G5b replaces this route.
const MAX_BODY = 20000;

// The part after # never reaches the Worker, so the browser reads it. Names and lengths only,
// nothing is sent anywhere, and the address bar is cleared so a screenshot is safe.
const SCRIPT = `
const h = new URLSearchParams(location.hash.slice(1));
const out = ["After the # sign: " + ([...h.keys()].length ? "" : "nothing")];
for (const k of [...h.keys()].slice(0, 30)) out.push("  " + k.slice(0, 40) + " (" + String(h.get(k)).length + " characters)");
out.push("state came back after #: " + (h.get("state") === "bzstate1" ? "yes" : "no"));
document.getElementById("hash").textContent = out.join("\\n");
history.replaceState(null, "", location.pathname);
`;

function page(text) {
  const safe = text.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Connect test</title><pre style="white-space:pre-wrap">${safe}</pre><pre id="hash" style="white-space:pre-wrap">Reading the part after #...</pre><script>${SCRIPT}</script>`;
}

export async function connectProbe(request) {
  const url = new URL(request.url);
  const lines = [`PayChangu Connect test. Method: ${request.method}`];
  const describe = (where, params) => {
    const names = [...params.keys()].slice(0, 30);
    lines.push(`${where}: ${names.length ? "" : "nothing"}`);
    for (const k of names) lines.push(`  ${k.slice(0, 40)} (${String(params.get(k)).length} characters)`);
  };
  describe("In the address", url.searchParams);
  if (request.method === "POST") {
    const text = (await request.text()).slice(0, MAX_BODY);
    let params = new URLSearchParams(text);
    try {
      const j = JSON.parse(text);
      if (j && typeof j === "object") params = new URLSearchParams(Object.entries(j).map(([k, v]) => [k, String(v)]));
    } catch {}
    describe("In the body", params);
  }
  lines.push(`state came back: ${url.searchParams.get("state") === "bzstate1" ? "yes" : "no"}`);
  lines.push(`bz came back: ${url.searchParams.get("bz") === "ref1" ? "yes" : "no"}`);
  return new Response(page(lines.join("\n") + "\n"), {
    headers: { "Content-Type": "text/html; charset=utf-8", "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
  });
}
