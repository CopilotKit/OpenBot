import { IconExternalLink } from "@/components/icons";

/**
 * How to get a ChatGPT export, for the import screen: where the setting is, what ChatGPT sends, and
 * what to bring back. OpenAI's help center says it this way (help.openai.com, article 7260999,
 * checked 2026-12-08): Settings > Data controls > Export data, an email when it is ready (a text
 * message for an account with only a phone number), up to 7 days, and a link that lasts 24 hours.
 * Business and Enterprise workspaces can't export by themselves.
 */

/** ChatGPT's data controls, where Export data is. */
export const CHATGPT_DATA_CONTROLS =
  "https://chatgpt.com/#settings/DataControls";

export function ChatgptSourceSteps() {
  return (
    <div className="flex flex-col gap-3">
      <ol className="flex flex-col gap-2.5 text-sm">
        <Step number={1}>
          <span className="flex flex-col gap-1">
            <span>In ChatGPT, open Settings, then Data controls.</span>
            <span>
              <a
                className="text-foreground underline underline-offset-4"
                href={CHATGPT_DATA_CONTROLS}
                rel="noreferrer"
                target="_blank"
              >
                Open ChatGPT's data controls
                <IconExternalLink className="ml-0.5 inline size-3.5" />
              </a>
            </span>
          </span>
        </Step>
        <Step number={2}>Under Export data, press Export, then confirm.</Step>
        <Step number={3}>
          ChatGPT emails you a link when the export is ready. If your account
          uses only a phone number, it texts you instead. It can take up to 7
          days.
        </Step>
        <Step number={4}>
          Download the zip file within 24 hours, and add it here.
        </Step>
      </ol>
      <p className="text-muted-foreground text-sm text-pretty">
        ChatGPT Business and Enterprise workspaces can't export by themselves.
        Ask your workspace owner.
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
