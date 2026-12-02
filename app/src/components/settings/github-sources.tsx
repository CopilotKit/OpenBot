import {
  IconBrandGithub,
  IconCheck,
  IconChevronDown,
  IconPlus,
} from "@/components/icons";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Fragment, useId, useState } from "react";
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
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import {
  createGithubBindingMutationOptions,
  githubBindingsQueryOptions,
  removeGithubBindingMutationOptions,
} from "@/lib/responsibilities";
import { queryClient } from "@/query-client";
import { failureSaid } from "@/lib/load-failure";

/**
 * The repositories whose GitHub events can start this person's responsibilities. One per person, not
 * per Bot: an event reaches every responsibility subscribed to it, whichever Bot holds it.
 *
 * Each repository is a row carrying the webhook address to paste into GitHub. Adding one is two
 * inputs, so it is a dialog opened from the section's action.
 */
export function GithubSources() {
  const bindings = useQuery(githubBindingsQueryOptions());
  const remove = useMutation(removeGithubBindingMutationOptions(queryClient));
  const [adding, setAdding] = useState(false);
  const error = bindings.error ?? remove.error;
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
      {bindings.isPending || !bindings.data ? null : bindings.data.length ===
        0 ? (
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
              <Item size="sm">
                <ItemMedia variant="icon">
                  <IconBrandGithub />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{binding.repository}</ItemTitle>
                </ItemContent>
                <ItemActions>
                  <CopyWebhookAddress
                    address={`${window.location.origin}${binding.webhookPath}`}
                    repository={binding.repository}
                  />
                  {/* Remove, not Disconnect: Disconnect is the account's, above. */}
                  <Button
                    aria-label={`Remove ${binding.repository}`}
                    disabled={remove.isPending}
                    onClick={() => remove.mutate(binding.id)}
                    size="sm"
                    variant="outline"
                  >
                    Remove
                  </Button>
                </ItemActions>
              </Item>
            </Fragment>
          ))}
        </PageRows>
      )}
      {adding ? <AddRepositoryDialog onClose={() => setAdding(false)} /> : null}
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
 * The address GitHub sends a repository's events to, copied with one press. It used to be drawn in
 * full on the row, a long raw address nobody reads. If the copy fails, the address is shown so it
 * can be copied by hand.
 */
function CopyWebhookAddress({
  address,
  repository,
}: {
  address: string;
  repository: string;
}) {
  const [copied, setCopied] = useState<boolean | null>(null);
  return (
    <>
      {copied === false ? (
        <span className="break-all font-mono text-muted-foreground text-xs">
          {address}
        </span>
      ) : null}
      <Button
        aria-label={`Copy webhook address for ${repository}`}
        onClick={async () =>
          setCopied(await copyText(address, navigator.clipboard))
        }
        size="sm"
        variant="outline"
      >
        {copied ? <IconCheck data-icon="inline-start" /> : null}
        {copied ? "Copied" : "Copy webhook address"}
      </Button>
    </>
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
