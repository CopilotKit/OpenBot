import { router, useFocusEffect } from "expo-router";
import { Button } from "heroui-native/button";
import { useCallback, useState } from "react";
import { ActivityIndicator, Alert, View } from "react-native";
import { useCSSVariable } from "uniwind";
import {
  chooseOrganization,
  ME,
  organizationChoices,
  rereadOrganizations,
} from "../../../src/api";
import { removeOrganizationMember } from "../../../src/api/generated/organizations/organizations";
import { getAccountDeletion } from "../../../src/api/generated/people/people";
import { authClient, serverUrl } from "../../../src/auth";
import {
  Icon,
  ListRow,
  Monogram,
  Notice,
  PersonAvatar,
  ScrollScreen,
  type SwipeAction,
  SwipeRow,
  Text,
} from "../../../src/components";
import { IconCheck, IconLogout, IconTrash } from "../../../src/icons";
import { unregisterPush } from "../../../src/notifications";
import { type ListedOrganization, wayOut } from "../../../src/organization";
import { useLoad } from "../../../src/use-load";

/**
 * Your account, a tab of its own: who is signed in, the organizations they can work in, and the two ways out.
 *
 * Everything starts on one line down the screen, as the other tabs' lists do, with no cards. Who is signed in
 * is the first row. An organization is a row with its letter, and the one worked in has the tick: a tap works
 * in another, and a swipe to the left is the way out of one (src/organization.ts), where its owner deletes it,
 * anybody else leaves it, and the person's own has none. Sign out and Delete account are the two buttons at
 * the foot, the second in the quieter red of what can't be taken back, and which OpenBot this is under them.
 * Notifications are in More (app/approvals.tsx).
 */
export default function Account() {
  const { data: session } = authClient.useSession();
  const muted = useCSSVariable("--color-muted") as string | undefined;
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const loadOrganizations = useCallback(() => organizationChoices(), []);
  // The person's own list, whichever organization they work in: it stays on screen while it is read again.
  const organizations = useLoad(loadOrganizations, Boolean(session), {
    keep: true,
  });
  // Deleting the account is offered where this OpenBot has it: one that answers where the deletion stands.
  // The person's own too, so the button stays while it is read again.
  const loadDeletion = useCallback(() => getAccountDeletion(), []);
  const deletion = useLoad(loadDeletion, Boolean(session), { keep: true });
  // Read again each time the tab comes back: an organization deleted in the sheet over it is gone from the list.
  const rereadList = organizations.refresh;
  useFocusEffect(
    useCallback(() => {
      void rereadList();
    }, [rereadList]),
  );
  async function act(name: string, work: () => Promise<unknown>) {
    setBusy(name);
    setError("");
    try {
      await work();
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "Couldn't do that. Try again.",
      );
    } finally {
      setBusy("");
    }
  }
  /** What a row offers when it is swiped: the way out of that organization, asked about before it is done. */
  function swipe(organization: ListedOrganization): SwipeAction | undefined {
    const name = organization.name ?? organization.id;
    const way = wayOut(organization);
    if (way === "delete")
      return {
        label: `Delete ${name}`,
        icon: IconTrash,
        tone: "danger",
        // The sheet says what goes with it, and waits for its name to be typed.
        onPress: () =>
          router.push({
            pathname: "/delete-organization",
            params: { id: organization.id, name },
          }),
      };
    if (way === "leave")
      return {
        label: `Leave ${name}`,
        icon: IconLogout,
        onPress: () =>
          Alert.alert(
            `Leave ${name}?`,
            "You stop being a member. What you made there stays there.",
            [
              { text: "Cancel", style: "cancel" },
              {
                text: "Leave",
                style: "destructive",
                onPress: () =>
                  void act(organization.id, async () => {
                    await removeOrganizationMember(organization.id, ME);
                    await rereadOrganizations();
                    await organizations.refresh();
                  }),
              },
            ],
          ),
      };
    return undefined;
  }
  const person = session?.user.name || session?.user.email || "";
  const listed = organizations.data?.organizations ?? [];
  // The OpenBot this phone is signed in to, as its address reads without the scheme.
  const server = serverUrl.replace(/^https?:\/\//, "").replace(/\/$/, "");
  return (
    <ScrollScreen className="gap-0 px-0 pt-5">
      <View className="flex-row items-center gap-4 px-4">
        <PersonAvatar name={person} size={60} />
        <View className="flex-1 gap-0.5">
          <Text variant="heading" numberOfLines={1} className="text-xl">
            {person}
          </Text>
          {session?.user.name && session.user.email ? (
            <Text tone="muted" numberOfLines={1}>
              {session.user.email}
            </Text>
          ) : null}
        </View>
      </View>
      {error || organizations.error ? (
        <View className="px-4 pt-5">
          <Notice message={error || organizations.error} />
        </View>
      ) : null}
      {listed.length > 0 ? (
        <>
          <Text
            variant="caption"
            tone="muted"
            accessibilityRole="header"
            className="px-4 pt-8 pb-1.5 font-medium"
          >
            {listed.length > 1 ? "Organizations" : "Organization"}
          </Text>
          {listed.map((organization) => {
            const current = organization.id === organizations.data?.currentId;
            const name = organization.name ?? organization.id;
            return (
              <SwipeRow
                key={organization.id}
                action={swipe(organization)}
                disabled={Boolean(busy)}
              >
                <ListRow
                  leading={<Monogram name={name} />}
                  title={name}
                  accessibilityLabel={
                    current ? `${name}, you're working here` : `Work in ${name}`
                  }
                  accessibilityState={{
                    selected: current,
                    busy: busy === organization.id,
                  }}
                  trailing={
                    busy === organization.id ? (
                      <ActivityIndicator color={muted} />
                    ) : current ? (
                      <Icon icon={IconCheck} size={20} />
                    ) : undefined
                  }
                  disabled={Boolean(busy)}
                  onPress={
                    current
                      ? undefined
                      : () =>
                          void act(organization.id, async () => {
                            await chooseOrganization(organization.id);
                            await organizations.refresh();
                            // Anything open over the tabs is the other organization's. Nothing is
                            // open when Account is a tab, and there is then nothing to dismiss.
                            if (router.canDismiss()) router.dismissAll();
                            router.replace("/");
                          })
                  }
                />
              </SwipeRow>
            );
          })}
        </>
      ) : null}
      <View className="gap-2.5 px-4 pt-8">
        <Button
          variant="secondary"
          isDisabled={Boolean(busy)}
          onPress={() =>
            void act("sign-out", async () => {
              await unregisterPush();
              await authClient.signOut();
            })
          }
        >
          {busy === "sign-out" ? "Signing out…" : "Sign out"}
        </Button>
        {deletion.data ? (
          <Button
            variant="danger-soft"
            isDisabled={Boolean(busy)}
            onPress={() => router.push("/delete-account")}
          >
            Delete account
          </Button>
        ) : null}
        <Text variant="caption" tone="muted" className="pt-1.5 text-center">
          {`Signed in to ${server}`}
        </Text>
      </View>
    </ScrollScreen>
  );
}
