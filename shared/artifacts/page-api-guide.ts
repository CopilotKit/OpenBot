/**
 * The in-page API reference a Bot reads before it writes a page artifact that needs more than its own
 * code: data it keeps, the model, the viewer's apps, or who is viewing. Text for the model, not for a
 * person. The `artifacts` section of workingGuidance() (shared/bot-prompt.ts) includes it, or points a
 * Bot at it, so every Bot gets the same reference: one OpenBot runs and one connected over AG-UI.
 *
 * It describes page-runtime.ts exactly; page-api-guide.test.ts holds the two together.
 */
export const PAGE_API_GUIDE = `## What a page artifact can use: window.openbot

A page runs sandboxed with no network: fetch, XHR, WebSocket and outside scripts are blocked. Instead it asks
the person viewing it for a capability through \`window.openbot.use(name)\`. The viewer asks them once; the answer
is kept. \`use\` resolves to null when the capability is unavailable or refused, and never throws: always write the
page so it still works, and says what it can't do, when it gets null. Only people signed in to OpenBot get
capabilities; on a public link every \`use\` answers null.

### storage: small JSON documents the page keeps
\`\`\`js
const storage = await openbot.use("storage");
if (storage) {
  await storage.mine.set("draft", { text: "..." });           // the viewer's own; nobody else sees it
  const draft = await storage.mine.get("draft");              // the value, or null
  await storage.shared.set("votes:" + user.id, { choice: "Thu" }); // every viewer reads and writes shared
  const votes = await storage.shared.list({ prefix: "votes:" });   // [{ key, value, version, updatedAt, updatedBy }]
  const doc = await storage.shared.read("tally");             // { key, value, version, ... } or null
  await storage.shared.set("tally", next, { ifVersion: doc ? doc.version : 0 }); // compare-and-set
  storage.shared.subscribe(({ key }) => refresh(key));        // another viewer changed a shared document
  await storage.shared.delete("votes:" + user.id);
}
\`\`\`
Keys: letters, digits and . _ - : only, up to 200 characters. A document holds any JSON value up to 64 KB; at most
500 documents in mine per person and 500 in shared. A set with ifVersion that lost a race rejects with
\`error.code === "conflict"\` and writes nothing: read again, merge, set again. Give each person their own key
(for example "votes:" + user.id) so two viewers never write the same document. Never store files or large data here.

### model: ask the organization's model, as the viewer
\`\`\`js
const model = await openbot.use("model");
if (model) {
  for await (const piece of model.stream({ system: "Answer in one sentence.", messages: [{ role: "user", content: q }] })) {
    out.textContent += piece;
  }
  const whole = await model.complete({ messages: [{ role: "user", content: q }], maxTokens: 400 });
}
\`\`\`
Paid for by the viewer's organization like their own use. Pass \`{ signal }\` (an AbortSignal) as a second argument
to stop a stream.

### apps: the viewer's connected apps, as the viewer
\`\`\`js
const apps = await openbot.use("apps");
if (apps) {
  const actions = await apps.list();   // [{ action: "google-drive/search_files", app, title, description, inputSchema, effect }]
  const { refused, result } = await apps.call("google-drive/search_files", { query: "roadmap" });
  // result is text (often JSON: JSON.parse it in a try). refused true: result says why, show it.
}
\`\`\`
The viewer picks which of their Bots' apps the page may use. The organization's rules apply: an action that needs
the viewer's approval is refused from a page, so prefer reads. Admins can turn apps in pages off.

### user: who is viewing
\`\`\`js
const user = await openbot.use("user");   // { id, name, image, isOwner } or null
\`\`\`
Never the viewer's email.

### Errors
A call that fails rejects with an Error whose \`code\` is "denied", "unavailable", "conflict", "invalid", "failed"
or "cancelled", and whose message is a sentence you may show.`;
