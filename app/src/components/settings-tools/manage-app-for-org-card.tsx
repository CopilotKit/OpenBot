import { Link } from "@tanstack/react-router";
import { type ComponentType, useMemo } from "react";
import {
  IconChevronRight,
  IconCode,
  IconInbox,
  IconLayoutGrid,
  IconPlug,
  IconRobot,
  IconUserCircle,
  IconUsers,
  IconUsersGroup,
} from "@/components/icons";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { relativeTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import { AdminChangeCard, CardLabel, CardRows } from "./admin-card-parts";
import { type ChangeView, changeViewOf } from "./admin-tool-results";
import {
  appMark,
  BotRows,
  ListRows,
  NothingListed,
  OrgChangeBody,
} from "./organization-card-parts";
import {
  APP_READS,
  type AppForOrgResult,
  type AppRequest,
  appForOrgResultOf,
  type OrgComponent,
  previewBotsOf,
  previewCodeOf,
} from "./organization-tool-results";
import type { SettingsToolCardProps } from "./registry";
import { openScreen } from "./screen-link";
import { SettingsReadCard } from "./settings-read-card";

/**
 * `manage_app_for_org`: what an admin decides about the organization's apps and UI components,
 * drawn as Admin's Apps and UI components screens draw it.
 *
 * The requests list reads as Apps' Requests rows (what was asked, Urgent, who asked, their note),
 * and the components list as the UI components gallery (a dot for published, the title, the state).
 * Each change is a before and after, with who it reaches. Turning an app off names who loses it:
 * everyone in the organization, the Bots by name, and the people who own them. Publishing or saving
 * a component shows its code, because publishing puts that code in front of everyone.
 */

type IconLike = ComponentType<{ className?: string }>;

const asText = (value: unknown): string =>
  typeof value === "string" ? value.trim() : "";

/** What a call asks for, before it has an answer. */
function askedTitle(args: Record<string, unknown>): string {
  const app = asText(args.app) || "a connector";
  const component = asText(args.component) || "a component";
  const on = args.value === true || args.value === "on";
  switch (args.action) {
    case "approve_request":
      return "Approve a request";
    case "dismiss_request":
      return "Dismiss a request";
    case "withdraw_request":
      return "Withdraw your request";
    case "owner_grants":
      return `Change who can give Bots access to ${app}`;
    case "every_bot":
      return on
        ? `Give every Bot access to ${app}`
        : `Remove automatic access to ${app}`;
    case "account_mode":
      return `Change whose ${app} account Bots use`;
    case "turn_off":
      return `Turn ${app} off for everyone`;
    case "team_grants":
      return `Change which teams have ${app}`;
    case "component_bots":
      return `Change which Bots can display ${component}`;
    case "save_component":
      return `Save a draft of ${component}`;
    case "publish_component":
      return args.value === "unpublish" || args.value === false
        ? `Unpublish ${component}`
        : `Publish ${component}`;
    default:
      return "Change a connector";
  }
}

const COMPONENT_ACTIONS = new Set([
  "components",
  "component_bots",
  "save_component",
  "publish_component",
]);

/** The mark on each changed row, as the screen that row is on draws it. */
function rowIconOf(action: string): IconLike {
  switch (action) {
    case "approve_request":
    case "dismiss_request":
    case "withdraw_request":
      return IconInbox;
    case "owner_grants":
      return IconUsers;
    case "every_bot":
    case "component_bots":
      return IconRobot;
    case "account_mode":
      return IconUserCircle;
    case "team_grants":
      return IconUsersGroup;
    case "save_component":
      return IconCode;
    case "publish_component":
      return IconLayoutGrid;
    default:
      return IconPlug;
  }
}

/** The card's own mark: the screen it changes, as Admin's sidebar marks it. */
function cardIconOf(action: string): IconLike {
  if (action === "save_component") return IconCode;
  if (COMPONENT_ACTIONS.has(action)) return IconLayoutGrid;
  return IconPlug;
}

/** What the code under a change is called. */
function codeLabelOf(action: string): string {
  return action === "save_component"
    ? "Code in the draft"
    : "Code that goes live";
}

/** Whether a change shows the code it puts in front of people. */
const showsCode = (action: string) =>
  action === "publish_component" || action === "save_component";

export function ManageAppForOrgCard({
  args,
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const result = appForOrgResultOf(output);
  const action = result?.action || asText(args.action);
  return APP_READS.has(action) ? (
    <AppListCard
      action={action}
      result={result}
      state={state}
      {...(reason ? { reason } : {})}
    />
  ) : (
    <AppChangeCard
      action={action}
      args={args}
      result={result}
      state={state}
      {...(reason ? { reason } : {})}
    />
  );
}

/* ------------------------------------------------------------------------------------------------
 * The lists
 * --------------------------------------------------------------------------------------------- */

function AppListCard({
  action,
  result,
  state,
  reason,
}: {
  action: string;
  result: AppForOrgResult | undefined;
  state: SettingsToolCardProps["state"];
  reason?: string;
}) {
  const screen = result?.screens[0];
  const link = screen
    ? { to: screen.path, label: openScreen(screen.label) }
    : undefined;
  if (action === "components") {
    const components = result?.components ?? [];
    const published = components.filter((one) => one.published).length;
    return (
      <SettingsReadCard
        caption={
          components.length === 0
            ? "No components yet."
            : `${components.length} ${components.length === 1 ? "component" : "components"}, ${published} published`
        }
        icon={IconLayoutGrid}
        state={state}
        title="UI components"
        {...(link ? { link } : {})}
        {...(reason ? { reason } : {})}
      >
        {components.length > 0 ? (
          <ListRows
            keyOf={(one) => one.name}
            label="UI components"
            rows={components}
          >
            {(one) => <ComponentRow component={one} />}
          </ListRows>
        ) : (
          <NothingListed>
            Components your Bots can use will show here.
          </NothingListed>
        )}
      </SettingsReadCard>
    );
  }
  const requests = result?.requests ?? [];
  const yours = requests.length > 0 && requests.every((one) => one.mine);
  const title = yours
    ? "Your requests"
    : result?.app
      ? `Requests for ${result.app.title}`
      : "Requests";
  return (
    <SettingsReadCard
      caption={
        requests.length === 0
          ? "Nothing is waiting."
          : `${requests.length} waiting`
      }
      icon={IconInbox}
      state={state}
      title={title}
      {...(link ? { link } : {})}
      {...(reason ? { reason } : {})}
    >
      {requests.length > 0 ? (
        <ListRows keyOf={(one) => one.id} label={title} rows={requests}>
          {(one) => <RequestRow request={one} />}
        </ListRows>
      ) : (
        <NothingListed>
          No connector requests are waiting for an admin.
        </NothingListed>
      )}
    </SettingsReadCard>
  );
}

/**
 * One request, as Apps' Requests rows draw it: what it asks for, then Urgent where they said so,
 * who asked, and their note in their own words.
 */
function RequestRow({ request }: { request: AppRequest }) {
  return (
    <Item data-request={request.id} size="sm">
      <ItemContent className="min-w-0">
        <ItemTitle className="line-clamp-none w-auto break-words">
          {request.asked}
        </ItemTitle>
        <ItemDescription className="line-clamp-none break-words">
          {request.urgent ? "Urgent. " : null}
          {request.requestedBy} asked
          {request.createdAt ? ` ${relativeTime(request.createdAt)}` : ""}
          {request.note ? <>: “{request.note}”</> : "."}
        </ItemDescription>
      </ItemContent>
    </Item>
  );
}

/** A component's state, as the gallery and Playground say it. */
function componentState(component: OrgComponent): string {
  const parts = [component.published ? "Published" : "Draft only"];
  if (component.published && component.hasUnpublishedChanges)
    parts.push("Edited since publishing");
  if (component.withheldFrom > 0)
    parts.push(
      `${component.withheldFrom} ${component.withheldFrom === 1 ? "Bot" : "Bots"} held back`,
    );
  return parts.join(" · ");
}

/** One component, as the gallery's tile heads it: a dot for published, its title, its state. */
function ComponentRow({ component }: { component: OrgComponent }) {
  return (
    <Item
      data-component={component.name}
      render={
        <Link params={{ name: component.name }} to="/admin/components/$name" />
      }
      size="sm"
    >
      <ItemContent className="min-w-0">
        <ItemTitle className="w-auto min-w-0">
          <span
            aria-hidden
            className={cn(
              "inline-block size-1.5 shrink-0 rounded-full",
              component.published ? "bg-success" : "bg-muted-foreground",
            )}
          />
          <span className="truncate">{component.title}</span>
        </ItemTitle>
        <ItemDescription className="line-clamp-none">
          {componentState(component)}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <IconChevronRight className="size-4 text-muted-foreground" />
      </ItemActions>
    </Item>
  );
}

/* ------------------------------------------------------------------------------------------------
 * The changes
 * --------------------------------------------------------------------------------------------- */

function AppChangeCard({
  action,
  args,
  result,
  state,
  reason,
}: {
  action: string;
  args: Record<string, unknown>;
  result: AppForOrgResult | undefined;
  state: SettingsToolCardProps["state"];
  reason?: string;
}) {
  const app = result?.app;
  const header = useMemo(() => appMark(app, cardIconOf(action)), [app, action]);
  const where = COMPONENT_ACTIONS.has(action) ? "UI components" : "Connectors";
  const subject = result?.component?.title ?? app?.title ?? where;
  const change = result?.change;
  return (
    <AdminChangeCard
      caption={result ? `${result.organization} · ${subject}` : where}
      footer={
        change && state === "done" && result ? (
          <AppChangeBody action={action} change={change} made result={result} />
        ) : null
      }
      icon={header}
      message={reason}
      state={state}
      title={change?.summary ?? askedTitle(args)}
    />
  );
}

/** A change's body: the shared one, with what this tool adds to it for the action. */
function AppChangeBody({
  action,
  change,
  made,
  result,
  headline = false,
  bots,
  code,
}: {
  action: string;
  change: ChangeView;
  made: boolean;
  result?: AppForOrgResult;
  headline?: boolean;
  bots?: AppForOrgResult["bots"];
  code?: AppForOrgResult["code"];
}) {
  const request = result?.requests[0];
  const losing = bots ?? result?.bots;
  const shown = code ?? result?.code;
  return (
    <OrgChangeBody
      between={
        <>
          {request &&
          (action === "approve_request" ||
            action === "dismiss_request" ||
            action === "withdraw_request") ? (
            <div>
              <CardLabel>The request</CardLabel>
              <CardRows>
                <RequestRow request={request} />
              </CardRows>
            </div>
          ) : null}
          {action === "turn_off" && losing ? (
            <BotRows
              bots={losing}
              label={
                made
                  ? "Bots that lose its tools"
                  : "Bots that would lose its tools"
              }
            />
          ) : null}
        </>
      }
      change={change}
      codeLabel={codeLabelOf(action)}
      headline={headline}
      icon={rowIconOf(action)}
      made={made}
      {...(showsCode(action) && shown ? { code: shown } : {})}
      {...(made && result ? { screens: result.screens } : {})}
    />
  );
}

/** What the approval card shows while it waits: the same body, before anything is changed. */
export function ManageAppForOrgApproval({
  change,
  asked,
}: {
  change: unknown;
  asked: Record<string, unknown>;
}) {
  const view = changeViewOf(change);
  if (!view) return null;
  const preview = change as { before?: unknown; after?: unknown };
  const action = asText(asked.action);
  const bots = previewBotsOf(preview);
  const code = showsCode(action)
    ? previewCodeOf({ after: preview.after, changes: view.changes })
    : undefined;
  return (
    <AppChangeBody
      action={action}
      change={view}
      headline
      made={false}
      {...(bots ? { bots } : {})}
      {...(code ? { code } : {})}
    />
  );
}
