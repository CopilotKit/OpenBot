import { useId } from "react";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import {
  ASK_BEFORE_DESCRIPTION,
  ASK_BEFORE_LABELS,
  ASK_BEFORE_TITLE,
} from "./ask-first-copy";
import { LabelSelect } from "./rules";

/**
 * Ask before: Risky changes or Every change, the person's `enabled` approval preference, in Settings →
 * Approvals, worded as the card a Bot draws when it changes it (shared/approval-settings-words.ts).
 *
 * FOUND ON STAGING (16 Dec 2026): onboarding still offered it as an "Extra vigilant" switch after
 * the screen and the card said "Ask before: Every change / Risky changes", so a person met one
 * setting under two names. Onboarding now offers it as one switch under the same name, "Ask before
 * every change" (onboarding/ask-before-preference.tsx), and this row is Settings' alone.
 */
export function AskBeforeRow({
  enabled,
  disabled,
  onChange,
}: {
  /** True is Every change. */
  enabled: boolean;
  disabled?: boolean;
  onChange: (enabled: boolean) => void;
}) {
  const descriptionId = useId();
  return (
    <Item size="sm">
      {/*
       * Room for its words before the choice: on a phone the choice goes under them, instead of the
       * words narrowing to a column a word or two wide beside it (found at 375px, 18 Dec 2026).
       */}
      <ItemContent className="min-w-48">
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
