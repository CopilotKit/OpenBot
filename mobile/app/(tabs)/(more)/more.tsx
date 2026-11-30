import { router, useFocusEffect } from "expo-router";
import { useCallback } from "react";
import { View } from "react-native";
import { loadApprovalInbox } from "../../../src/api";
import { authClient } from "../../../src/auth";
import {
  Icon,
  Row,
  Rows,
  ScrollScreen,
  Section,
  Text,
} from "../../../src/components";
import {
  IconBook,
  IconBrain,
  IconChecks,
  IconChevronRight,
  IconClock,
  IconPlug,
  type TablerIcon,
} from "../../../src/icons";
import { MORE_ITEMS, type MoreItem } from "../../../src/more-items";
import { useLoad } from "../../../src/use-load";

/** Each part's glyph in the app's own set, which what is inside a screen is drawn with. */
const ICONS: Record<MoreItem["key"], TablerIcon> = {
  routines: IconClock,
  approvals: IconChecks,
  memory: IconBrain,
  skills: IconBook,
  connections: IconPlug,
};

/**
 * More: the parts of the app that don't have a tab (src/more-items.ts). The routines Bots run, what every Bot
 * remembers, knows and connects to, and the approval inbox. Android's tab. On iOS the same list is a menu that
 * rises from the tab bar (src/more-menu.tsx), and this screen is not opened.
 */
export default function More() {
  const { data: session } = authClient.useSession();
  // How many approvals and questions wait on the person, read again each time More comes to the front.
  const loadInbox = useCallback(() => loadApprovalInbox(), []);
  const inbox = useLoad(loadInbox, Boolean(session));
  const { refresh: refreshInbox } = inbox;
  useFocusEffect(
    useCallback(() => {
      void refreshInbox();
    }, [refreshInbox]),
  );
  const waiting =
    (inbox.data?.requests.filter((request) => request.status === "pending")
      .length ?? 0) + (inbox.data?.questions.length ?? 0);
  const row = (item: MoreItem) => (
    <Row
      key={item.key}
      icon={ICONS[item.key]}
      title={item.title}
      description={
        item.key === "approvals" && waiting
          ? `${waiting} waiting for you`
          : item.description
      }
      accessibilityLabel={
        item.key === "approvals" && waiting
          ? `${item.title}, ${waiting} waiting`
          : item.title
      }
      trailing={
        item.key === "approvals" && waiting ? (
          <WaitingCount count={waiting} />
        ) : undefined
      }
      onPress={() => router.push(item.route)}
    />
  );
  return (
    <ScrollScreen>
      <Rows>{MORE_ITEMS.filter((item) => !item.yourBots).map(row)}</Rows>
      <Section title="Your Bots">
        <Rows>{MORE_ITEMS.filter((item) => item.yourBots).map(row)}</Rows>
      </Section>
    </ScrollScreen>
  );
}

/** How many wait on the person, in the color of what waits on them, before the row's chevron. */
function WaitingCount({ count }: { count: number }) {
  return (
    <View className="flex-row items-center gap-2">
      <View className="h-5 min-w-5 items-center justify-center rounded-full bg-warning/15 px-1.5">
        <Text className="font-semibold text-warning text-xs">
          {count > 99 ? "99+" : count}
        </Text>
      </View>
      <Icon icon={IconChevronRight} size={16} color="accent-muted" />
    </View>
  );
}
