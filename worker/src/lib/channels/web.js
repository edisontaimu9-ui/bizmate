// E2: the website chat channel. Nothing is pushed to the visitor: the widget polls, so
// "sending" a staff or assistant reply is just storing the message (the caller already does
// that). The adapter exists so the inbox send path treats a web chat like any other chat.
export const webChannel = {
  name: "web",
  label: "Web chat",
  maxLength: 1000,
  phoneBased: false,
  async sendText() {
    return { delivery: "poll" };
  },
  async sendMedia() {
    return { delivery: "poll" };
  },
  // The visitor's browser can be reached while the chat is open, whenever staff reply.
  canReplyNow() {
    return true;
  },
};
