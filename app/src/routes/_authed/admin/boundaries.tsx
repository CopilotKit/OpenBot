import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { IconChevronRight, IconPlus, IconShieldX } from "@/components/icons";
import {
  PageAddButton,
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { StaggerItem } from "@/components/layout/stagger";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import type { BoundaryRule } from "@/lib/api/generated/model";
import {
  forbidRules,
  needsRewrite,
  permitsEverything,
  ruleKey,
  ruleLabel,
  rulesOf,
} from "@/lib/boundaries/rules";
import { saveActionPolicyMutationOptions } from "@/lib/computers/mutations";
import { actionPolicyQueryOptions } from "@/lib/computers/queries";
import { useRedesign } from "@/lib/deployment/queries";
import { failureSaid } from "@/lib/load-failure";

export const Route = createFileRoute("/_authed/admin/boundaries")({
  component: BoundariesPage,
});

const DESCRIPTION =
  "Define actions that Bots must never take. OpenBot checks these rules before a Bot acts on its computer or through a connector.";

/** Under the list when some rules still use the old rule language: how many, and what to do. */
function rewriteSaid(count: number): string {
  return count === 1
    ? "1 rule uses the old rule language. Open it to rewrite it."
    : `${count} rules use the old rule language. Open one to rewrite it.`;
}

/** One rule in words, which opens to what it is made of and what it has stopped. */
function RuleRow({ rule, index }: { rule: BoundaryRule; index: number }) {
  const label = ruleLabel(rule);
  return (
    <Item
      render={(props) => (
        <Link
          {...props}
          params={{ index: ruleKey(rule, index) }}
          to="/admin/boundaries/$index"
        />
      )}
      size="sm"
    >
      <ItemContent className="min-w-0">
        <ItemTitle>{label.name}</ItemTitle>
        {label.description ? (
          <ItemDescription>{label.description}</ItemDescription>
        ) : label.code ? (
          // A rule with no words at all is still told apart from the next by what it says.
          <ItemDescription className="line-clamp-1 font-mono">
            {label.code}
          </ItemDescription>
        ) : null}
      </ItemContent>
      <ItemActions>
        {needsRewrite(rule) ? (
          <Badge variant="warning">Rewrite this</Badge>
        ) : null}
        <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
      </ItemActions>
    </Item>
  );
}

/**
 * The deployment's boundaries, read as a list of things Bots may never do.
 *
 * It used to be one screen that was also the editor: the rule language explained in a paragraph of
 * attribute names, rules shown as raw CEL, and ready-made rules drawn as buttons. Nobody could tell
 * from it what the page was for. Now each rule is a row in words (its name, or the English it was
 * written from, never its Cedar), adding one is its own screen (`boundaries_.new.tsx`) and a rule
 * opens to what it is made of and what it has stopped (`boundaries_.$index.tsx`). A rule OpenBot
 * couldn't move to Cedar with the same result is marked on its row, so it is found from here.
 */
function BoundariesPage() {
  const queryClient = useQueryClient();
  const stored = useQuery(actionPolicyQueryOptions());
  const savePolicy = useMutation(saveActionPolicyMutationOptions(queryClient));
  const redesign = useRedesign();
  /*
   * The boundary as last read. A save puts what the server stored into that read (it normalises
   * what it keeps), and a later read, after another admin's change, replaces it in turn.
   */
  const policy = stored.data ?? null;

  const addRule = (
    <PageAddButton link={{ to: "/admin/boundaries/new" }}>
      Add rule
    </PageAddButton>
  );

  if (!policy) {
    return (
      <PageShell description={DESCRIPTION} title="Boundaries">
        {/* Nothing until the policy is known: a rule list that guesses is worse than a blank. */}
        {stored.error ? (
          <p className="text-destructive text-sm" role="alert">
            {failureSaid(stored.error)}
          </p>
        ) : null}
      </PageShell>
    );
  }

  const trial = policy.mode === "dry-run";
  const rules = forbidRules(policy);
  const toRewrite = rules.filter(needsRewrite).length;
  const permits = rulesOf(policy).filter((rule) => rule.effect === "permit");
  const allowsEverythingElse =
    permits.length === 1 && permits.every(permitsEverything);

  return (
    <PageShell
      // The new design adds a rule from a row at the foot of the list, not from the head.
      action={redesign ? undefined : addRule}
      description={DESCRIPTION}
      title="Boundaries"
    >
      <PageSection
        description={toRewrite > 0 ? rewriteSaid(toRewrite) : undefined}
        title="Bots may never"
      >
        {redesign ? (
          <PageRows>
            {rules.map((rule, index) => (
              <RuleRow index={index} key={ruleKey(rule, index)} rule={rule} />
            ))}
            <Item
              data-row="add-rule"
              render={(props) => <Link {...props} to="/admin/boundaries/new" />}
              size="sm"
            >
              <ItemMedia>
                <IconPlus className="size-4" />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>Add rule</ItemTitle>
              </ItemContent>
              <ItemActions>
                <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
              </ItemActions>
            </Item>
          </PageRows>
        ) : rules.length === 0 ? (
          <PageEmpty
            action={
              <Button
                render={(props) => (
                  <Link {...props} to="/admin/boundaries/new" />
                )}
                size="sm"
                variant="outline"
              >
                <IconPlus />
                Add rule
              </Button>
            }
            icon={IconShieldX}
            title="No rules yet"
          >
            Bots can do anything their own permissions allow.
          </PageEmpty>
        ) : (
          <PageRows>
            {rules.map((rule, index) => (
              <StaggerItem index={index} key={ruleKey(rule, index)}>
                <RuleRow index={index} rule={rule} />
                {index !== rules.length - 1 && <Separator />}
              </StaggerItem>
            ))}
          </PageRows>
        )}
      </PageSection>

      <PageSection title="How rules apply">
        <PageRows>
          <Item size="sm">
            <ItemContent>
              <ItemTitle>Trial mode</ItemTitle>
              <ItemDescription>
                {trial
                  ? "On. A matching action goes ahead and is recorded in Activity, so you can see what a rule catches before it stops anything."
                  : "Off. A matching action is stopped, and the Bot is told which rule stopped it."}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <Switch
                aria-label="Trial mode"
                checked={trial}
                disabled={savePolicy.isPending}
                onCheckedChange={(checked) =>
                  // The mode alone: the rules stay as they are in force, whoever changed them last.
                  savePolicy.mutate({
                    kind: "mode",
                    mode: checked ? "dry-run" : "enforce",
                  })
                }
              />
            </ItemActions>
          </Item>
          <Separator />
          <Item
            render={(props) => <Link {...props} to="/admin/audit" />}
            size="sm"
          >
            <ItemContent>
              <ItemTitle>Stopped actions</ItemTitle>
              <ItemDescription>
                In Activity, choose Blocked to see every action a rule stopped
                and which rule it was.
              </ItemDescription>
            </ItemContent>
            <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
          </Item>
          <Separator />
          {/*
           * Read-only, and only interesting when it is not the default. Permit rules are checked
           * after the list above and none refuses everything, so a deployment that narrowed them in
           * configuration needs to see that here rather than wonder why every action is refused.
           * Each is said in its words where it has some.
           */}
          <Item size="sm">
            <ItemContent className="min-w-0">
              <ItemTitle>Everything else</ItemTitle>
              <ItemDescription>
                {allowsEverythingElse
                  ? "Allowed. A Bot can do anything no rule above stops, within its own permissions."
                  : permits.length === 0
                    ? "Nothing else is allowed. Every action is refused."
                    : `Only what these allow: ${permits
                        .map((rule) => {
                          const label = ruleLabel(rule);
                          return label.code ?? label.name;
                        })
                        .join(" · ")}`}
              </ItemDescription>
            </ItemContent>
          </Item>
        </PageRows>
        {savePolicy.error ? (
          <p className="mt-3 text-destructive text-sm" role="alert">
            {failureSaid(savePolicy.error)}
          </p>
        ) : null}
      </PageSection>
    </PageShell>
  );
}
