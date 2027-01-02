import type { ReactNode } from "react";
import { OpenBotLogo } from "@/components/edition/openbot-logo";
import { type Icon, IconApps, IconBrain } from "@/components/icons";
import { PersonAvatar } from "@/components/organizations/person-avatar";
import { PluginLogo } from "@/components/plugins/plugin-logo";
import { ProviderTile } from "@/components/settings/ai-connection-chooser";
import { Card } from "@/components/ui/card";
import { providerById } from "@/lib/ai-connection/providers";
import { appConfig } from "@/lib/generated/application-config";
import type { ActivityRow } from "@/lib/onboarding/activity";
import { cn } from "@/lib/utils";
import { ActivityRows } from "./activity-rows";
import { BRAND_MARK } from "./brand-marks";
import type { SetupIdentity } from "./setup-context";

const product = appConfig.brand.productName;

const examples: ActivityRow[] = [
  {
    id: "inbox",
    label: "Sorted your inbox",
    detail: "3 replies drafted",
    logo: BRAND_MARK.gmail,
  },
  {
    id: "meeting",
    label: "Prepared for your next call",
    detail: "Brief ready",
    logo: BRAND_MARK.googlecalendar,
  },
  {
    id: "slack",
    label: "Caught you up on Slack",
    detail: "2 threads",
    logo: BRAND_MARK.slack,
  },
  {
    id: "report",
    label: "Scheduled a weekly report",
    detail: "Every Friday",
    logo: BRAND_MARK.notion,
  },
];

const exampleApps = [
  { id: "gmail", sidebarName: "Gmail", logo: BRAND_MARK.gmail },
  {
    id: "calendar",
    sidebarName: "Google Calendar",
    logo: BRAND_MARK.googlecalendar,
  },
  { id: "slack", sidebarName: "Slack", logo: BRAND_MARK.slack },
  { id: "notion", sidebarName: "Notion", logo: BRAND_MARK.notion },
];

export function WorkspacePreview({
  example = false,
  identity,
  rows = [],
  backdrop,
  covered = false,
}: {
  example?: boolean;
  identity?: SetupIdentity;
  rows?: readonly ActivityRow[];
  backdrop?: ReactNode;
  covered?: boolean;
}) {
  const ai = example
    ? [
        {
          id: "chatgpt",
          sidebarName: "ChatGPT",
          provider: "openai",
        } satisfies Pick<ActivityRow, "id" | "sidebarName" | "provider">,
      ]
    : rows.filter((row) => row.id.startsWith("ai:") && row.sidebarName);
  const apps = example
    ? exampleApps
    : rows.filter((row) => row.id.startsWith("app:") && row.sidebarName);
  const name = identity?.name?.trim();
  return (
    <div
      className={cn(
        "absolute inset-0 flex flex-col gap-4 overflow-hidden",
        backdrop
          ? "pt-20 pl-12 xl:pt-24 xl:pl-16"
          : "onboarding-preview-backdrop pt-6 pl-8 xl:pl-10",
      )}
      data-workspace-preview=""
    >
      {backdrop}
      {!backdrop && (
        <p className="pr-24 text-sm text-muted-foreground">
          {example
            ? `What your ${product} does (an example)`
            : `Your ${product}, so far`}
        </p>
      )}
      {/* Maintain the cropped app window on the desktop half, even as the parent gets narrower. */}
      <Card
        aria-hidden={covered || undefined}
        className={cn(
          "relative flex w-[108%] min-w-lg flex-1 flex-col overflow-hidden rounded-none rounded-tl-lg border-r-0 border-b-0",
          backdrop &&
            "transition-opacity duration-200 motion-reduce:transition-none",
          covered && "pointer-events-none opacity-0",
        )}
        inert={covered}
      >
        <div className="flex h-9 shrink-0 items-center gap-1.5 border-b px-3">
          <span className="size-2 rounded-full bg-muted" />
          <span className="size-2 rounded-full bg-muted" />
          <span className="size-2 rounded-full bg-muted" />
          <span className="mx-auto rounded-md bg-secondary px-3 py-0.5 text-xs text-muted-foreground">
            {product}
          </span>
        </div>
        <div className="flex min-h-0 flex-1">
          <div className="flex w-44 shrink-0 flex-col gap-5 border-r bg-background p-4 text-foreground">
            <span className="flex items-center gap-2 text-sm font-semibold">
              <OpenBotLogo aria-hidden className="size-4 shrink-0" />
              <span className="truncate">
                {identity?.organization || product}
              </span>
            </span>
            <div className="space-y-2">
              <p className="text-xs text-muted-foreground">AI</p>
              {ai.length ? (
                <ul className="space-y-1.5 text-sm">
                  {ai.map((entry) => (
                    <li className="flex items-center gap-2" key={entry.id}>
                      {entry.provider && (
                        <ProviderTile
                          plain
                          provider={providerById(entry.provider)}
                        />
                      )}
                      <span className="truncate">{entry.sidebarName}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <EmptyConnection icon={IconBrain}>Your AI</EmptyConnection>
              )}
            </div>
            <div className="space-y-2">
              <p className="text-xs text-muted-foreground">Connectors</p>
              {apps.length ? (
                <ul className="space-y-2 text-sm">
                  {apps.map((entry) => (
                    <li className="flex items-center gap-2" key={entry.id}>
                      <span className="grid size-5 shrink-0 place-items-center [&_img]:size-4">
                        <PluginLogo
                          appId={entry.id.replace(/^app:/, "")}
                          logo={entry.logo}
                          name={entry.sidebarName ?? ""}
                        />
                      </span>
                      <span className="truncate">{entry.sidebarName}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <EmptyConnection icon={IconApps}>
                  First connector
                </EmptyConnection>
              )}
            </div>
            {name && (
              <div className="mt-auto flex items-center gap-2 text-sm">
                <PersonAvatar
                  className="size-7"
                  person={{
                    name,
                    email: "",
                    image: identity?.avatarUrl ?? null,
                  }}
                />
                <span className="truncate">{name}</span>
              </div>
            )}
          </div>
          <div className="flex min-w-0 flex-col gap-4 p-5">
            <span className="text-sm font-semibold">Activity</span>
            <ActivityRows revealEntries rows={example ? examples : rows} />
          </div>
        </div>
      </Card>
    </div>
  );
}

function EmptyConnection({
  children,
  icon: Icon,
}: {
  children: string;
  icon: Icon;
}) {
  return (
    <p className="flex items-center gap-2 text-sm text-muted-foreground">
      <Icon aria-hidden className="size-4 shrink-0" />
      {children}
    </p>
  );
}
