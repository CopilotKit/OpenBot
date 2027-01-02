import { formatDateTime } from "@openbot/shared/time-text";
import { useQuery } from "@tanstack/react-query";
import { IconTerminal2 } from "@/components/icons";
import { PageEmpty, PageRows } from "@/components/layout/page-shell";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { actionRecordsQueryOptions } from "@/lib/enterprise/queries";
import { loadFailure } from "@/lib/load-failure";
import { NotReadYet } from "@/lib/value-unknown";
import { ControlsSection } from "./controls-section";

/** Admin, Audit: Action Recording, its recent commands, and the OpenTelemetry export. */
export function RecordingSection() {
  return (
    <ControlsSection
      description="Set OTEL_EXPORTER_OTLP_ENDPOINT to stream audit events and Bot actions to your OpenTelemetry collector or SIEM. They are tagged openbot.surface."
      title="Recording and export"
    >
      {({ data, setSetting, savingSetting }) => (
        <>
          <PageRows>
            <Item size="sm">
              <ItemContent>
                <ItemTitle>Action Recording</ItemTitle>
                <ItemDescription>
                  {data.settings.actionRecording
                    ? `Shell commands Bots run are recorded with secrets removed, and kept ${data.actionRecordRetentionDays} days.`
                    : "Off. Commands show in Activity only."}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <Switch
                  aria-label="Action Recording"
                  checked={data.settings.actionRecording}
                  disabled={savingSetting("actionRecording")}
                  onCheckedChange={(checked) =>
                    setSetting("actionRecording", checked)
                  }
                />
              </ItemActions>
            </Item>
            <Separator />
            <Item size="sm">
              <ItemContent>
                <ItemTitle>OpenTelemetry export</ItemTitle>
                <ItemDescription>
                  {data.otel.configured
                    ? "Exporting over OTLP/HTTP."
                    : "Not set up. Set OTEL_EXPORTER_OTLP_ENDPOINT on the server."}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <span className="text-muted-foreground text-sm">
                  {data.otel.configured ? "On" : "Off"}
                </span>
              </ItemActions>
            </Item>
          </PageRows>
          {data.settings.actionRecording ? <RecordedActions /> : null}
        </>
      )}
    </ControlsSection>
  );
}

function RecordedActions() {
  const actions = useQuery(actionRecordsQueryOptions());
  if (actions.isPending)
    return (
      <NotReadYet
        className="mt-4"
        loading="Loading recorded actions"
        read={actions}
        rows={3}
        said="Couldn't load recorded actions. Try again in a moment."
      />
    );
  if (actions.error)
    return (
      <p className="mt-4 text-destructive text-sm" role="alert">
        {loadFailure(
          actions.error,
          "Couldn't load recorded actions. Try again in a moment.",
        )}
      </p>
    );
  if (actions.data.length === 0)
    return (
      <PageEmpty icon={IconTerminal2} title="No commands recorded yet">
        They show here once Bots run commands.
      </PageEmpty>
    );
  return (
    <PageRows>
      {actions.data.map((action, index) => (
        <div key={action.id}>
          {index > 0 ? <Separator /> : null}
          <Item size="sm">
            <ItemContent>
              <ItemTitle className="line-clamp-none font-mono text-xs [overflow-wrap:anywhere]">
                {action.command}
              </ItemTitle>
              <ItemDescription>
                {action.surface === "local"
                  ? "Member's machine"
                  : `Bot ${action.botId ?? "?"}`}{" "}
                · {action.outcome} · {formatDateTime(action.createdAt)}
              </ItemDescription>
            </ItemContent>
          </Item>
        </div>
      ))}
    </PageRows>
  );
}
