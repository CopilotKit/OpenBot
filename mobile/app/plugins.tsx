import { Redirect, useLocalSearchParams } from "expo-router";
import { useCallback } from "react";
import { ApiError, everyPage, ORGANIZATION_ID } from "../src/api";
import {
  deleteBotGrant,
  listBotGrants,
  replaceBotGrant,
} from "../src/api/generated/bot-grants/bot-grants";
import { listSkills } from "../src/api/generated/skills/skills";
import { authClient } from "../src/auth";
import {
  Notice,
  Row,
  Rows,
  ScrollScreen,
  Section,
  Text,
  Toggle,
  LoadMore,
} from "../src/components";
import { useAction } from "../src/use-action";
import { useLoad } from "../src/use-load";
import { useLoadPages } from "../src/use-load-pages";
import { usePull } from "../src/use-pull";

/** Connectors: what a Bot can use. Its skills are switched on and off here; its connected tools are listed. */
export default function PluginsScreen() {
  const { botId = "" } = useLocalSearchParams<{ botId: string }>();
  const { data: session, isPending } = authClient.useSession();
  const action = useAction();
  const loadGranted = useCallback(async () => {
    const grants = await everyPage(
      (page) => listBotGrants(ORGANIZATION_ID, botId, page),
      (page) => page.grants,
    );
    return {
      tools: grants.flatMap((grant) =>
        grant.kind === "action" && grant.action
          ? [{ ref: grant.ref, description: grant.action.description }]
          : [],
      ),
      skills: grants.flatMap((grant) =>
        grant.kind === "skill" && grant.skill ? [grant.skill] : [],
      ),
    };
  }, [botId]);
  // Read again with the Bot, as the socket says it changed.
  const granted = useLoad(
    { queryKey: ["bots", botId, "grants"], queryFn: loadGranted },
    Boolean(session && botId),
  );
  // The skills this person can see, a page at a time: the catalogue can run long.
  const catalogue = useLoadPages(
    {
      queryKey: ["skills", "catalogue"],
      readPage: async (page) => {
        const answer = await listSkills(ORGANIZATION_ID, page);
        return { items: answer.skills, nextCursor: answer.nextCursor };
      },
    },
    Boolean(session),
  );
  const pull = usePull(granted.refresh, catalogue.refresh);
  if (!session && !isPending) return <Redirect href="/" />;
  const on = new Set(granted.data?.skills.map((skill) => skill.slug));

  const setSkill = (slug: string, enabled: boolean) =>
    action.run(slug, async () => {
      const grantId = `skill:${slug}`;
      if (enabled) await replaceBotGrant(ORGANIZATION_ID, botId, grantId, {});
      else
        try {
          await deleteBotGrant(ORGANIZATION_ID, botId, grantId);
        } catch (error) {
          // A Bot that doesn't have the skill is already without it.
          if (
            !(error instanceof ApiError && error.code === "BOT_GRANT_NOT_FOUND")
          )
            throw error;
        }
      await granted.refresh();
    });

  const skills = catalogue.data;
  const tools = granted.data?.tools;
  return (
    <ScrollScreen refreshing={pull.refreshing} onRefresh={pull.onRefresh}>
      <Notice
        message={action.error || granted.error || catalogue.error || undefined}
      />
      <Section title="Skills">
        {skills?.length === 0 ? (
          <Text tone="muted" className="px-1 text-sm">
            No skills yet.
          </Text>
        ) : null}
        {skills?.length ? (
          <Rows iconless>
            {skills.map((skill) => (
              <Row
                key={skill.slug}
                title={skill.title}
                description={skill.summary || `/${skill.slug}`}
                trailing={
                  <Toggle
                    label={`Use ${skill.title}`}
                    value={on.has(skill.slug)}
                    disabled={Boolean(action.busy) || !granted.data}
                    onValueChange={(enabled) => {
                      void setSkill(skill.slug, enabled);
                    }}
                  />
                }
              />
            ))}
          </Rows>
        ) : null}
        <LoadMore
          more={catalogue.more}
          loading={catalogue.loadingMore}
          onPress={() => void catalogue.loadMore()}
        />
      </Section>
      <Section title="Connected tools">
        {tools?.length === 0 ? (
          <Text tone="muted" className="px-1 text-sm">
            No connected tools.
          </Text>
        ) : null}
        {tools?.length ? (
          <Rows iconless>
            {tools.map((tool) => (
              <Row
                key={tool.ref}
                title={tool.ref}
                description={tool.description || undefined}
              />
            ))}
          </Rows>
        ) : null}
        <Text variant="caption" tone="muted" className="px-1 leading-4">
          To connect an account or change which tools this Bot can use, open
          OpenBot on your computer.
        </Text>
      </Section>
    </ScrollScreen>
  );
}
