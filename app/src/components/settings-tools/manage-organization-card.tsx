import { Link } from "@tanstack/react-router";
import { type ComponentType, lazy, Suspense } from "react";
import {
  type Icon,
  IconBrain,
  IconBuilding,
  IconCreditCard,
  IconDeviceDesktop,
  IconKey,
  IconListCheck,
  IconLogout,
  IconPlayerStop,
  IconReceipt,
} from "@/components/icons";
import { summaryOf } from "@/components/setup/setup-checklist";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { statusInk } from "@/components/ui/status-tint";
import { AI_PROVIDERS, providerById } from "@/lib/ai-connection/providers";
import { invoiceStatus, onDate } from "@/lib/plan/words";
import { VAULT } from "@/lib/primitives";
import type { SetupRow, SetupRowId } from "@/lib/setup/queries";
import { cn } from "@/lib/utils";
import { AdminChangeCard } from "./admin-card-parts";
import { type ChangeView, changeViewOf } from "./admin-tool-results";
import {
  ListRows,
  NoteLine,
  NothingListed,
  OrgChangeBody,
} from "./organization-card-parts";
import {
  type AiConnectionRow,
  type ComputerRow,
  type InvoiceRow,
  type KeyRow,
  ORGANIZATION_READS,
  type OrganizationResult,
  organizationResultOf,
  type SetupCheckRow,
} from "./organization-tool-results";
import { type SettingsToolCardProps, spokenName } from "./registry";
import { openScreen } from "./screen-link";
import { SettingsReadCard } from "./settings-read-card";

/*
 * A provider's mark, as AI providers draws it, loaded when a connection list is drawn. The marks
 * are SVGs Vite gathers by glob (`@/lib/marks`); every transcript draws the settings cards'
 * registry, and a static import put that glob in every page that can show any settings card (as the
 * model card's note says). Found in CI: every approval card stopped drawing outside Vite.
 */
const LazyProviderTile = lazy(() =>
  import("@/components/settings/ai-connection-chooser").then((chooser) => ({
    default: chooser.ProviderTile,
  })),
);

function ProviderTile(props: {
  provider: Parameters<typeof LazyProviderTile>[0]["provider"];
}) {
  return (
    <Suspense
      fallback={<ItemMedia aria-hidden className="size-8" variant="icon" />}
    >
      <LazyProviderTile {...props} />
    </Suspense>
  );
}

/**
 * `manage_organization`: what an admin changes about the organization itself, drawn as the screens
 * it changes draw it. The AI connections as Admin's AI providers lists them (the provider's mark, the
 * default, whether it can answer), the keys as Vault lists them (by label, never a secret), the
 * computers as Computers does (whose, running, an update waiting), and the setup check as Settings'
 * Setup does (a pill for each row, and the screen that fixes it).
 *
 * Each change is a before and after with who it reaches. A revoked key and a reset computer say
 * they can't be undone, once, in who it reaches, and a rename says what the server notes about it.
 */

type IconLike = ComponentType<{ className?: string }>;

const asText = (value: unknown): string =>
  typeof value === "string" ? value.trim() : "";

/** Each read's title and mark: the screen it reads, as its sidebar names it. */
const READS: Record<string, { title: string; icon: Icon }> = {
  ai_connections: { title: "AI providers", icon: IconBrain },
  // Admin's page for the organization's keys is Vault (the copy skill's glossary).
  keys: { title: VAULT.label, icon: VAULT.icon },
  computers: { title: "Computers", icon: IconDeviceDesktop },
  setup_check: { title: "Setup", icon: IconListCheck },
  invoices: { title: "Invoices", icon: IconReceipt },
};

/** Each change's mark and the screen it is made on, before the server names it. */
const CHANGES: Record<
  string,
  { icon: IconLike; rowIcon?: IconLike; where: string }
> = {
  rename: { icon: IconBuilding, where: "Organization settings" },
  default_ai: { icon: IconBrain, where: "AI providers" },
  revoke_key: { icon: IconKey, where: VAULT.label },
  reset_computer: { icon: IconDeviceDesktop, where: "Computers" },
  update_computer: { icon: IconDeviceDesktop, where: "Computers" },
  clear_browser: {
    icon: IconDeviceDesktop,
    rowIcon: IconLogout,
    where: "Computers",
  },
  stop_person_computers: {
    icon: IconDeviceDesktop,
    rowIcon: IconPlayerStop,
    where: "People",
  },
  cancel_plan: { icon: IconCreditCard, where: "Organization settings" },
  keep_plan: { icon: IconCreditCard, where: "Organization settings" },
};

