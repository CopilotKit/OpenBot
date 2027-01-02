import { useMutation, useQuery } from "@tanstack/react-query";
import { Fragment, useId, useState } from "react";
import {
  IconBrandGithub,
  IconCheck,
  IconChevronDown,
  IconPlus,
} from "@/components/icons";
import { ConfirmDialog } from "@/components/layout/confirm-dialog";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import { copyText } from "@/components/settings/linked-accounts";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemFooter,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { failureSaid } from "@/lib/load-failure";
import { addressForOutside, usePublicAppAddress } from "@/lib/public-address";
import {
  createGithubBindingMutationOptions,
  githubBindingsQueryOptions,
  removeGithubBindingMutationOptions,
} from "@/lib/responsibilities";
import { NotReadYet } from "@/lib/value-unknown";
import { queryClient } from "@/query-client";

/**
 * The repositories whose GitHub events can start this person's responsibilities. One per person, not
 * per Bot: an event reaches every responsibility subscribed to it, whichever Bot holds it.
 *
 * Each repository is a row carrying the webhook address to paste into GitHub. Adding one is two
 * inputs, so it is a dialog opened from the section's action.
 */
export function GithubSources() {
  const bindings = useQuery(githubBindingsQueryOptions());
  const publicAddress = usePublicAppAddress();
  const remove = useMutation(removeGithubBindingMutationOptions(queryClient));
  const [adding, setAdding] = useState(false);
  /** The repository asked about before it is removed, kept while the dialog closes. */
  const [dropping, setDropping] = useState<{
    id: string;
    repository: string;
  } | null>(null);
  const [asking, setAsking] = useState(false);
  // A refused removal is said in the dialog that asked, while it is open.
  const error = bindings.error ?? (asking ? null : remove.error);
  return (
    <PageSection
      action={
        <Button onClick={() => setAdding(true)} size="sm" variant="ghost">
          <IconPlus />
          Add a repository
        </Button>
      }
      description="Events from these repositories, like issues.opened, can start work on a goal."
      title="Repositories"
    >
      <HowToSetUp />
      {error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {failureSaid(error)}
        </p>
      ) : null}
      {bindings.isPending || !bindings.data ? (
        <NotReadYet
          className="mt-4"
          loading="Loading your repositories"
          read={bindings}
          said="Couldn't load your repositories. Try again in a moment."
          saidElsewhere
        />
      ) : bindings.data.length === 0 ? (
        <PageEmpty
          action={
            <Button onClick={() => setAdding(true)} size="sm" variant="outline">
              <IconPlus />
              Add a repository
            </Button>
          }
          icon={IconBrandGithub}
          title="No repositories yet"
        >
          Repositories you add show up here with their webhook address.
        </PageEmpty>
      ) : (
        <PageRows>
          {bindings.data.map((binding, index) => (
            <Fragment key={binding.id}>
              {index > 0 ? <Separator /> : null}
              <RepositoryRow
                // The server's whole address for it, on the address it gives programs; a
                // server from before `webhookUrl` is reached on its own web address, never
                // OpenBot Desktop's on this computer.
                address={
                  binding.webhookUrl ??
                  addressForOutside(binding.webhookPath, publicAddress)
                }
                onRemove={() => {
                  remove.reset();
                  setDropping({
                    id: binding.id,
                    repository: binding.repository,
                  });
                  setAsking(true);
                }}
                removing={remove.isPending}
                repository={binding.repository}
              />
            </Fragment>
          ))}
        </PageRows>
      )}
      {adding ? <AddRepositoryDialog onClose={() => setAdding(false)} /> : null}
      <ConfirmDialog
        action="Remove"
        error={remove.error}
        onConfirm={() => {
          if (!dropping) return;
          remove.mutate(dropping.id, { onSuccess: () => setAsking(false) });
        }}
        onOpenChange={setAsking}
        open={asking}
        pending={remove.isPending}
        pendingAction="Removing…"
        title={`Remove ${dropping?.repository ?? "this repository"}?`}
      >
        <p>
          Its events stop starting work on your goals, and its webhook secret
          stops working. You can add it again.
        </p>
      </ConfirmDialog>
    </PageSection>
  );
}

/**
 * The steps to connect a repository's events, folded away: they are read once, when a repository
 * is added, and then they only pushed the rows down.
 */
