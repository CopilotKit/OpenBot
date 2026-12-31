import { createFileRoute } from "@tanstack/react-router";
import { PageShell } from "@/components/layout/page-shell";
import { CodingAgentsSections } from "@/components/settings/coding-agents";

/**
 * Settings → Computer → Coding agents: Claude Code, Codex and Cursor kept in step with OpenBot, as
 * ChatGPT's desktop app keeps them (learn.chatgpt.com/docs/import). OpenBot Desktop reads each tool's
 * folders on this computer once the person turns it on, then every hour, and brings what changed:
 * conversations from the last 30 days, instructions, skills, memory and apps. Keys and tokens stay
 * on this computer; apps come over to connect again.
 */
export const Route = createFileRoute(
  "/_authed/settings/computer_/coding-agents",
)({
  component: CodingAgentsPage,
});

function CodingAgentsPage() {
  return (
    <PageShell
      backButton={{
        label: "Computer",
        linkProps: { to: "/settings/computer" },
      }}
      description="Bring your conversations and setup from Claude Code, Codex and Cursor, and keep them in step every hour."
      learnMore="OpenBot reads nothing from an app until you turn it on. Then it reads that app's folders on this computer and brings what changed: conversations from the last 30 days, your instructions, skills, memory and the connectors it uses. Keys and tokens stay on this computer. You can connect your accounts again in OpenBot."
      title="Coding agents"
    >
      <CodingAgentsSections />
    </PageShell>
  );
}