/** What a call asks for, before it has an answer. */
function askedTitle(args: Record<string, unknown>): string {
  switch (args.action) {
    case "rename":
      return asText(args.name)
        ? `Rename the organization to ${asText(args.name)}`
        : "Rename the organization";
    case "default_ai":
      return "Change the default AI";
    case "revoke_key":
      return asText(args.key)
        ? `Revoke the key ${asText(args.key)}`
        : "Revoke a key";
    case "reset_computer":
      return "Reset a computer";
    case "update_computer":
      return "Update a computer";
    case "clear_browser":
      return "Clear a Bot's browser";
    case "stop_person_computers":
      return spokenName(asText(args.person))
        ? `Stop ${spokenName(asText(args.person))}'s computers`
        : "Stop someone's computers";
    case "cancel_plan":
      return "Cancel the plan";
    case "keep_plan":
      return "Keep the plan";
    default:
      return "Change the organization";
  }
}

/**
 * What a change takes that can't be given back, said on the card beyond the server's words. That it
 * can't be undone is the server's "who it reaches" sentence, which Slack and the phone show too, so
 * the card never says it again (said twice before the end-to-end check, 7 Dec 2026).
 */
function cantUndoOf(action: string): string | undefined {
  if (action === "reset_computer")
    return "Every Bot on it is signed out of everything.";
  if (action === "clear_browser")
    return "Signs this Bot out of every site in its browser. Files, saved logins and conversations stay.";
  return undefined;
}

