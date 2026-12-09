import { useMutation } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemTitle,
} from "@/components/ui/item";
import { Switch } from "@/components/ui/switch";
import { removePluginServerMutationOptions } from "@/lib/apps/mutations";
import { type Failure, failureSaid } from "@/lib/load-failure";
import { queryClient } from "@/query-client";
import { TurnAppOffDialog } from "./turn-app-off-dialog";

/**
 * The words of the switch that turns an app off for the whole organization, in the team edition.
 * Admin's page for the app draws them, and so does the app's page under Connections for an admin, so
 * the two say the same thing about the same decision.
 *
 * DRAWN ONLY ONCE THE APP IS ADDED, and worded as what switching it does: turning it off for
 * everyone. Adding the app is never a step of its own: Connect adds it and goes on to the admin's own
 * account in one press. "Enable for this organization" was a step before Connect, and nobody reads
 * "turn it on, then connect it" as one thing.
 *
 * ONLY FOR AN APP FROM THE CATALOGUE OR THE DIRECTORY, which can be switched on again, though
 * without the connections and Bots' tools that off ended: so off asks first (`TurnAppOffDialog`). A
 * server added by its address has who it is for and Delete instead (`AddedServerRows`).
 */
export const ORGANIZATION_SWITCH = {
  title: "On for everyone",
  on: "Everyone in the organization can connect it, and Bots can be given its tools. Turning this off removes it for everyone, along with every Bot's access to its tools.",
  label: (title: string) => `${title} on for everyone in the organization`,
} as const;

/**
 * Admin's "On for everyone" row, for an app that is on, drawn on the app's page under
 * Connections for an organization's owner or admin. Turning it off removes the app for everybody, as
 * it does in Admin, and goes back to Connections, where the app is no longer listed. Then a person
 * who runs their own organization (OpenBot Cloud's usual case) adds and removes an app without
 * opening Admin. A member is shown it only for an app they added while the organization's apps are
 * open, which the server lets them remove; for any other app it refuses them.
 */
export function OrganizationAppSwitch({
  appId,
  title,
}: {
  appId: string;
  title: string;
}) {
  const navigate = useNavigate();
  // The error itself, not its words, so a hold is drawn calmly (lib/load-failure.tsx).
  const [error, setError] = useState<Failure | null>(null);
  // Off asks first: it ends everyone's connection and every Bot's tools, and on doesn't bring them back.
  const [asking, setAsking] = useState(false);
  const remove = useMutation({
    ...removePluginServerMutationOptions(queryClient),
    onError: (thrown: Error) => {
      setAsking(false);
      setError(thrown);
    },
    onSuccess: async () => {
      setAsking(false);
      await navigate({ to: "/connections" });
    },
  });
  return (
    <Item data-testid="organization-app-switch" size="sm">
      <ItemContent>
        <ItemTitle>{ORGANIZATION_SWITCH.title}</ItemTitle>
        <ItemDescription>{ORGANIZATION_SWITCH.on}</ItemDescription>
      </ItemContent>
      <ItemActions>
        <Switch
          aria-label={ORGANIZATION_SWITCH.label(title)}
          checked={!remove.isPending && !remove.isSuccess}
          disabled={remove.isPending}
          onCheckedChange={(next) => {
            if (next) return;
            setError(null);
            setAsking(true);
          }}
        />
      </ItemActions>
      <TurnAppOffDialog
        onCancel={() => setAsking(false)}
        onTurnOff={() => remove.mutate(appId)}
        open={asking}
        pending={remove.isPending}
        personal={false}
        title={title}
      />
      {error ? (
        <ItemFooter>
          <p className="text-destructive text-sm" role="alert">
            {failureSaid(error)}
          </p>
        </ItemFooter>
      ) : null}
    </Item>
  );
}
