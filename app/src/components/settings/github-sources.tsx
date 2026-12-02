import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, type LinkProps, useNavigate } from "@tanstack/react-router";
import { Fragment, useId, useState } from "react";
import {
  IconBrandGithub,
  IconCheck,
  IconChevronDown,
  IconPlus,
} from "@/components/icons";
import {
  PageCard,
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { copyText } from "@/components/settings/linked-accounts";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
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
import {
  createGithubBindingMutationOptions,
  githubBindingsQueryOptions,
  removeGithubBindingMutationOptions,
} from "@/lib/responsibilities";
import { queryClient } from "@/query-client";

/** GitHub's page under Apps, where the repositories are listed. */
const GITHUB_PAGE = {
  to: "/connections/$key",
  params: { key: "github" },
} satisfies LinkProps;

/** The screen a repository is added on, beside GitHub's page. */
const ADD_REPOSITORY_PAGE = {
  to: "/connections/$key/repositories/new",
  params: { key: "github" },
} satisfies LinkProps;

/**
 * The repositories whose GitHub events can start this person's responsibilities. One per person, not
 * per Bot: an event reaches every responsibility subscribed to it, whichever Bot holds it.
 *
 * Each repository is a row carrying the webhook address to paste into GitHub. Adding one is two
 * inputs, on a screen of its own (`AddGithubRepositoryPage`) opened from the section's action.
 */
export function GithubSources() {
  const bindings = useQuery(githubBindingsQueryOptions());
  const remove = useMutation(removeGithubBindingMutationOptions(queryClient));
  const error = bindings.error ?? remove.error;
  return (
    <PageSection
      action={
        <Button
          render={(props) => <Link {...props} {...ADD_REPOSITORY_PAGE} />}
          size="sm"
          variant="ghost"
        >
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
            <Button
              render={(props) => <Link {...props} {...ADD_REPOSITORY_PAGE} />}
              size="sm"
              variant="outline"
            >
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
                address={`${window.location.origin}${binding.webhookPath}`}
                onRemove={() => remove.mutate(binding.id)}
                removing={remove.isPending}
                repository={binding.repository}
              />
            </Fragment>
          ))}
        </PageRows>
      )}
    </PageSection>
  );
}

/**
 * The steps to connect a repository's events, folded away: they are read once, when a repository
 * is added, and then they only pushed the rows down.
 */
function HowToSetUp() {
  return (
    <Collapsible className="flex flex-col items-start gap-3">
      <CollapsibleTrigger render={<Button size="sm" variant="ghost" />}>
        How to set up
        <IconChevronDown
          className="transition-transform in-data-[panel-open]:rotate-180"
          data-icon="inline-end"
        />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ol className="list-decimal space-y-1 pl-5 text-muted-foreground text-sm">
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
 * Adding a repository: the repository and the webhook secret GitHub will sign its events with, on a
 * screen of its own reached from GitHub's page, which it returns to once the repository is added.
 *
 * It was a dialog over GitHub's page. Two fields still make a thing to add, so it has an address and
 * a Back button like every other Add screen.
 */
export function AddGithubRepositoryPage() {
  const formId = useId();
  const navigate = useNavigate();
  const [repository, setRepository] = useState("");
  const [secret, setSecret] = useState("");
  const create = useMutation(createGithubBindingMutationOptions(queryClient));
  return (
    <PageShell
      backButton={{ label: "GitHub", linkProps: GITHUB_PAGE }}
      description="You'll get a webhook address to add in GitHub with the same secret."
      title="Add a repository"
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          create.mutate(
            { repository, secret },
            { onSuccess: () => navigate(GITHUB_PAGE) },
          );
        }}
      >
        <PageCard
          footer={
            <>
              <Button
                render={(props) => <Link {...props} {...GITHUB_PAGE} />}
                variant="outline"
              >
                Cancel
              </Button>
              <Button disabled={create.isPending} type="submit">
                {create.isPending ? "Connecting…" : "Connect events"}
              </Button>
            </>
          }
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
            {create.error ? (
              <FieldError>{failureSaid(create.error)}</FieldError>
            ) : null}
          </FieldGroup>
        </PageCard>
      </form>
    </PageShell>
  );
}
