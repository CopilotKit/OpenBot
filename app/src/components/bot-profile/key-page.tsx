import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, type LinkOptions, type LinkProps } from "@tanstack/react-router";
import { type ReactNode, useId, useState } from "react";
import {
  hasConnection,
  setupLink,
} from "@/components/bot-profile/setup-fields";
import { ConfirmDialog } from "@/components/layout/confirm-dialog";
import {
  PageCard,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { botChange } from "@/lib/agents/form";
import {
  removeAgentKeyMutationOptions,
  updateAgentMutationOptions,
} from "@/lib/agents/mutations";
import { type AgentProfile, agentQueryOptions } from "@/lib/agents/queries";
import { useWayOut } from "@/lib/history-trail";
import {
  type Failure,
  failureOf,
  failureSaid,
  loadFailure,
} from "@/lib/load-failure";
import { NotReadYet } from "@/lib/value-unknown";
import { queryClient } from "@/query-client";

/**
 * The Key row's summary on Setup: whether a key is set, said as what it does, so it can't be read
 * as the "Key for tools" just under it (the key the Bot's own agent calls OpenBot with). Never the
 * key: the server doesn't send it back.
 */
export function keySummary(agent: AgentProfile): string {
  return agent.hasAuth
    ? "A key is set. OpenBot sends it to the agent with every request."
    : "No key is set. OpenBot sends requests to the agent without one.";
}

/** Said when Save is pressed with nothing in the field: an empty key would set none. */
const KEY_EMPTY = "Enter the key your agent expects.";

/**
 * The key a Bot's address sits behind, on a screen of its own under its Setup: add one, or replace
 * or remove the one set. Write-only: the field always starts empty, because the key set now is never
 * sent back to be shown, and nothing typed is kept anywhere but the field.
 *
 * The field is the New Bot sheet's Key field. Saved, it is the update's write-only `auth`, as the
 * New Bot sheet sends it (`agentInputFrom`); an empty field is refused here, since sent it would
 * leave the key as it is. Removing says beside its button what it does, and asks nothing more.
 * Either way the person goes back to Setup, where the row reads the server's answer.
 *
 * Any Bot at an address of its own has it, whatever runs it. Only whoever manages the Bot can
 * change it; anybody else is told so.
 */
export function BotKeyPage({ agentId }: { agentId: string }) {
  const bot = useQuery(agentQueryOptions(agentId));
  const agent = bot.data;
  return (
    <PageShell
      backButton={{ label: "Setup", linkProps: setupLink(agentId) }}
      // Nothing said of the key until the Bot is read, so Add never flickers to Replace.
      description={
        agent
          ? agent.hasAuth
            ? "A key is set. Save a new one to replace it."
            : "Add the key this Bot’s agent expects."
          : undefined
      }
      title={agent ? (agent.hasAuth ? "Replace key" : "Add key") : "Key"}
    >
      {bot.isPending ? (
        <NotReadYet
          loading="Opening this Bot"
          read={bot}
          said="Couldn't open this Bot. Try again in a moment."
        />
      ) : bot.error ? (
        <p className="text-destructive text-sm" role="alert">
          {loadFailure(
            bot.error,
            "Couldn't open this Bot. It may not be shared with you.",
          )}
        </p>
      ) : !agent || !hasConnection(agent) ? (
        <p className="text-muted-foreground text-sm">
          This Bot runs inside OpenBot, so it has no key to set.
        </p>
      ) : !agent.canManage ? (
        <p className="text-muted-foreground text-sm">
          Only whoever manages this Bot can change its key.
        </p>
      ) : (
        <>
          <KeyForm agent={agent} />
          {agent.hasAuth ? <RemoveKey agent={agent} /> : null}
        </>
      )}
    </PageShell>
  );
}

/** What removing the key does, said beside Remove and in the question before it. */
export const REMOVE_KEY_SAID =
  "OpenBot stops sending it to the agent right away. If the agent needs a key, this Bot stops working until you add one again.";

function KeyForm({ agent }: { agent: AgentProfile }) {
  // Back to Setup, or to the conversation whose notice opened this ("Add a key").
  const out = useWayOut(setupLink(agent.id) as LinkOptions);
  return (
    <BotKeyForm
      agent={agent}
      cancel={
        <Button
          render={(props) => (
            <Link
              {...props}
              {...(out.link as LinkProps)}
              onClick={(event) => {
                out.onClick?.(event);
                props.onClick?.(event);
              }}
            />
          )}
          variant="outline"
        >
          Cancel
        </Button>
      }
      onDone={() => out.leave()}
    />
  );
}

/**
 * The Key field and its Save: the Key screen draws it, and so does Bot settings' Key page, so there
 * is one check and one write. `onDone` is where a save goes; `cancel` is the screen's way back.
 */
export function BotKeyForm({
  agent,
  onDone,
  cancel,
}: {
  agent: AgentProfile;
  onDone: () => unknown;
  cancel: ReactNode;
}) {
  const update = useMutation(updateAgentMutationOptions(queryClient));
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<Failure | null>(null);
  const fieldId = useId();
  const errorId = useId();
  const [field, setField] = useState<HTMLInputElement | null>(null);
  const refuse = (failure: Failure) => {
    setError(failure);
    field?.focus();
  };
  const submit = async () => {
    const value = draft.trim();
    if (!value) {
      refuse({ message: KEY_EMPTY });
      return;
    }
    try {
      await update.mutateAsync({
        agentId: agent.id,
        // The key alone: every other field stays as the server has it.
        input: botChange({ authValue: value }),
      });
      await onDone();
    } catch (failure) {
      refuse(failureOf(failure, "Couldn't save the key. Try again."));
    }
  };
  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <PageCard
        footer={
          <>
            {cancel}
            <Button disabled={update.isPending} type="submit">
              {update.isPending ? "Saving…" : "Save"}
            </Button>
          </>
        }
      >
        <Field>
          <FieldLabel htmlFor={fieldId}>Key</FieldLabel>
          <Input
            autoComplete="off"
            autoFocus
            id={fieldId}
            onChange={(event) => setDraft(event.target.value)}
            placeholder="Bearer …"
            ref={setField}
            type="password"
            value={draft}
            {...(error
              ? { "aria-invalid": true, "aria-describedby": errorId }
              : {})}
          />
          <FieldDescription>
            Sent as an <code>Authorization</code> header with every request, and
            stored encrypted.
          </FieldDescription>
          {error ? (
            <p className="text-destructive text-sm" id={errorId} role="alert">
              {failureSaid(error)}
            </p>
          ) : null}
        </Field>
      </PageCard>
    </form>
  );
}

