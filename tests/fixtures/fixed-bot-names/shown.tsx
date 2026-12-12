// Read by tests/no-fixed-bot-names-in-user-copy.test.ts: four pieces of text a person reads, each
// naming a Bot by a fixed name, which the scan must catch.
export const placeholder = "@Assistant check my email every day at 9AM";
export const asked = `Could the Sales Bot send email from Gmail ${1}`;

export function Preview() {
  return <p title="General Assistant">@Research found three leads</p>;
}
