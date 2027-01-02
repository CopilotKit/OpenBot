/**
 * The cards a Bot draws in a conversation (its gallery components), drawn by the phone's own renderer
 * for each name. A name this app doesn't know is skipped. ./drawn.ts says which these are and reads
 * them from a message; ../live-run.ts hands over the ones a live run is drawing.
 */
import { memo, useContext } from "react";
import { View } from "react-native";
import type {
  ConversationMessage,
  DrawnComponent,
} from "../api/generated/model";
import { ActivityReportCard } from "./activity";
import {
  ChecklistCard,
  MetricsCard,
  NoticeCard,
  QuoteCard,
  RecordCard,
} from "./cards";
import {
  AreaChartCard,
  BarChartCard,
  LineChartCard,
  PieChartCard,
  ProgressChartCard,
} from "./charts";
import { DrawnContext } from "./context";
import {
  ApprovalCard,
  type Asked,
  ChoiceCard,
  FormCard,
  RunPausedCard,
} from "./decisions";
import { drawable } from "./drawn";
import { useEndedRequest } from "./ended-request";
import { DataTable } from "./table";

export { DrawnContext, type DrawnSetting, type ReportRead } from "./context";
export type { Asked } from "./decisions";
export { type Answer, answersIn, drawable } from "./drawn";
export { readReportAs } from "./read-report";
export { GALLERY_SAMPLES } from "./samples";

/** Where a message's questions stand, from where the message does. */
export function askedIn(message: Pick<ConversationMessage, "status">): Asked {
  if (
    message.status === "queued" ||
    message.status === "running" ||
    message.status === "waiting"
  )
    return "waiting";
  return message.status === "failed" ? "stopped" : "done";
}

/**
 * One component, by its name. Drawn again only when its component, its Bot, where its question stands
 * or the conversation's setting for the cards changes: ./drawn.ts hands out the same component for
 * the same entry, so a card the Bot isn't drawing now stays as it is.
 */
export const DrawnCard = memo(function DrawnCard({
  component,
  botId = null,
  asked = "done",
}: {
  component: DrawnComponent;
  botId?: string | null;
  asked?: Asked;
}) {
  const { arriving: streaming, answers } = useContext(DrawnContext);
  const args = component.arguments ?? {};
  const arriving = streaming.has(component.toolCallId);
  const props = { args, arriving };
  switch (component.name) {
    case "showBarChart":
      return <BarChartCard {...props} />;
    case "showPieChart":
      return <PieChartCard {...props} />;
    case "showLineChart":
      return <LineChartCard {...props} />;
    case "showAreaChart":
      return <AreaChartCard {...props} />;
    case "showProgress":
      return <ProgressChartCard {...props} />;
    case "showRecord":
      return <RecordCard {...props} />;
    case "showMetrics":
      return <MetricsCard {...props} />;
    case "showChecklist":
      return <ChecklistCard {...props} />;
    case "showNotice":
      return <NoticeCard {...props} />;
    case "showQuote":
      return <QuoteCard {...props} />;
    case "showTable":
      return <DataTable {...props} />;
    case "showActivityReport":
      return (
        <ActivityReportCard
          {...props}
          toolCallId={component.toolCallId}
          botId={botId}
        />
      );
    case "askApproval":
    case "askChoice":
    case "askForm":
    case "openbot_run_paused": {
      const Card =
        component.name === "askApproval"
          ? ApprovalCard
          : component.name === "askChoice"
            ? ChoiceCard
            : component.name === "askForm"
              ? FormCard
              : RunPausedCard;
      return (
        <AskedCard
          Card={Card}
          {...props}
          answer={answers.get(component.toolCallId)}
          asked={arriving ? "waiting" : asked}
          toolCallId={component.toolCallId}
        />
      );
    }
    default:
      return null;
  }
});

/**
 * A card that asked the person something, with how the server says its request ended once it has
 * (./ended-request.ts): the one state every app says.
 */
function AskedCard({
  Card,
  toolCallId,
  ...props
}: Parameters<typeof ChoiceCard>[0] & {
  Card: (props: Parameters<typeof ChoiceCard>[0]) => React.ReactElement | null;
  toolCallId: string;
}) {
  const ended = useEndedRequest(toolCallId, props.asked !== "waiting");
  return <Card {...props} ended={ended} />;
}

/**
 * Components in the order the Bot drew them, stacked under what it said: a message's own (DrawnCards), or a shared
 * line's, read back or live (../shared-conversation/line-draws.ts).
 */
export const DrawnList = memo(function DrawnList({
  components,
  botId,
  asked,
}: {
  components: readonly DrawnComponent[];
  botId: string | null;
  asked: Asked;
}) {
  if (components.length === 0) return null;
  return (
    <View className="gap-3 self-stretch">
      {components.map((component) => (
        <DrawnCard
          key={component.toolCallId}
          component={component}
          botId={botId}
          asked={asked}
        />
      ))}
    </View>
  );
});

/** The cards a message holds, in the order the Bot drew them, under what it said. */
export const DrawnCards = memo(function DrawnCards({
  message,
}: {
  message: ConversationMessage;
}) {
  return (
    <DrawnList
      components={drawable(message)}
      botId={message.botId}
      asked={askedIn(message)}
    />
  );
});
