import { createOpenBotPage } from "@openbot/shared/artifacts/page-runtime";

/**
 * The page artifact artifact-collab-browser.test.tsx runs inside a real `<iframe sandbox="allow-scripts">`:
 * a lunch poll, written as a Bot would write one against the in-page API (window.openbot). It saves
 * votes where every viewer sees them, says who is viewing, asks the model for a summary, and looks up
 * a file through the viewer's apps. Every capability may be refused, and the page says so in place.
 *
 * Bundled with the real page runtime (shared/artifacts/page-runtime.ts), and given the bridge's port
 * by the viewer around it.
 */

const html = String.raw;

function text(id: string, value: string) {
  const element = document.getElementById(id);
  if (element) element.textContent = value;
}

window.addEventListener("message", (event) => {
  const port = event.ports[0];
  if (!port || (window as unknown as { openbot?: unknown }).openbot) return;
  port.start();
  const openbot = createOpenBotPage({
    postMessage: (message) => port.postMessage(message),
    listen: (handler) => {
      const listener = (message: MessageEvent) => handler(message.data);
      port.addEventListener("message", listener);
      return () => port.removeEventListener("message", listener);
    },
  });
  (window as unknown as { openbot: unknown }).openbot = openbot;
  const me = Math.random().toString(36).slice(2, 10);

  document.body.innerHTML = html`
    <main>
      <h1>Team lunch</h1>
      <p>Which day works for lunch?</p>
      <div class="row">
        <button id="thursday" type="button">Thursday</button>
        <button id="friday" type="button">Friday</button>
      </div>
      <p id="status" role="status"></p>
      <ul id="results"></ul>
      <div class="row">
        <button id="summary-button" type="button">Summarise</button>
        <button id="hello-button" type="button">Say hello</button>
        <button id="files-button" type="button">Find the plan</button>
      </div>
      <p id="summary"></p>
      <p id="hello"></p>
      <p id="files"></p>
    </main>
  `;

  let subscribed = false;
  async function results() {
    const storage = await openbot.use("storage");
    if (!storage) return;
    const votes = await storage.shared.list({ prefix: "votes:" });
    const counts = new Map<string, number>();
    for (const vote of votes) {
      const choice = (vote.value as { choice?: string })?.choice ?? "?";
      counts.set(choice, (counts.get(choice) ?? 0) + 1);
    }
    const list = document.getElementById("results");
    if (!list) return;
    list.replaceChildren(
      ...[...counts.entries()].sort().map(([choice, count]) => {
        const item = document.createElement("li");
        item.textContent = `${choice}: ${count}`;
        return item;
      }),
    );
    if (!subscribed) {
      subscribed = true;
      storage.shared.subscribe(() => void results());
    }
  }

  async function vote(choice: string) {
    const storage = await openbot.use("storage");
    if (!storage) {
      text("status", "Saving isn't allowed, so your vote wasn't kept.");
      return;
    }
    await storage.shared.set(`votes:${me}`, { choice });
    text("status", `You voted ${choice}.`);
    await results();
  }

  document
    .getElementById("thursday")
    ?.addEventListener("click", () => void vote("Thursday"));
  document
    .getElementById("friday")
    ?.addEventListener("click", () => void vote("Friday"));

  document
    .getElementById("summary-button")
    ?.addEventListener("click", async () => {
      const model = await openbot.use("model");
      if (!model) {
        text("summary", "The model isn't available to this page.");
        return;
      }
      text("summary", "");
      let said = "";
      for await (const piece of model.stream({
        messages: [{ role: "user", content: "Summarise the votes." }],
      })) {
        said += piece;
        text("summary", said);
      }
    });

  document
    .getElementById("hello-button")
    ?.addEventListener("click", async () => {
      const user = await openbot.use("user");
      text("hello", user ? `Hello, ${user.name}.` : "Hello, whoever you are.");
    });

  document
    .getElementById("files-button")
    ?.addEventListener("click", async () => {
      const apps = await openbot.use("apps");
      if (!apps) {
        text("files", "Your apps aren't available to this page.");
        return;
      }
      const [first] = await apps.list();
      if (!first) return;
      const answer = await apps.call(first.action, { query: "roadmap" });
      text("files", `${first.app}: ${answer.result}`);
    });

  void results();
});
