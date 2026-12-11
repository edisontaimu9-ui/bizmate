// C9: the permission table, one place. Shown on the Team page and checked by tests
// against what each role can really do in the API.
//   true   = yes
//   false  = no
//   "own"  = only on chats assigned to them or to nobody (agents)
// Enforcement stays where it was (requireMember roles, assignment.js, team.js);
// the tests (permission table matches the API) fail if the two drift apart.

export const ROLES = ["owner", "manager", "agent"];

export const PERMISSIONS = [
  // chats
  { id: "chats.see", group: "Chats", label: "See chats", owner: true, manager: true, agent: "own" },
  { id: "chats.reply", group: "Chats", label: "Reply to customers", owner: true, manager: true, agent: "own" },
  { id: "chats.takeover", group: "Chats", label: "Take over from the assistant", owner: true, manager: true, agent: "own" },
  { id: "chats.close", group: "Chats", label: "Close a chat", owner: true, manager: true, agent: "own" },
  { id: "chats.reopen", group: "Chats", label: "Reopen a closed chat", owner: true, manager: true, agent: "own" },
  { id: "chats.assign", group: "Chats", label: "Assign a chat to someone else", owner: true, manager: true, agent: false },
  { id: "chats.claim", group: "Chats", label: "Claim a free chat, release your own", owner: true, manager: true, agent: true },
  { id: "chats.notes", group: "Chats", label: "Notes and follow-ups", owner: true, manager: true, agent: "own" },
  { id: "chats.full_number", group: "Chats", label: "See the customer's full phone number", owner: true, manager: true, agent: false },
  // team
  { id: "team.view", group: "Team", label: "Open the Team page", owner: true, manager: true, agent: false },
  { id: "team.invite_agent", group: "Team", label: "Invite an agent", owner: true, manager: true, agent: false },
  { id: "team.invite_manager", group: "Team", label: "Invite a manager", owner: true, manager: false, agent: false },
  { id: "team.remove_agent", group: "Team", label: "Remove an agent", owner: true, manager: true, agent: false },
  { id: "team.remove_manager", group: "Team", label: "Remove a manager", owner: true, manager: false, agent: false },
  { id: "team.change_role", group: "Team", label: "Change someone's role", owner: true, manager: false, agent: false },
  { id: "team.move_chats", group: "Team", label: "Move all of a person's open chats", owner: true, manager: true, agent: false },
  { id: "team.availability_other", group: "Team", label: "Set an agent Available or Away", owner: true, manager: true, agent: false },
  { id: "team.availability_self", group: "Team", label: "Set your own Available or Away", owner: false, manager: false, agent: true },
  { id: "team.channels", group: "Team", label: "Choose which channels an agent covers", owner: true, manager: true, agent: false },
  { id: "team.numbers", group: "Team", label: "Choose which WhatsApp numbers an agent covers", owner: true, manager: true, agent: false },
  { id: "team.routing", group: "Team", label: "Automatic assignment settings", owner: true, manager: true, agent: false },
  { id: "team.reports", group: "Team", label: "Agent response time and chats handled reports (CSV)", owner: true, manager: true, agent: false },
  { id: "team.activity", group: "Team", label: "See recent team changes", owner: true, manager: true, agent: false },
  // business
  { id: "business.saved_replies", group: "Business", label: "Use saved replies (agents cannot edit them)", owner: true, manager: true, agent: true },
  { id: "business.contacts", group: "Business", label: "Contacts, campaigns, templates and exports", owner: true, manager: true, agent: false },
  { id: "business.setup", group: "Business", label: "Products, knowledge, flows, keywords, leads, appointments", owner: true, manager: true, agent: false },
  { id: "orders.handle", group: "Business", label: "Work on orders assigned to them (confirm, pack, deliver, notes)", owner: true, manager: true, agent: true },
  { id: "business.orders", group: "Business", label: "Orders, stock and order settings", owner: true, manager: true, agent: false },
  { id: "business.profile", group: "Business", label: "Business profile", owner: true, manager: false, agent: false },
  { id: "business.whatsapp", group: "Business", label: "WhatsApp connection and number health", owner: true, manager: false, agent: false },
  { id: "billing.manage", group: "Business", label: "Plan, billing and payment history", owner: true, manager: false, agent: false },
];

export function permissionLevel(role, id) {
  const p = PERMISSIONS.find((x) => x.id === id);
  if (!p || !ROLES.includes(role)) return false;
  return p[role];
}

// true for "yes" and for "own" (the caller still checks the chat).
export function can(role, id) {
  return permissionLevel(role, id) !== false;
}

export function permissionTable() {
  return PERMISSIONS.map((p) => ({ ...p }));
}
