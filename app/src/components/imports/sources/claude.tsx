import { IconExternalLink } from "@/components/icons";

/**
 * How to get a Claude export, for the import screen: where the setting is, what Claude sends, and
 * what to bring back. Claude's own help center says it this way (support.claude.com, article
 * 9450526): Settings > Privacy > Export data, a link by email that lasts 24 hours, and a large
 * export split into several zip files. On a Team or Enterprise plan an owner turns exports on for
 * members first.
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
          Download it within 24 hours. A large export comes as several zip
          files.
        </Step>
        <Step number={4}>Add every zip file here.</Step>
      </ol>
      <p className="text-muted-foreground text-sm text-pretty">
        On a Claude Team or Enterprise plan, an owner may need to let members
        export their own data first.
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
