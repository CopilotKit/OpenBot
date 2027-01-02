import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import type {
  ChiefOfStaff,
  ChiefOfStaffApp,
  ChiefOfStaffClosedItem,
  ChiefOfStaffCoveredBot,
  ChiefOfStaffInstructions,
  MorningBriefSettings,
} from "./api/generated/model";
import { queries } from "./queries";
import { REDESIGN_OFF, type RedesignOffer } from "./redesign";
import { CHECKS_FROM } from "./shared-copy/coordinator";
import { deviceTimeZone } from "./shared-copy/tool-name";
import { RedesignPreview } from "./use-redesign";

/**
 * Checks across Bots in the development gallery: the screen's own page, drawn in the new design from a sample of what
 * the server answers (a person with the checks set up, four Bots, two connections, one check raised and two held
 * back), held in a copy of the phone's store that never reads the server. Nobody signs in for it.
 */
const NOW = Date.parse("2026-12-31T10:00:00Z");
const at = (hours: number) => new Date(NOW + hours * 3_600_000).toISOString();

export const SAMPLE_CHIEF: ChiefOfStaff = {
  botId: "chief-of-staff",
  // The name the new design gives what it finds; no screen in it names the Bot behind the checks.
  name: CHECKS_FROM,
  conversationId: "conv_chief",
  checkInId: "chk_chief",
  createdAt: at(-24 * 30),
  lastRun: {
    outcome: "raised",
    trigger: "schedule",
    skipReason: null,
    why: null,
    itemsRaised: 1,
    startedAt: at(0),
    finishedAt: at(0.05),
  },
  nextSweepAt: at(4),
  intervalMinutes: 240,
  covered: 4,
  apps: 2,
  paused: false,
  hasLooked: true,
  builtIn: true,
  builtInBotId: "chief-of-staff",
};

const COVERED: ChiefOfStaffCoveredBot[] = [
  ["growth", "Growth Analyst", true],
  ["sales", "Sales", true],
  ["engineering", "Engineering", true],
  ["campaigns", "Campaign Manager", false],
].map(([botId, name, enabled]) => ({
  botId: String(botId),
  name: String(name),
  owned: true,
  lastUsedAt: at(-3),
  enabled: Boolean(enabled),
  route: "reports",
  proactive: true,
}));

const APPS: ChiefOfStaffApp[] = [
  { appId: "gmail", name: "Gmail", enabled: true, needsReconnect: false },
  {
    appId: "calendar",
    name: "Google Calendar",
    enabled: true,
    needsReconnect: false,
  },
];

const BRIEF: MorningBriefSettings = {
  enabled: true,
  time: "08:00",
  // The phone's own zone, so the sample doesn't ask to move it.
  timeZone: deviceTimeZone() ?? "America/New_York",
  weekdays: [1, 2, 3, 4, 5],
  nextAt: at(22),
  lastAt: at(-2),
  lastBriefId: null,
};

const INSTRUCTIONS: ChiefOfStaffInstructions = {
  text: "Raise anything from a customer that waits on me. Hold back newsletters and automated alerts.",
  version: 3,
  source: "edited",
  isDefault: false,
  createdAt: at(-24 * 4),
};

function closed(
  id: string,
  botId: string,
  title: string,
  outcome: "raised" | "held",
  hours: number,
): ChiefOfStaffClosedItem {
  return {
    item: {
      id,
      botId,
      checkInId: "chk_chief",
      title,
      detail: "",
      sourceApp: null,
      sourceRef: null,
      sourceLink: null,
      status: "resolved",
      pingId: null,
      deliveredAt: at(hours),
      resolvedAt: at(hours),
      createdAt: at(hours),
    },
    outcome,
    raisedAsItemId: outcome === "raised" ? `${id}_raised` : null,
    closedAt: at(hours),
  };
}

const CLOSED: ChiefOfStaffClosedItem[] = [
  closed(
    "it_1",
    "sales",
    "Acme asked about the renewal discount",
    "raised",
    -1,
  ),
  closed("it_2", "growth", "Weekly traffic report is ready", "held", -5),
  closed("it_3", "engineering", "A build finished on main", "held", -8),
];

/** The page's parts, as the screen hands them to its page. */
export type ChecksSampleProps = {
  chiefOfStaff: ChiefOfStaff;
  off: string | null;
  coverage: {
    data?: ChiefOfStaffCoveredBot[];
    refresh: () => Promise<void>;
  };
  refresh: () => Promise<void>;
};

const NEW_DESIGN: RedesignOffer = { ...REDESIGN_OFF, on: true };

function sampleStore(): QueryClient {
  const store = new QueryClient({
    defaultOptions: {
      queries: { staleTime: Number.POSITIVE_INFINITY, retry: false },
    },
  });
  store.setQueryData(queries.chiefOfStaffInstructions().queryKey, INSTRUCTIONS);
  store.setQueryData(queries.closedItems().queryKey, CLOSED);
  store.setQueryData(queries.morningBrief().queryKey, BRIEF);
  store.setQueryData(queries.chiefOfStaffApps().queryKey, APPS);
  store.setQueryData(queries.bots().queryKey, []);
  return store;
}

export function ChecksSample({
  children,
}: {
  children: (props: ChecksSampleProps) => ReactNode;
}) {
  const [store] = useState(sampleStore);
  const none = async () => {};
  return (
    <QueryClientProvider client={store}>
      <RedesignPreview offer={NEW_DESIGN}>
        {children({
          chiefOfStaff: SAMPLE_CHIEF,
          off: null,
          coverage: { data: COVERED, refresh: none },
          refresh: none,
        })}
      </RedesignPreview>
    </QueryClientProvider>
  );
}
