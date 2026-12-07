import { Redirect, router, Stack } from "expo-router";
import { View } from "react-native";
import { ORGANIZATION_ID } from "../src/api";
import { listSkills } from "../src/api/generated/skills/skills";
import { authClient } from "../src/auth";
import {
  CardRow,
  EmptyState,
  LoadMore,
  Notice,
  Refresh,
  Row,
  Screen,
  ScreenSectionList,
  SectionHeading,
} from "../src/components";
import { headerActions } from "../src/header";
import { IconBook, IconPlus } from "../src/icons";
import { mayChange } from "../src/skill-form";
import { useFocusRefresh } from "../src/use-focus-refresh";
import { useLoad } from "../src/use-load";
import { useLoadPages } from "../src/use-load-pages";
import { usePull } from "../src/use-pull";
import { whoChangesSkills } from "../src/your-skills";

/**
 * Skills: what your Bots know how to do. Your own skills first, which you read, write, change and delete here, then
 * the organization's, which you read here and an admin changes. New skill writes one.
 */
export default function Skills() {
  const { data: session, isPending } = authClient.useSession();
  const sessionId = session?.user.id;
  // A page at a time: the organization's skills can run long.
  const skills = useLoadPages(
    {
      queryKey: ["skills", "all"],
      readPage: async (page) => {
        const answer = await listSkills(ORGANIZATION_ID, page);
        return { items: answer.skills, nextCursor: answer.nextCursor };
      },
    },
    Boolean(session),
  );
  // Whose skills this person may change: read once per person.
  const whoChanges = useLoad(
    {
      queryKey: ["skills", "who", sessionId],
      queryFn: () => whoChangesSkills(sessionId),
    },
    Boolean(session),
  );
  // Back from writing or deleting a skill, or from the web app: the list shows it.
  useFocusRefresh(skills.refresh);
  const pull = usePull(skills.refresh, whoChanges.refresh);
  if (!session && !isPending) return <Redirect href="/" />;
  const all = skills.data ?? [];
  const who = whoChanges.data ?? {
    personId: undefined,
    edition: undefined,
  };
  const yours = all.filter((skill) => mayChange(skill, who));
  // The organization's: another person's own skill, which an admin can see, isn't listed, as on the web app.
  const organization = all.filter(
    (skill) => skill.ownerId === null && !mayChange(skill, who),
  );
  const open = (slug: string) =>
    router.push({ pathname: "/skill", params: { slug } });
  // Two groups in one virtualized list: only the rows near the screen are drawn.
  const sections = [
    { title: "Your skills", data: yours },
    { title: "Organization skills", data: organization },
  ].filter((section) => section.data.length > 0);
  const problem = skills.error ?? whoChanges.error;
  return (
    <Screen>
      <Stack.Screen
        options={headerActions([
          {
            label: "New skill",
            sf: "plus",
            icon: IconPlus,
            onPress: () => router.push("/skill-form"),
          },
        ])}
      />
      <ScreenSectionList
        className="flex-1"
        contentContainerClassName="px-4 pt-6 pb-12"
        refreshControl={
          <Refresh refreshing={pull.refreshing} onRefresh={pull.onRefresh} />
        }
        sections={sections}
        keyExtractor={(skill) => skill.slug}
        ListHeaderComponent={
          problem ? (
            <View className="pb-6">
              <Notice message={problem} />
            </View>
          ) : undefined
        }
        renderSectionHeader={({ section }) => (
          <SectionHeading
            title={section.title}
            first={section === sections[0]}
          />
        )}
        renderItem={({ item: skill, index, section }) => (
          <CardRow first={index === 0} last={index === section.data.length - 1}>
            <Row
              icon={IconBook}
              title={skill.title}
              description={skill.summary || `/${skill.slug}`}
              onPress={() => open(skill.slug)}
            />
          </CardRow>
        )}
        ListFooterComponent={
          skills.more ? (
            <View className="pt-6">
              <LoadMore
                more={skills.more}
                loading={skills.loadingMore}
                onPress={() => void skills.loadMore()}
              />
            </View>
          ) : undefined
        }
        ListEmptyComponent={
          skills.data && !skills.more ? (
            <EmptyState
              icon={IconBook}
              title="No skills yet"
              description="Write one with New skill, and your Bots can use it."
            />
          ) : undefined
        }
      />
    </Screen>
  );
}
