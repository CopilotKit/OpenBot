import { useMutation, useQuery } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef } from "react";
import { BotAllowedModels } from "@/components/bot-admin/allowed-models";
import { ALLOWED_MODELS_SAID } from "@/components/bot-profile/default-model";
import { BotKeyForm, REMOVE_KEY_SAID } from "@/components/bot-profile/key-page";
import {
  deleteSaid,
  resetLines,
  resetSaid,
  sharedKeptSaid,
} from "@/components/bot-profile/manage";
import {
  AGENT_URL_FIELD,
  SetupFieldForm,
} from "@/components/bot-profile/setup-fields";
import { useSidePanel } from "@/components/redesign-shell/side-panel/side-panel";
import { Button } from "@/components/ui/button";
import {
  deleteAgentMutationOptions,
  removeAgentKeyMutationOptions,
} from "@/lib/agents/mutations";
import type { AgentProfile } from "@/lib/agents/queries";
import { resetBotMutationOptions } from "@/lib/bot-lifecycle/mutations";
import { botResetPlanQueryOptions } from "@/lib/bot-lifecycle/queries";
import {
  deploymentCapabilitiesQueryOptions,
  useOffersMemory,
} from "@/lib/deployment/queries";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import { queryClient } from "@/query-client";

/*
 * THE PAGES OF BOT SETTINGS' SETUP THAT TODAY'S BOT PAGE HAS AND THE DESIGN DOESN'T DRAW: Reset Bot
 * and Delete Bot (today's Manage section), the Connected agent's Agent URL and Key (today's screens of
 * their own), and Allowed models (today's dialog under Default model). Each is a page of the panel,
 * drawn in the design's own patterns: a question page for what can't be undone (the design's "Delete
 * skill?" and "Remove fact?": what it does, then Cancel and the change in red), and the design's form
 * for a field. Every read, write and word is today's, from the component that draws it today.
 */

function usePersonal(): boolean {
  return (
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal"
  );
}

/**
 * The design's question page (`editor(..., 'Delete', true)`): what the change does, anything else it
 * lists, why the server refused it, then Cancel and the change in red. It takes focus as it opens, so
 * its question is what is read next.
 */
function ConfirmPage({
  said,
  children,
  action,
  pendingAction,
  pending,
  disabled = false,
  error,
  onConfirm,
  onCancel,
  cancelWord = "Cancel",
  done,
}: {
  said: string;
  children?: ReactNode;
  action: string;
  pendingAction: string;
  pending: boolean;
  disabled?: boolean;
  error: Error | null;
  onConfirm: () => void;
  onCancel: () => void;
  cancelWord?: string;
  /** Said once the change is made, in place of the change's button. */
  done?: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.focus({ preventScroll: true });
  }, []);
  return (
    <div className="bot-settings-confirm" ref={box} tabIndex={-1}>
      <p className="bot-settings-copy">{said}</p>
      {children}
      {error ? (
        <p className="bot-settings-refused" role="alert">
          {failureSaid(error)}
        </p>
      ) : null}
      {done ? (
        <p className="bot-settings-copy" role="status">
          {done}
        </p>
      ) : null}
      <div className="bot-settings-actions">
        <Button
          className="bot-settings-act"
          disabled={pending}
          onClick={onCancel}
          size="sm"
          variant="outline"
        >
          {cancelWord}
        </Button>
        {done ? null : (
          <Button
            className="bot-settings-act"
            data-danger=""
            disabled={pending || disabled}
            onClick={onConfirm}
            size="sm"
          >
            {pending ? pendingAction : action}
          </Button>
        )}
      </div>
    </div>
  );
}

/**
 * Reset Bot: what a reset would delete, counted by the server first, then "Delete and reset". It
 * deletes only what the Bot has with this person; shared conversations and memories they told it
 * themselves are kept. Done, it says so, and Close goes back.
 */
