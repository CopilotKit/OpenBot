import { IconExternalLink } from "@/components/icons";

/**
 * How to get a Claude export, for the import screen: where the setting is, what Claude sends, and
 * what to bring back. Claude's own help center says it this way (support.claude.com, article
 * 9450526, checked 2026-12-08): Settings > Privacy > Export data, a link by email that lasts 24
 * hours and may work only once, and a large export split into several zip files. On a Team or
 * Enterprise plan an owner turns exports on for members first. A Primary Owner has no Export data
 * button in their own settings: they export the whole organization from Organization settings >
 * Data and privacy. That export holds every member's conversations, and the server refuses it here
 * (ASSISTANT_IMPORT_SEVERAL_PEOPLE), so the note says so and points to Admin, Enterprise history,
 * which brings each member's history to their own account.
 */

/** Claude's privacy settings, where Export data is. The address Claude's help center gives. */
export const CLAUDE_PRIVACY_SETTINGS =
  "https://claude.ai/settings/data-privacy-controls";

export function ClaudeSourceSteps() {
  return (
    <div className="flex flex-col gap-3">
      <ol className="flex flex-col gap-2.5 text-sm">
        <Step number={1}>
          <span className="flex flex-col gap-1">
            <span>In Claude, open Settings, then Privacy.</span>
            <span>
              <a
                className="text-foreground underline underline-offset-4"
                href={CLAUDE_PRIVACY_SETTINGS}
                rel="noreferrer"
                target="_blank"
              >
                Open Claude's privacy settings
                <IconExternalLink className="ml-0.5 inline size-3.5" />
              </a>
            </span>
          </span>
        </Step>
        <Step number={2}>
          Press Export data. Claude emails you a link to download it.
        </Step>
        <Step number={3}>
          Download it right away. The link lasts 24 hours and may work only
          once. A large export comes as several zip files.
        </Step>
        <Step number={4}>Add every zip file here.</Step>
      </ol>
      <p className="text-muted-foreground text-sm text-pretty">
        On a Claude Team or Enterprise plan, an owner may need to let members
        export their own data first. If you're the Primary Owner, you won't see
        Export data in your own settings. The export under Organization
        settings, then Data and privacy, holds every member's chats, so it can't
        be added here. To bring each member's chats to their own account, an
        admin connects Claude Enterprise under Admin, Enterprise history.
      </p>
    </div>
  );
}

function Step({
  number,
  children,
}: {
  number: number;
  children: React.ReactNode;
}) {
  return (
    <li className="flex items-start gap-2.5">
      <span
        aria-hidden="true"
        className="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted font-medium text-muted-foreground text-xs tabular-nums"
      >
        {number}
      </span>
      <span className="pt-px text-pretty">{children}</span>
    </li>
  );
}
