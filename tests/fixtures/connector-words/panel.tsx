// Read by tests/one-name-for-a-connector.test.ts: a Bot's panel that names its connectors a second
// way five times, which the scan must catch, beside what it must pass (the whole label, addresses,
// keys, a log line and a comparison).
const TITLE = "Plugins";
export const address = "/admin/plugins/$key";
export const key = ["plugins", "list"];
export const add = "Add plugin";

export function Panel({ kind }: { kind: string }) {
  console.warn("plugin list failed to load");
  if (kind === "plugin integration") return null;
  return (
    <section aria-label={TITLE}>
      <h2>Plugins</h2>
      <a href={address}>All plugins</a>
      <p title="No plugins yet">This Bot uses 2 plugins.</p>
      <p>{"Pick an integration for this Bot."}</p>
      <p>{add}</p>
    </section>
  );
}