/**
 * Removing the key, as an AI provider is disconnected on its page: a row saying what happens, and
 * the button beside it, which asks first (ConfirmDialog). A refusal is said in the dialog.
 */
function RemoveKey({ agent }: { agent: AgentProfile }) {
  const out = useWayOut(setupLink(agent.id) as LinkOptions);
  const remove = useMutation(removeAgentKeyMutationOptions(queryClient));
  const [asking, setAsking] = useState(false);
  return (
    <PageSection title="Remove">
      <PageRows>
        <Item size="sm">
          <ItemContent>
            <ItemTitle>Remove the key</ItemTitle>
            <ItemDescription className="line-clamp-none">
              {REMOVE_KEY_SAID}
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <Button
              disabled={remove.isPending}
              onClick={() => {
                remove.reset();
                setAsking(true);
              }}
              size="sm"
              variant="destructive"
            >
              {remove.isPending ? "Removing…" : "Remove"}
            </Button>
          </ItemActions>
        </Item>
      </PageRows>
      <ConfirmDialog
        action="Remove"
        error={remove.error}
        onConfirm={() =>
          remove
            .mutateAsync(agent.id)
            .then(() => {
              setAsking(false);
              out.leave();
            })
            // Said in the dialog from remove.error.
            .catch(() => {})
        }
        onOpenChange={setAsking}
        open={asking}
        pending={remove.isPending}
        pendingAction="Removing…"
        title="Remove this Bot's key?"
      >
        <p>{REMOVE_KEY_SAID}</p>
      </ConfirmDialog>
      {!asking && remove.error ? (
        <p className="mt-3 text-destructive text-sm" role="alert">
          {failureSaid(remove.error)}
        </p>
      ) : null}
    </PageSection>
  );
}
