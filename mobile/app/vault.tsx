import { Redirect } from "expo-router";
import { useCallback } from "react";
import { ActivityIndicator, Alert } from "react-native";
import { useCSSVariable } from "uniwind";
import { everyPage, ME, ORGANIZATION_ID } from "../src/api";
import {
  deleteSavedLogin,
  listSavedLogins,
} from "../src/api/generated/saved-logins/saved-logins";
import type { SavedLogin } from "../src/api/generated/model";
import { authClient } from "../src/auth";
import {
  EmptyState,
  Notice,
  Row,
  Rows,
  ScrollScreen,
  Section,
  type SwipeAction,
  SwipeRow,
  Text,
} from "../src/components";
import { IconLock, IconTrash } from "../src/icons";
import { formatDate } from "../src/shared-copy/tool-name";
import { useAction } from "../src/use-action";
import { useLoad } from "../src/use-load";

/** A site as a person reads it: its host, without the scheme or a leading www. */
const siteOf = (origin: string) => {
  try {
    return new URL(origin).host.replace(/^www\./, "");
  } catch {
    return origin;
  }
};

/**
 * The Vault, opened from Connections: the website logins the person saved when signing a Bot in, as the web app's
 * Vault lists them (listSavedLogins), in its words. Each is a row with its site, username and when it was last used,
 * and a swipe removes it (deleteSavedLogin), asked first, as the phone asks before anything is deleted. Keys, which
 * only a personal OpenBot keeps there, stay on the computer.
 */
export default function Vault() {
  const { data: session, isPending } = authClient.useSession();
  const muted = useCSSVariable("--color-muted") as string | undefined;
  const action = useAction();
  const load = useCallback(async () => {
    let passwordManager = true;
    const logins = await everyPage(
      async (page) => {
        const answer = await listSavedLogins(ORGANIZATION_ID, ME, page);
        passwordManager = answer.passwordManager;
        return answer;
      },
      (page) => page.savedLogins,
    );
    return { logins, passwordManager };
  }, []);
  const vault = useLoad(
    { queryKey: ["vault"], queryFn: load },
    Boolean(session),
  );
  if (!session && !isPending) return <Redirect href="/" />;
  const logins = vault.data?.logins;
  function remove(login: SavedLogin) {
    const site = siteOf(login.origin);
    Alert.alert(
      `Remove the login for ${site}?`,
      `Bots stop signing in to ${site} as ${login.username}.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Remove",
          style: "destructive",
          onPress: () =>
            void action.run(login.id, async () => {
              await deleteSavedLogin(ORGANIZATION_ID, ME, login.id);
              await vault.refresh();
            }),
        },
      ],
    );
  }
  const swipe = (login: SavedLogin): SwipeAction => ({
    label: `Remove the login for ${siteOf(login.origin)}`,
    icon: IconTrash,
    tone: "danger",
    onPress: () => remove(login),
  });
  return (
    <ScrollScreen
      refreshing={vault.pending}
      onRefresh={() => void vault.refresh()}
    >
      <Notice message={action.error || vault.error || undefined} />
      <Text tone="muted" className="px-1 text-sm">
        Your saved website logins are kept here. Bots never see them, and you
        approve each use.
      </Text>
      {vault.data && !vault.data.passwordManager && logins?.length ? (
        <Notice
          tone="info"
          message="Saved logins are off. An admin turned them off. These logins won't be offered or used. You can delete them."
        />
      ) : null}
      {logins?.length ? (
        <Section>
          <Rows>
            {logins.map((login) => (
              <SwipeRow
                key={login.id}
                action={swipe(login)}
                disabled={Boolean(action.busy)}
              >
                <Row
                  icon={IconLock}
                  title={siteOf(login.origin)}
                  description={`${login.username} · ${
                    login.lastUsedAt
                      ? `last used ${formatDate(login.lastUsedAt)}`
                      : "never used"
                  }`}
                  trailing={
                    action.busy === login.id ? (
                      <ActivityIndicator color={muted} />
                    ) : undefined
                  }
                />
              </SwipeRow>
            ))}
          </Rows>
        </Section>
      ) : logins && vault.data?.passwordManager === false ? (
        <EmptyState
          icon={IconLock}
          title="Saved logins are off"
          description="An admin turned them off. Your logins are kept but won't be offered."
        />
      ) : logins ? (
        <EmptyState
          icon={IconLock}
          title="No saved logins yet"
          description="Choose Save to Vault when you sign a Bot in to a website."
        />
      ) : null}
    </ScrollScreen>
  );
}
