import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment } from "react";
import { AppMark, readAppLabel } from "@/components/chief-of-staff/sees-more";
import { IconPlug } from "@/components/icons";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
  WHOLE_ROWS,
} from "@/components/layout/page-shell";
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
import {
  type AppChange,
  updateChiefOfStaffAppsMutationOptions,
} from "@/lib/chief-of-staff/mutations";
import {
  chiefOfStaffAppsQueryOptions,
  type ReadApp,
} from "@/lib/chief-of-staff/queries";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import { NotReadYet } from "@/lib/value-unknown";
import { queryClient } from "@/query-client";
import { useCoordinator } from "./coordinator";
import { BACK_TO_CHECKS, NavRow, SetUpSection } from "./parts";

const APPS_UNREAD = "Couldn't load your connectors. Try again in a moment.";

/**
 * CONNECTORS TO READ, opened from Checks across Bots → Connectors: each account the person connected,
 * with a switch for whether these checks read it, saved as it changes. Only their own accounts, read
 * only: nothing is changed and no Bot is given access. A cut-off one says to reconnect it.
 *
 * Its list is the coordinator's, which the server makes on a read, so it is read only once one is
 * known (`useCoordinator`).
 */
export function ConnectorsToReadPage() {
  const { known, settled, off } = useCoordinator();
  const apps = useQuery({ ...chiefOfStaffAppsQueryOptions(), enabled: known });
  const update = useMutation(
    updateChiefOfStaffAppsMutationOptions(queryClient),
  );
  const pending: AppChange | undefined = update.isPending
    ? update.variables
    : undefined;
  const list = apps.data ?? [];
  const reads = (app: ReadApp) =>
    pending?.appId === app.appId ? pending.enabled : app.enabled;
  return (
    <PageShell
      backButton={BACK_TO_CHECKS}
      className={WHOLE_ROWS}
      description="Only your accounts. These checks can read from the connections you choose. They can’t change anything or share access with a Bot."
      title="Connections to read"
    >
      {settled && !known ? <SetUpSection /> : null}
      {known ? (
        <PageSection>
          {apps.isPending ? (
            <NotReadYet
              loading="Loading your connectors"
              read={apps}
              rows={3}
              said={APPS_UNREAD}
            />
          ) : apps.error ? (
            <p className="text-destructive text-sm" role="alert">
              {loadFailure(apps.error, APPS_UNREAD)}
            </p>
          ) : list.length === 0 ? (
            <PageEmpty
              action={
                <Button
                  render={(props) => <Link to="/connections" {...props} />}
                  size="sm"
                  variant="outline"
                >
                  Open Connectors
                </Button>
              }
              icon={IconPlug}
              title="No connections yet"
            >
              Connect an account to let these checks read from it.
            </PageEmpty>
          ) : (
            <PageRows>
              {list.map((app, index) => (
                <Fragment key={app.appId}>
                  {index > 0 ? <Separator /> : null}
                  <Item data-app-id={app.appId} size="sm">
                    <ItemMedia variant="icon">
                      <AppMark id={app.appId} name={app.name} />
                    </ItemMedia>
                    <ItemContent>
                      <ItemTitle>
                        <span className="truncate">{app.name}</span>
                        {app.needsReconnect ? (
                          <Badge variant="warning">Needs reconnecting</Badge>
                        ) : null}
                      </ItemTitle>
                      <ItemDescription>
                        {app.needsReconnect
                          ? "Reconnect to resume checks."
                          : reads(app)
                            ? "These checks read it."
                            : "These checks don't read it."}
                      </ItemDescription>
                    </ItemContent>
                    <ItemActions>
                      <Switch
                        aria-label={readAppLabel(app.name)}
                        checked={reads(app)}
                        data-proactivity-setting="chief-of-staff-apps"
                        disabled={off === "admin" || update.isPending}
                        onCheckedChange={(enabled) =>
                          update.mutate({ appId: app.appId, enabled })
                        }
                      />
                    </ItemActions>
                  </Item>
                </Fragment>
              ))}
            </PageRows>
          )}
          {update.error ? (
            <p className="mt-4 text-destructive text-sm" role="alert">
              {failureSaid(update.error)}
            </p>
          ) : null}
        </PageSection>
      ) : null}
      <PageSection>
        <PageRows>
          <NavRow
            icon={IconPlug}
            link={{ to: "/connections" }}
            slot="manage-connectors"
            title="Manage connectors"
          />
        </PageRows>
      </PageSection>
    </PageShell>
  );
}
