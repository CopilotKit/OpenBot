import {
  type ApprovalChoice,
  choiceWords,
} from "@openbot/shared/approval-choices";
import { createRoot } from "react-dom/client";
import { DecisionCard } from "@/components/decisions/decision-card";
import { ApprovalRulesApproval } from "@/components/settings-tools/approval-rules-card";
import type { GovernanceChange } from "@/components/settings-tools/governance-tool-results";
import { READ_ONLY_CHANGE } from "./settings-tool-cards-governance.calls";

/**
 * Approval cards in a conversation's column, for approval-choices-browser.test.tsx: as wide and as
 * tall as the address says (`?width=&height=`), scrolling as the transcript's viewport does, so each
 * card folds to fit it as it would in the app.
 *
 * The first is the card the connector permissions journey found broken: a change to 26 of a
 * connector's actions at once, whose body (which way it moves protection, the summary, Review 26
 * changes) is long, asked with Allow once and Deny. The second asks before a Bot uses an app, with
 * every answer an approval can have, under a short body.
 */
const params = new URLSearchParams(location.search);
const width = Number(params.get("width") ?? 360);
const height = Number(params.get("height") ?? 410);

const options = (choices: ApprovalChoice[]) =>
  choices.map((choice) => ({
    value: choice,
    label: choiceWords(choice).label,
    description: choiceWords(choice).description,
  }));

/** The change as the server sends it: its protection one of the directions it names. */
const CHANGE = READ_ONLY_CHANGE as GovernanceChange;

const READ_ONLY_ARGS = {
  scope: "organization",
  action: "set_read_only",
  connector: "Google Calendar",
  readOnly: true,
};

function Screen() {
  return (
    <div className="overflow-y-auto px-4" data-column style={{ width, height }}>
      <section aria-label="A change to many actions">
        <DecisionCard
          caption="Changes to your organization ask you every time."
          onSubmit={() => {}}
          options={options(["allow_once", "deny"])}
          title="Make a connector read-only for everyone's Bots"
        >
          <ApprovalRulesApproval asked={READ_ONLY_ARGS} change={CHANGE} />
        </DecisionCard>
      </section>
      <section aria-label="An app's action">
        <DecisionCard
          caption="Scout asks before it sends email."
          onSubmit={() => {}}
          options={options([
            "allow_once",
            "allow_conversation",
            "allow_always",
            "deny",
          ])}
          title="Send an email on Gmail"
        >
          <p className="text-sm">To dana@northwind.example: Q4 board update</p>
        </DecisionCard>
      </section>
    </div>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<Screen />);
