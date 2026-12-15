// K2: customers made during this request. lib/source.js uses it to tell a brand-new customer from one that already
// existed. A WeakSet, so nothing is added to the customer row and nothing can leak into a response or a save.
export const justCreated = new WeakSet();
