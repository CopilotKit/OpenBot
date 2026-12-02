import { Redirect, router, Stack } from "expo-router";
import { ORGANIZATION_ID } from "../src/api";
import { listSkills } from "../src/api/generated/skills/skills";
import { authClient } from "../src/auth";
import {
  EmptyState,
  Notice,
  Row,
  Rows,
  ScrollScreen,
  Section,
  LoadMore,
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
  return (
    <ScrollScreen refreshing={pull.refreshing} onRefresh={pull.onRefresh}>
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
      <Notice message={skills.error ?? whoChanges.error} />
      {yours.length ? (
        <Section title="Your skills">
          <Rows>
            {yours.map((skill) => (
              <Row
                key={skill.slug}
                icon={IconBook}
                title={skill.title}
                description={skill.summary || `/${skill.slug}`}
                onPress={() => open(skill.slug)}
              />
            ))}
          </Rows>
        </Section>
      ) : null}
      {organization.length ? (
        <Section title="Organization skills">
          <Rows>
            {organization.map((skill) => (
              <Row
                key={skill.slug}
                icon={IconBook}
                title={skill.title}
                description={skill.summary || `/${skill.slug}`}
                onPress={() => open(skill.slug)}
              />
            ))}
          </Rows>
        </Section>
      ) : null}
      <LoadMore
        more={skills.more}
        loading={skills.loadingMore}
        onPress={() => void skills.loadMore()}
      />
      {skills.data && !yours.length && !organization.length ? (
        <EmptyState
          icon={IconBook}
          title="No skills yet"
          description="Write one with New skill, and your Bots can use it."
        />
      ) : null}
    </ScrollScreen>
  );
}
