import { router, Stack } from "expo-router";
import { useMemo } from "react";
import { ORGANIZATION_ID, type Routine } from "../src/api";
import {
  pauseRoutine,
  resumeRoutine,
} from "../src/api/generated/routines/routines";
import { authClient } from "../src/auth";
import {
  BotOrb,
  EmptyState,
  Notice,
  Row,
  Rows,
  ScrollScreen,
  Section,
  Toggle,
} from "../src/components";
import { headerActions } from "../src/header";
import { IconClock, IconPlus } from "../src/icons";
import { queries } from "../src/queries";
import { routineLines } from "../src/routines";
import { useAction } from "../src/use-action";
import { useFocusRefresh } from "../src/use-focus-refresh";
import { useLoad } from "../src/use-load";
import { usePull } from "../src/use-pull";

/** Routines: the work every Bot starts by itself for you, under the Bot that does it. */
export default function Routines() {
  const { data: session } = authClient.useSession();
  const action = useAction();
  const routines = useLoad(queries.routines(), Boolean(session));
  const bots = useLoad(queries.bots(), Boolean(session));
  const pull = usePull(routines.refresh, bots.refresh);
  // Back from New routine or a routine's page: the list says what changed, on an OpenBot that doesn't say so itself.
  useFocusRefresh(routines.refresh);
  const byBot = useMemo(() => {
    const grouped = new Map<string, Routine[]>();
    for (const routine of routines.data ?? [])
      grouped.set(routine.botId, [
        ...(grouped.get(routine.botId) ?? []),
        routine,
      ]);
    return [...grouped.entries()];
  }, [routines.data]);
  async function setActive(routine: Routine, enabled: boolean) {
    await action.run(routine.id, async () => {
      await (enabled ? resumeRoutine : pauseRoutine)(
        ORGANIZATION_ID,
        routine.id,
      );
      await routines.refresh();
    });
  }
  return (
    <ScrollScreen refreshing={pull.refreshing} onRefresh={pull.onRefresh}>
      <Stack.Screen
        options={headerActions([
          {
            label: "New routine",
            sf: "plus",
            icon: IconPlus,
            onPress: () => router.push("/routine-form"),
          },
        ])}
      />
      <Notice message={action.error || routines.error || bots.error} />
      {byBot.map(([botId, list]) => {
        const bot = bots.data?.find((item) => item.id === botId);
        return (
          <Section
            key={botId}
            title={bot?.name ?? "Bot"}
            leading={
              <BotOrb
                seed={bot?.avatarSeed || botId}
                name={bot?.name ?? "Bot"}
                size={16}
              />
            }
          >
            <Rows iconless>
              {list.map((routine) => (
                <Row
                  key={routine.id}
                  title={routine.title || routine.instruction}
                  {...routineLines(routine)}
                  trailing={
                    <Toggle
                      label={`${routine.title || routine.instruction} is active`}
                      value={routine.enabled}
                      disabled={Boolean(action.busy)}
                      onValueChange={(enabled) =>
                        void setActive(routine, enabled)
                      }
                    />
                  }
                  onPress={() =>
                    router.push({
                      pathname: "/routine",
                      params: { routineId: routine.id },
                    })
                  }
                />
              ))}
            </Rows>
          </Section>
        );
      })}
      {routines.data?.length === 0 ? (
        <EmptyState
          icon={IconClock}
          title="No routines yet"
          description="Ask a Bot in a chat to do something on a schedule, and it shows up here."
        />
      ) : null}
    </ScrollScreen>
  );
}
