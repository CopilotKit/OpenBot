/**
 * Notifications in the new design, for the development gallery: the screen's rows as the design draws them
 * (notifications-phone), a kind's page of switches, and the same page where nothing can carry it.
 */
import { useState } from "react";
import { View } from "react-native";
import type { NotificationTransport } from "./api/generated/model";
import { Text } from "./components";
import {
  KindChannels,
  NotificationsFirstRows,
  WhereUpdatesGo,
} from "./notification-rows";
import { briefSummary } from "./proactivity";
import { REDESIGN_OFF } from "./redesign";
import {
  CONNECTOR_REQUESTS_ROW,
  kindNamed,
  routeSummary,
} from "./update-routes";
import { RedesignPreview } from "./use-redesign";

const OFFERED = [
  { id: "push", title: "Push" },
  { id: "slack", title: "Slack" },
  { id: "teams", title: "Microsoft Teams" },
  { id: "sms", title: "SMS" },
] as const;

export function NotificationsGallery() {
  const [proactive, setProactive] = useState(true);
  const [decisions, setDecisions] = useState<string[]>(["push"]);
  const nothing = () => {};
  return (
    <RedesignPreview offer={{ ...REDESIGN_OFF, on: true }}>
      <View className="gap-6">
        <NotificationsFirstRows
          proactivity={{
            on: proactive,
            allowed: true,
            disabled: false,
            onChange: setProactive,
          }}
          brief={{
            summary: briefSummary({
              enabled: true,
              time: "08:00",
              weekdays: [1, 2, 3, 4, 5],
            }),
            onPress: nothing,
          }}
          checks={{ onPress: nothing }}
        />
        <WhereUpdatesGo
          kinds={[
            {
              key: "progress",
              title: "Progress",
              summary: routeSummary([], OFFERED),
            },
            {
              key: "decision",
              title: "Decisions",
              summary: routeSummary(
                decisions as NotificationTransport[],
                OFFERED,
              ),
            },
            {
              key: "question",
              title: "Questions",
              summary: routeSummary(["push"], OFFERED),
            },
            {
              key: "attention",
              title: kindNamed("attention")?.title ?? "",
              summary: routeSummary(["push", "slack"], OFFERED),
            },
            {
              key: "requests",
              title: CONNECTOR_REQUESTS_ROW.title,
              summary: "Push",
            },
          ].map((kind) => ({ ...kind, onPress: nothing }))}
        />
        <Text variant="caption" tone="muted" className="px-1">
          Decisions, its own page
        </Text>
        <KindChannels
          description={kindNamed("decision")?.description ?? ""}
          channels={OFFERED.map((each) => ({
            id: each.id,
            title: each.title,
            on: decisions.includes(each.id),
          }))}
          name={(title) => `Decisions by ${title}`}
          disabled={false}
          onChange={(id, on) =>
            setDecisions((all) =>
              on ? [...all, id] : all.filter((one) => one !== id),
            )
          }
          none=""
          stays="Every update also stays in OpenBot."
        />
        <Text variant="caption" tone="muted" className="px-1">
          Nothing can carry it here
        </Text>
        <KindChannels
          description={kindNamed("progress")?.description ?? ""}
          channels={[]}
          name={(title) => title}
          disabled={false}
          onChange={nothing}
          none="Updates stay in OpenBot. Push, Slack, Microsoft Teams and text messages aren't available on this OpenBot yet."
          stays=""
        />
      </View>
    </RedesignPreview>
  );
}
