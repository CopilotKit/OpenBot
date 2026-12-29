import { useId } from "react";
import { ORGANIZATION_INSTRUCTIONS_ENTRY } from "@/components/admin/admin-sections";
import { Separator } from "@/components/ui/separator";
import {
  instructionsLength,
  ORGANIZATION_INSTRUCTIONS_LIMIT,
} from "@/lib/organization-instructions/queries";
import { CardLabel, CardRows } from "./admin-card-parts";
import type { ChangeLine } from "./admin-tool-results";

/**
 * The organization's instructions as `update_organization_settings` changes them, on its approval
 * card and on the card it leaves: the whole text before, and the whole text after, each as it is
 * written, line breaks and all. Every Bot in the organization is told exactly this, so the admin reads
 * all of it before approving; a row's one-line before and after would cut it short.
 *
 * The server names the row by the Admin screen's title (`ORGANIZATION_INSTRUCTIONS_ENTRY`), and
 * writes "None" for no instructions.
 */

/** Whether a change row is the organization's instructions. */
export const isInstructionsLine = (line: ChangeLine) =>
  line.label === ORGANIZATION_INSTRUCTIONS_ENTRY.title;

const NONE = "None";

function Text({
  label,
  text,
  was,
}: {
  label: string;
  text: string | null;
  was?: boolean;
}) {
  const id = useId();
  const written = text !== null && text !== NONE ? text : null;
  return (
    <section aria-labelledby={id} className="space-y-1 px-3 py-2.5">
      <p className="font-medium text-muted-foreground text-xs" id={id}>
        {label}
      </p>
      {written ? (
        <>
          {/*
           * Up to 3,000 characters: held to a height, then it scrolls inside, so the card's buttons
           * stay in sight under it.
           */}
          <p
            className={
              was
                ? "max-h-40 overflow-y-auto whitespace-pre-wrap break-words text-muted-foreground text-xs"
                : "max-h-60 overflow-y-auto whitespace-pre-wrap break-words text-sm"
            }
          >
            {written}
          </p>
          {was ? null : (
            <p className="text-muted-foreground text-xs tabular-nums">
              {instructionsLength(written).toLocaleString()} of{" "}
              {ORGANIZATION_INSTRUCTIONS_LIMIT.toLocaleString()} characters
            </p>
          )}
        </>
      ) : (
        <p className="text-muted-foreground text-sm">
          {was ? "None" : "None. Every Bot is told nothing extra."}
        </p>
      )}
    </section>
  );
}

export function OrganizationInstructionsChange({
  line,
  made,
}: {
  line: ChangeLine;
  /** False while it waits for approval, or when it wasn't made: the words say what it would be. */
  made: boolean;
}) {
  return (
    <div data-slot="organization-instructions-change">
      <CardLabel>
        {made
          ? "What every Bot in the organization is told"
          : "What every Bot in the organization would be told"}
      </CardLabel>
      <CardRows>
        <Text label="Before" text={line.before} was />
        <Separator />
        <Text label={made ? "Now" : "After"} text={line.after} />
      </CardRows>
    </div>
  );
}
