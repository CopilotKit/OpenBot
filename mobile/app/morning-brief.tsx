import { Redirect, router } from "expo-router";
import { useState } from "react";
import { ME, ORGANIZATION_ID } from "../src/api";
import { updateMorningBriefSettings } from "../src/api/generated/tasks/tasks";
import { authClient } from "../src/auth";
import { BriefPausedNotice, TimeZoneNotice } from "../src/chief-of-staff";
import {
  Notice,
  Row,
  Rows,
  ScrollScreen,
  Text,
  Toggle,
} from "../src/components";
import { MenuRow } from "../src/menu-row";
import { BRIEF_TIMES, briefClock } from "../src/proactivity";
import { KINDS, queries } from "../src/queries";
import { readAgain } from "../src/query-client";
import { useAction } from "../src/use-action";
import { useLoad } from "../src/use-load";
import { usePull } from "../src/use-pull";

/**
 * MORNING BRIEF, in the new design (Notifications → Morning brief): its switch and its time, the notice of another time
 * zone, and the way to the checks across Bots, whose schedule is their own. Each change saves at once. An OpenBot from
 * before the brief answers null for it, and the page says nothing more than Notifications did.
 */
export default function MorningBriefScreen() {
  const { data: session, isPending } = authClient.useSession();
  const signedIn = Boolean(session);
  const briefLoad = useLoad(queries.morningBrief(), signedIn);
  const checks = useLoad(queries.chiefOfStaff(), signedIn);
  const pull = usePull(briefLoad.refresh, checks.refresh);
  const action = useAction();
  // The switch and the time follow the press while they save, and what the server saved after.
  const [pressed, setPressed] = useState<{ enabled?: boolean; time?: string }>(
    {},
  );
  if (!session && !isPending) return <Redirect href="/" />;
  const brief = briefLoad.data;
  // Turned off for everyone by an admin: shown as it is, not changed here.
  const locked = checks.data?.off === "admin" || Boolean(action.busy);
  const change = (next: { enabled?: boolean; time?: string }) =>
    void action.run("brief", async () => {
      setPressed(next);
      try {
        await updateMorningBriefSettings(
          ORGANIZATION_ID,
          ME,
          next as Parameters<typeof updateMorningBriefSettings>[2],
        );
        await briefLoad.refresh();
        readAgain(KINDS.needsYou);
      } finally {
        setPressed({});
      }
    });
  const enabled = pressed.enabled ?? brief?.enabled ?? false;
  const time = pressed.time ?? brief?.time ?? "08:00";
  // A time set elsewhere that isn't one of the half hours offered stays a choice, so the menu marks it.
  const times = BRIEF_TIMES.includes(time)
    ? BRIEF_TIMES
    : [...BRIEF_TIMES, time].sort();
  return (
    <ScrollScreen refreshing={pull.refreshing} onRefresh={pull.onRefresh}>
      <Notice message={briefLoad.error} />
      {brief ? (
        <>
          <Rows iconless>
            <Row
              title="Morning brief"
              description="A weekday summary of your Inbox, in your local time."
              trailing={
                <Toggle
                  label="Morning brief"
                  value={enabled}
                  disabled={locked}
                  onValueChange={(on) => change({ enabled: on })}
                />
              }
            />
            {enabled ? (
              <MenuRow
                title="Time"
                description={briefClock(time)}
                menuTitle="Time"
                disabled={locked}
                groups={[
                  {
                    choices: times.map((each) => ({
                      id: each,
                      title: briefClock(each),
                      on: each === time,
                    })),
                  },
                ]}
                onPick={(picked) => change({ time: picked })}
              />
            ) : null}
          </Rows>
          {/* Its Chief of Staff paused itself: no brief comes until it is turned back on. */}
          <BriefPausedNotice enabled={enabled} />
          <TimeZoneNotice
            kept={brief.timeZone}
            disabled={locked}
            onUpdate={(timeZone) =>
              void action.run("timeZone", async () => {
                await updateMorningBriefSettings(ORGANIZATION_ID, ME, {
                  timeZone,
                });
                await briefLoad.refresh();
                readAgain(KINDS.needsYou);
              })
            }
          />
          <Notice message={action.error} />
          {checks.data ? (
            <Rows iconless>
              <Row
                title="Checks across Bots"
                description="Choose when to look and what to include."
                onPress={() => router.push("/chief-of-staff")}
              />
            </Rows>
          ) : null}
          <Text tone="muted" className="px-1 text-sm leading-5">
            Brief delivery and background checks have separate schedules.
          </Text>
        </>
      ) : null}
    </ScrollScreen>
  );
}
