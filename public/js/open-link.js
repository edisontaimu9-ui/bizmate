// Protocol handler: links like web+bizmate:conversation/<id> open the right page in the app.
// Only the pages listed here can be reached, so a link cannot send anyone somewhere else.
(function () {
  var PAGES = {
    conversations: "conversations.html",
    orders: "orders.html",
    appointments: "appointments.html",
    products: "products.html",
    knowledge: "knowledge.html",
    contacts: "contacts.html",
    sales: "sales.html",
    "test-chat": "test-chat.html",
    dashboard: "dashboard.html",
  };
  var msg = document.getElementById("open-msg");
  var home = document.getElementById("open-home");

  function giveUp() {
    msg.textContent = "That BizMate link could not be opened.";
    home.style.display = "inline";
  }

  var raw = new URLSearchParams(location.search).get("link") || "";
  var m = /^web\+bizmate:(?:\/\/)?([^?#]*)/i.exec(raw);
  if (!m) return giveUp();

  var parts = m[1].replace(/\/+$/, "").split("/");
  var kind = (parts[0] || "").toLowerCase();
  var id = parts[1] || "";
  var target = "";

  if (kind === "conversation" && /^[A-Za-z0-9-]{1,64}$/.test(id)) {
    target = "conversation.html?id=" + encodeURIComponent(id);
  } else if (!id && PAGES[kind]) {
    target = PAGES[kind];
  }
  if (!target) return giveUp();
  location.replace(target);
})();