export function ManageOrganizationCard({
  args,
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const result = organizationResultOf(output);
  const action = result?.action || asText(args.action);
  if (ORGANIZATION_READS.has(action))
    return (
      <OrganizationListCard
        action={action}
        result={result}
        state={state}
        {...(reason ? { reason } : {})}
      />
    );
  const shape = CHANGES[action] ?? { icon: IconBuilding, where: "Admin" };
  const change = result?.change;
  return (
    <AdminChangeCard
      caption={
        result?.organization
          ? `${result.organization} · ${result.screens[0]?.label ?? shape.where}`
          : shape.where
      }
      footer={
        change && state === "done" && result ? (
          <OrganizationChangeBody
            action={action}
            change={change}
            made
            result={result}
          />
        ) : null
      }
      icon={shape.icon}
      message={reason}
      state={state}
      title={change?.summary ?? askedTitle(args)}
    />
  );
}

function OrganizationChangeBody({
  action,
  change,
  made,
  result,
  headline = false,
}: {
  action: string;
  change: ChangeView;
  made: boolean;
  result?: OrganizationResult;
  headline?: boolean;
}) {
  const shape = CHANGES[action];
  const cantUndo = cantUndoOf(action);
  return (
    <OrgChangeBody
      after={result?.note ? <NoteLine>{result.note}</NoteLine> : null}
      change={change}
      headline={headline}
      icon={shape?.rowIcon ?? shape?.icon ?? IconBuilding}
      made={made}
      {...(cantUndo ? { cantUndo } : {})}
      {...(made && result ? { screens: result.screens } : {})}
    />
  );
}

/** What the approval card shows while it waits: the same body, before anything is changed. */
export function ManageOrganizationApproval({
  change,
  asked,
}: {
  change: unknown;
  asked: Record<string, unknown>;
}) {
  const view = changeViewOf(change);
  if (!view) return null;
  return (
    <OrganizationChangeBody
      action={asText(asked.action)}
      change={view}
      headline
      made={false}
    />
  );
}

/* ------------------------------------------------------------------------------------------------
 * The lists
 * --------------------------------------------------------------------------------------------- */

function OrganizationListCard({
  action,
  result,
  state,
  reason,
}: {
  action: string;
  result: OrganizationResult | undefined;
  state: SettingsToolCardProps["state"];
  reason?: string;
}) {
  const read = READS[action] ?? { title: "Admin", icon: IconBuilding };
  const screen = result?.screens[0];
  const shared = {
    icon: read.icon,
    state,
    title: read.title,
    ...(screen
      ? { link: { to: screen.path, label: openScreen(screen.label) } }
      : {}),
    ...(reason ? { reason } : {}),
  };
  if (action === "ai_connections") {
    const rows = result?.connections ?? [];
    const noDefault = rows.length > 0 && !rows.some((one) => one.isDefault);
    return (
      <SettingsReadCard
        {...shared}
        caption={
          rows.length === 0 ? "No AI is connected." : `${rows.length} connected`
        }
      >
        {noDefault ? (
          <p className="text-destructive text-sm" role="status">
            No default AI. Choose one so Bots can start work.
          </p>
        ) : null}
        {rows.length > 0 ? (
          <ListRows keyOf={(one) => one.id} label="AI providers" rows={rows}>
            {(one) => <ConnectionRow connection={one} />}
          </ListRows>
        ) : (
          <NothingListed>Connect an AI in AI providers.</NothingListed>
        )}
      </SettingsReadCard>
    );
  }
  if (action === "keys") {
    const rows = result?.keys ?? [];
    const live = rows.filter((one) => !one.revoked).length;
    return (
      <SettingsReadCard
        {...shared}
        caption={rows.length === 0 ? "No keys yet." : `${live} in use`}
      >
        {rows.length > 0 ? (
          <ListRows keyOf={(one) => one.id} label="Keys" rows={rows}>
            {(one) => <KeyRowItem keyRow={one} />}
          </ListRows>
        ) : (
          <NothingListed>
            Keys and tokens for models and connectors are kept here.
          </NothingListed>
        )}
      </SettingsReadCard>
    );
  }
  if (action === "computers") {
    const rows = result?.computers ?? [];
    const running = rows.filter((one) => one.running).length;
    return (
      <SettingsReadCard
        {...shared}
        caption={
          rows.length === 0
            ? "No computers yet."
            : `${rows.length} ${rows.length === 1 ? "computer" : "computers"}, ${running} running`
        }
      >
        {rows.length > 0 ? (
          <ListRows keyOf={(one) => one.id} label="Computers" rows={rows}>
            {(one) => <ComputerRowItem computer={one} />}
          </ListRows>
        ) : (
          <NothingListed>
            One shows up the first time a Bot opens a page.
          </NothingListed>
        )}
      </SettingsReadCard>
    );
  }
  if (action === "invoices") {
    const rows = result?.invoices ?? [];
    return (
      <SettingsReadCard
        {...shared}
        caption={
          rows.length === 0
            ? "No invoices yet."
            : `${rows.length} ${rows.length === 1 ? "invoice" : "invoices"}`
        }
      >
        {rows.length > 0 ? (
          <ListRows keyOf={(one) => one.id} label="Invoices" rows={rows}>
            {(one) => <InvoiceRowItem invoice={one} />}
          </ListRows>
        ) : (
          <NothingListed>
            The first one shows here when your paid plan starts.
          </NothingListed>
        )}
      </SettingsReadCard>
    );
  }
  const rows = result?.setup ?? [];
  return (
    <SettingsReadCard
      {...shared}
      caption={rows.length === 0 ? "" : summaryOf(rows.map(setupRowOf))}
      wrapTitle
    >
      {rows.length > 0 ? (
        <ListRows keyOf={(one) => one.id} label="Setup" rows={rows}>
          {(one) => <SetupRowItem row={one} />}
        </ListRows>
      ) : (
        <NothingListed>There's nothing to check.</NothingListed>
      )}
    </SettingsReadCard>
  );
}

/** The provider's id from a label the server wrote ("OpenAI · gpt-5"), for a server that sends none. */
const PROVIDER_WORDS: Record<string, string> = {
  OpenAI: "openai",
  Anthropic: "anthropic",
  Google: "google",
  "Google Gemini": "google",
  // A server from before 2026-12-10 says xAI; one since, the row's name, Grok.
  xAI: "xai",
  Grok: "xai",
  Cloudflare: "cloudflare",
  TrustedRouter: "trustedrouter",
  Privatemode: "privatemode",
  "Privatemode AI": "privatemode",
  OpenRouter: "openrouter",
  LiteLLM: "litellm",
  "Amazon Bedrock": "bedrock",
  "Your own server": "openai-compatible",
};

function providerOf(connection: AiConnectionRow) {
  const id =
    connection.provider ??
    PROVIDER_WORDS[connection.label.split(" · ")[0] ?? ""] ??
    null;
  return AI_PROVIDERS.some((one) => one.id === id)
    ? providerById(id as Parameters<typeof providerById>[0])
    : undefined;
}

/** One AI connection, as AI providers lists it: the provider's mark, its name, the default. */
function ConnectionRow({ connection }: { connection: AiConnectionRow }) {
  return (
    <Item data-connection={connection.id} size="sm">
      <ProviderTile provider={providerOf(connection)} />
      <ItemContent className="min-w-0">
        <ItemTitle className="w-auto min-w-0">
          <span className="truncate">{connection.label}</span>
          {/* As AI providers marks it: a muted word beside the name. */}
          {connection.isDefault ? (
            <span className="shrink-0 font-normal text-muted-foreground text-xs">
              Default
            </span>
          ) : null}
        </ItemTitle>
        <ItemDescription>
          {connection.ready ? (
            "Ready"
          ) : (
            <span className="text-destructive">Can't answer now</span>
          )}
        </ItemDescription>
      </ItemContent>
    </Item>
  );
}

/** What kind of key it is, as Keys says it. */
function keyKind(kind: string): string {
  if (kind === "model") return "Model key";
  if (!kind) return "Key";
  return `${kind.charAt(0).toUpperCase()}${kind.slice(1).replace(/_/g, " ")}`;
}

/** One key, by its label alone, as Keys lists it, and whether it's still in use. */
function KeyRowItem({ keyRow }: { keyRow: KeyRow }) {
  return (
    <Item data-key={keyRow.id} size="sm">
      <ItemContent className="min-w-0">
        <ItemTitle className="w-auto min-w-0">
          <span className="truncate">{keyRow.label}</span>
        </ItemTitle>
        {/* As Keys says it: its kind, then whether it's still in use. */}
        <ItemDescription>
          {keyKind(keyRow.kind)} · {keyRow.revoked ? "Revoked" : "In use"}
        </ItemDescription>
      </ItemContent>
    </Item>
  );
}

/** One computer, as Computers lists it: whose it is, whether its browser runs, an update waiting. */
function ComputerRowItem({ computer }: { computer: ComputerRow }) {
  return (
    <Item data-computer={computer.id} size="sm">
      <ItemContent className="min-w-0">
        <ItemTitle className="w-auto min-w-0">
          <span className="truncate">{computer.label}</span>
        </ItemTitle>
        {/* As Computers says it: in use, else whether its browser runs, then an update waiting. */}
        <ItemDescription>
          {computer.inUse
            ? "In use"
            : computer.running
              ? "Browser running"
              : "No browser running"}
          {computer.updateAvailable ? " · Update available" : ""}
        </ItemDescription>
      </ItemContent>
    </Item>
  );
}

/** One invoice, as Invoices lists it: its day, whether it's paid, and its total. */
function InvoiceRowItem({ invoice }: { invoice: InvoiceRow }) {
  return (
    <Item data-invoice={invoice.id} size="sm">
      <ItemContent className="min-w-0">
        <ItemTitle>{onDate(invoice.issuedAt)}</ItemTitle>
        <ItemDescription>
          {invoiceStatus(invoice.status, invoice.refunded)}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <span className="text-sm tabular-nums">{invoice.total}</span>
      </ItemActions>
    </Item>
  );
}

/** A row of the check as Setup's own summary reads it. */
function setupRowOf(row: SetupCheckRow): SetupRow {
  return {
    id: row.id as SetupRowId,
    scope: "deployment",
    title: row.title,
    required: row.required,
    status: row.status,
    ready: row.status === "ready",
    detail: row.detail,
    fix: row.fix ? { kind: "page", ...row.fix } : null,
  };
}

/** Setup's pill: done in success, a gap that blocks in destructive, everything else in warning. */
function pillOf(row: SetupCheckRow) {
  if (row.status === "ready")
    return { label: "Ready", tone: "bg-success/10 text-success" };
  if (row.status === "not_checked")
    return { label: "Not checked", tone: statusInk.warning };
  return {
    label: "Needs setup",
    tone: row.required ? statusInk.destructive : statusInk.warning,
  };
}

/** One row of the check, as Setup draws it: its pill, what it gives, and the screen that fixes it. */
function SetupRowItem({ row }: { row: SetupCheckRow }) {
  const pill = pillOf(row);
  return (
    <Item data-setup-row={row.id} data-status={row.status} size="sm">
      <ItemContent className="min-w-0">
        <ItemTitle className="line-clamp-none w-auto [overflow-wrap:anywhere]">
          {row.title}
          {row.required ? (
            <span className="ms-2 whitespace-nowrap font-normal text-muted-foreground text-xs">
              Required
            </span>
          ) : null}
        </ItemTitle>
        {row.detail ? (
          <ItemDescription className="line-clamp-none [overflow-wrap:anywhere]">
            {row.detail}
          </ItemDescription>
        ) : null}
      </ItemContent>
      <ItemActions className="shrink-0 self-start">
        <span
          className={cn(
            "rounded-full px-2 py-0.5 font-medium text-xs",
            pill.tone,
          )}
        >
          {pill.label}
        </span>
      </ItemActions>
      {row.status !== "ready" && row.fix ? (
        <ItemFooter>
          <p className="text-muted-foreground text-sm">
            Open{" "}
            <Link
              className="rounded-md font-medium text-primary underline-offset-2 outline-none hover:underline focus-visible:underline focus-visible:ring-3 focus-visible:ring-ring"
              to={row.fix.path as never}
            >
              {row.fix.path === "/admin/plugins"
                ? "Admin → Connectors"
                : row.fix.label}
            </Link>
            .
          </p>
        </ItemFooter>
      ) : null}
    </Item>
  );
}
