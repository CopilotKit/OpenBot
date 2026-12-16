import { IconHome, IconMessage, IconPlug } from "@/components/icons";
import { appConfig } from "@/lib/generated/application-config";
import type { ActivityRow } from "@/lib/onboarding/activity";
import { ActivityRows } from "./activity-rows";
import { BRAND_MARK } from "./brand-marks";
import type { SetupIdentity } from "./setup-context";

const product = appConfig.brand.productName;

const examples: ActivityRow[] = [
  { id: "inbox", label: "Drafted 3 replies", logo: BRAND_MARK.gmail },
  {
    id: "meeting",
    label: "Prepared your meeting brief",
    logo: BRAND_MARK.googlecalendar,
  },
  { id: "report", label: "Scheduled a weekly update", logo: BRAND_MARK.slack },
];

export function WorkspacePreview({
  example = false,
  identity,
  rows = [],
}: {
  example?: boolean;
  identity?: SetupIdentity;
  rows?: readonly ActivityRow[];
}) {
  const ai = example
    ? [{ id: "chatgpt", sidebarName: "ChatGPT" }]
    : rows.filter((row) => row.id.startsWith("ai:") && row.sidebarName);
  const apps = example
    ? [
        { id: "gmail", sidebarName: "Gmail" },
        { id: "calendar", sidebarName: "Google Calendar" },
        { id: "slack", sidebarName: "Slack" },
      ]
    : rows.filter((row) => row.id.startsWith("app:") && row.sidebarName);
  return (
    <div
      data-workspace-preview=""
      className="absolute inset-0 flex flex-col gap-4 overflow-hidden bg-muted pt-16 pl-10"
    >
      <p className="text-sm text-muted-foreground">
        {example ? "Example workspace" : `Your ${product}`}
      </p>
      {/* A cropped illustration of the app frame. Its minimum width keeps the sidebar readable. */}
      <div className="flex w-[115%] min-w-lg flex-1 overflow-hidden rounded-tl-lg border-t border-l bg-background">
        <div className="flex w-40 shrink-0 flex-col gap-5 border-r bg-sidebar p-4 text-sidebar-foreground">
          <span className="truncate text-sm font-semibold">
            {identity?.organization || product}
          </span>
          <div className="flex flex-col gap-3 text-sm text-muted-foreground">
            <span className="flex items-center gap-2">
              <IconHome className="size-4" /> Home
            </span>
            <span className="flex items-center gap-2">
              <IconMessage className="size-4" /> Conversations
            </span>
            <span className="flex items-center gap-2">
              <IconPlug className="size-4" /> Connections
            </span>
          </div>
          {[
            { label: "Your AI", entries: ai },
            { label: "Apps", entries: apps },
          ].map(({ label, entries }) =>
            entries.length ? (
              <div className="space-y-2" key={label}>
                <p className="text-xs text-muted-foreground">{label}</p>
                <ul className="space-y-2 text-sm">
                  {entries.map((entry) => (
                    <li className="truncate" key={entry.id}>
                      {entry.sidebarName}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null,
          )}
          {identity?.name && (
            <span className="mt-auto truncate text-sm">{identity.name}</span>
          )}
        </div>
        <div className="flex min-w-0 flex-col gap-5 p-6">
          <span className="text-sm font-semibold">Activity</span>
          <ActivityRows rows={example ? examples : rows} />
        </div>
      </div>
    </div>
  );
}
