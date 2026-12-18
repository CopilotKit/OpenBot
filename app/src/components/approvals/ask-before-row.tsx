import { useId } from "react";
import { IconHandStop } from "@/components/icons";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import {
  ASK_BEFORE_DESCRIPTION,
  ASK_BEFORE_LABELS,
  ASK_BEFORE_TITLE,
} from "./ask-first-copy";
import { LabelSelect } from "./rules";

/**
 * Ask before: Risky changes or Every change, the person's `enabled` approval preference. One row for
 * every place a person sets it, Settings → Approvals and onboarding's preferences, so it reads the
 * same in both and as the card a Bot draws when it changes it (shared/approval-settings-words.ts).
 *
 * FOUND ON STAGING (16 Dec 2026): onboarding still offered it as an "Extra vigilant" switch after
 * the screen and the card said "Ask before: Every change / Risky changes", so a person met one
 * setting under two names. Onboarding draws it framed, with its icon, as its other preference rows.
 */
export function AskBeforeRow({
  enabled,
  disabled,
  onChange,
  framed = false,
}: {
  /** True is Every change. */
  enabled: boolean;
  disabled?: boolean;
  onChange: (enabled: boolean) => void;
  /** Drawn as a card of its own with its icon, as onboarding's preference rows are. */
  framed?: boolean;
}) {
  const descriptionId = useId();
  return (
    <Item size="sm" variant={framed ? "outline" : "default"}>
      {framed ? (
        <ItemMedia variant="icon">
          <IconHandStop />
        </ItemMedia>
      ) : null}
      <ItemContent>
        <ItemTitle>{ASK_BEFORE_TITLE}</ItemTitle>
        <ItemDescription className="line-clamp-none" id={descriptionId}>
          {ASK_BEFORE_DESCRIPTION}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <LabelSelect
          describedBy={descriptionId}
          disabled={disabled}
          label={ASK_BEFORE_TITLE}
          labels={ASK_BEFORE_LABELS}
          onChange={(value) => onChange(value === "every")}
          value={enabled ? "every" : "risky"}
        />
      </ItemActions>
    </Item>
  );
}