function HowToSetUp() {
  return (
    <Collapsible className="mt-2">
      <CollapsibleTrigger
        render={<Button className="-ml-2" size="sm" variant="ghost" />}
      >
        How to set up
        <IconChevronDown
          className="transition-transform in-data-[panel-open]:rotate-180"
          data-icon="inline-end"
        />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ol className="mt-2 mb-4 list-decimal space-y-1 pl-5 text-muted-foreground text-sm">
          <li>Add a repository here, with a webhook secret.</li>
          <li>Copy its webhook address.</li>
          <li>
            In GitHub, add a webhook to the repository with that address and the
            same secret.
          </li>
        </ol>
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * One repository: Copy webhook address and Remove. The address used to be drawn in full on the row,
 * a long raw address nobody reads, so one press copies it.
 *
 * Where the copy fails (OpenBot served over plain http has no clipboard), the row says so and shows
 * the address on a line of its own, the row's full width, selected with one click. "Copied" is
 * said to a screen reader too, since the button's own words change only on screen.
 */
function RepositoryRow({
  address,
  repository,
  removing,
  onRemove,
}: {
  address: string;
  repository: string;
  removing: boolean;
  onRemove: () => void;
}) {
  const [copied, setCopied] = useState<boolean | null>(null);
  return (
    <Item size="sm">
      <ItemContent>
        <ItemTitle>{repository}</ItemTitle>
      </ItemContent>
      <ItemActions>
        <Button
          aria-label={
            copied ? undefined : `Copy webhook address for ${repository}`
          }
          onClick={async () =>
            setCopied(await copyText(address, navigator.clipboard))
          }
          size="sm"
          variant="outline"
        >
          {copied ? <IconCheck data-icon="inline-start" /> : null}
          {copied ? "Copied" : "Copy webhook address"}
        </Button>
        <span aria-live="polite" className="sr-only">
          {copied ? "Copied" : ""}
        </span>
        {/* Remove, not Disconnect: Disconnect is the account's, above. */}
        <Button
          aria-label={`Remove ${repository}`}
          disabled={removing}
          onClick={onRemove}
          size="sm"
          variant="outline"
        >
          Remove
        </Button>
      </ItemActions>
      {copied === false ? (
        <ItemFooter className="flex-col items-start gap-1">
          <p className="text-destructive text-xs" role="alert">
            Couldn't copy. Select the address and copy it yourself.
          </p>
          <code className="w-full select-all break-all font-mono text-muted-foreground text-xs">
            {address}
          </code>
        </ItemFooter>
      ) : null}
    </Item>
  );
}

/**
 * A repository and the webhook secret GitHub will sign its events with.
 */
function AddRepositoryDialog({ onClose }: { onClose: () => void }) {
  const formId = useId();
  const [repository, setRepository] = useState("");
  const [secret, setSecret] = useState("");
  const create = useMutation(createGithubBindingMutationOptions(queryClient));
  return (
    <Dialog onOpenChange={(next) => !next && onClose()} open>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add a repository</DialogTitle>
          <DialogDescription>
            Use the same secret when you add the webhook in GitHub.
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="mt-4">
          {/* The submit button is in the footer and reaches this form by id, so DialogBody stays a
              direct child of DialogContent and keeps scrolling. */}
          <form
            id={formId}
            onSubmit={(event) => {
              event.preventDefault();
              create.mutate(
                { repository, secret },
                {
                  onSuccess: () => {
                    setSecret("");
                    setRepository("");
                    onClose();
                  },
                },
              );
            }}
          >
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor={`${formId}-repository`}>
                  Repository
                </FieldLabel>
                <Input
                  autoFocus
                  id={`${formId}-repository`}
                  onChange={(event) => setRepository(event.target.value)}
                  placeholder="owner/repository"
                  required
                  value={repository}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor={`${formId}-secret`}>
                  Webhook secret
                </FieldLabel>
                <Input
                  autoComplete="new-password"
                  id={`${formId}-secret`}
                  onChange={(event) => setSecret(event.target.value)}
                  required
                  type="password"
                  value={secret}
                />
              </Field>
            </FieldGroup>
          </form>
          {create.error ? (
            <p className="text-destructive text-sm" role="alert">
              {failureSaid(create.error)}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button onClick={onClose} size="sm" variant="outline">
            Cancel
          </Button>
          <Button
            disabled={create.isPending}
            form={formId}
            size="sm"
            type="submit"
          >
            Connect events
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
