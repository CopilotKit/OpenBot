// A sample of current and retired names for the scanner. Never compiled.
const HEADING = "Passwords";
export const NAVIGATION = [
  { id: "capabilities", label: "Capabilities" },
  { id: "bots", label: "Bots" },
  { id: "plugins", label: "Plugins" },
  { id: "apps", label: "Apps" },
  { id: "connections", label: "Connections" },
];

export function Page({ personal }: { personal: boolean }) {
  return (
    <>
      <PageShell title="Goals" description="A goal is something to reach." />
      <PageShell title="Plugins" />
      <BotSubpage title={personal ? "What it can do" : "Approvals"} />
      <ItemTitle>Saved logins</ItemTitle>
      <ItemTitle>Automatic learning</ItemTitle>
      <ItemTitle>{"Keys"}</ItemTitle>
      <PageShell title={HEADING} />
      <LinkRow title="Approval rules" detail="What your Bots may do" />
      <LinkRow title="Approvals" label="Bots" />
      <p>Goals and check-ins are routines.</p>
    </>
  );
}