export function ResetBotPage({
  bot,
  back,
}: {
  bot: AgentProfile;
  back: () => void;
}) {
  const plan = useQuery(botResetPlanQueryOptions(bot.id));
  const reset = useMutation(resetBotMutationOptions(queryClient));
  const memory = useOffersMemory();
  const personal = usePersonal();
  const lines = plan.data ? resetLines(plan.data) : [];
  return (
    <ConfirmPage
      action="Delete and reset"
      cancelWord={reset.isSuccess ? "Close" : "Cancel"}
      disabled={!plan.data || lines.length === 0}
      done={
        reset.isSuccess ? `Done. ${bot.name} starts fresh with you.` : undefined
      }
      error={reset.error}
      onCancel={back}
      onConfirm={() => reset.mutate(bot.id)}
      pending={reset.isPending}
      pendingAction="Resetting…"
      said={resetSaid(bot.name, personal)}
    >
      {plan.isPending || reset.isSuccess ? null : plan.error ? (
        <p className="bot-settings-refused" role="alert">
          {loadFailure(
            plan.error,
            "Couldn't check what a reset would delete. Try again.",
          )}
        </p>
      ) : (
        <>
          {lines.length === 0 ? (
            <p className="bot-settings-copy">
              There's nothing of yours to delete.
            </p>
          ) : (
            <>
              <h3 className="bot-settings-subhead">This will delete:</h3>
              <ul className="bot-settings-list">
                {lines.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </>
          )}
          {plan.data.sharedConversationsKept > 0 ? (
            <p className="bot-settings-copy">
              {sharedKeptSaid(plan.data.sharedConversationsKept)}
            </p>
          ) : null}
          {/* Where memory isn't offered there are no memories to keep (see `offersMemory`). */}
          {memory ? (
            <p className="bot-settings-copy">
              Memories you told a Bot yourself are kept.
            </p>
          ) : null}
        </>
      )}
    </ConfirmPage>
  );
}

/**
 * Delete Bot, for whoever may manage it: what deleting does, then Delete. Deleted, the panel closes;
 * the conversation beside it stays readable, as a deleted Bot's conversations do.
 */
export function DeleteBotPage({
  bot,
  back,
}: {
  bot: AgentProfile;
  back: () => void;
}) {
  const panel = useSidePanel();
  const remove = useMutation(deleteAgentMutationOptions(queryClient));
  const personal = usePersonal();
  if (!bot.canManage)
    return (
      <p className="bot-settings-copy">
        Only whoever manages this Bot can delete it.
      </p>
    );
  return (
    <ConfirmPage
      action="Delete"
      error={remove.error}
      onCancel={back}
      onConfirm={() =>
        remove.mutate(bot.id, { onSuccess: () => panel.close() })
      }
      pending={remove.isPending}
      pendingAction="Deleting…"
      said={deleteSaid(personal)}
    />
  );
}

/** The Bot's allowed models, the choice today's dialog holds, in the page; saved, it goes back. */
export function AllowedModelsPage({
  bot,
  back,
}: {
  bot: AgentProfile;
  back: () => void;
}) {
  return (
    <>
      <p className="bot-settings-copy">{ALLOWED_MODELS_SAID}</p>
      <div className="bot-settings-section">
        <BotAllowedModels botId={bot.id} heading={false} onSaved={back} />
      </div>
    </>
  );
}

/** The Connected agent's address, in the design's form; saved, it goes back. */
export function AgentUrlPage({
  bot,
  back,
}: {
  bot: AgentProfile;
  back: () => void;
}) {
  if (!bot.canManage)
    return (
      <p className="bot-settings-copy">
        Only whoever manages this Bot can change it.
      </p>
    );
  return (
    <>
      <p className="bot-settings-copy">{AGENT_URL_FIELD.description}</p>
      <div className="bot-settings-section">
        <SetupFieldForm
          agent={bot}
          cancel={<PanelCancel onClick={back} />}
          entry={AGENT_URL_FIELD}
          onDone={back}
        />
      </div>
    </>
  );
}

/**
 * The key the Connected agent's address sits behind: add one, or replace it, and, with one set, the
 * red row that asks before removing it (`open("removeKey")`).
 */
export function KeyPage({
  bot,
  back,
  removeRow,
}: {
  bot: AgentProfile;
  back: () => void;
  /** The row that opens Remove key?, drawn under the form where a key is set. */
  removeRow: ReactNode;
}) {
  if (!bot.canManage)
    return (
      <p className="bot-settings-copy">
        Only whoever manages this Bot can change its key.
      </p>
    );
  return (
    <>
      <p className="bot-settings-copy">
        {bot.hasAuth
          ? "A key is set. Save a new one to replace it."
          : "Add the key this Bot’s agent expects."}
      </p>
      <div className="bot-settings-section">
        <BotKeyForm
          agent={bot}
          cancel={<PanelCancel onClick={back} />}
          onDone={back}
        />
      </div>
      {bot.hasAuth ? (
        <div className="bot-settings-group">{removeRow}</div>
      ) : null}
    </>
  );
}

/** Remove key?: what removing does, then Remove. Removed, it goes back to Connected agent. */
export function RemoveKeyPage({
  bot,
  done,
  back,
}: {
  bot: AgentProfile;
  /** Where removing leads: the Connected agent page, past the Key page the key is gone from. */
  done: () => void;
  back: () => void;
}) {
  const remove = useMutation(removeAgentKeyMutationOptions(queryClient));
  return (
    <ConfirmPage
      action="Remove"
      error={remove.error}
      onCancel={back}
      onConfirm={() => remove.mutate(bot.id, { onSuccess: done })}
      pending={remove.isPending}
      pendingAction="Removing…"
      said={REMOVE_KEY_SAID}
    />
  );
}

/** Cancel in a form of the panel: back to the page it was opened from. */
function PanelCancel({ onClick }: { onClick: () => void }) {
  return (
    <Button onClick={onClick} type="button" variant="outline">
      Cancel
    </Button>
  );
}
