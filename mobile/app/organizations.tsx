import { router, useFocusEffect } from "expo-router";
import { useCallback, useState } from "react";
import { ActivityIndicator, Alert, View } from "react-native";
import { useCSSVariable } from "uniwind";
import {
  chooseOrganization,
  ME,
  organizationChoices,
  rereadOrganizations,
} from "../src/api";
import { removeOrganizationMember } from "../src/api/generated/organizations/organizations";
import { authClient } from "../src/auth";
import {
  Icon,
  ListRow,
  Monogram,
  Notice,
  ScrollScreen,
  type SwipeAction,
  SwipeRow,
} from "../src/components";
import { IconCheck, IconLogout, IconTrash } from "../src/icons";
import { type ListedOrganization, wayOut } from "../src/organization";
import { useLoad } from "../src/use-load";

/**
 * The organizations the person can work in, opened from Account. Each is a row with its letter, and the one
 * worked in has the tick: a tap works in another, and a swipe to the left is the way out of one
 * (src/organization.ts), where its owner deletes it, anybody else leaves it, and the person's own has none.
 */
export default function Organizations() {
  const { data: session } = authClient.useSession();
  const muted = useCSSVariable("--color-muted") as string | undefined;
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const load = useCallback(() => organizationChoices(), []);
  // The person's own list, whichever organization they work in: it stays on screen while it is read again.
  const organizations = useLoad(load, Boolean(session), { keep: true });
  // Read again each time the screen comes back: an organization deleted in the sheet over it is gone.
  const reread = organizations.refresh;
  useFocusEffect(
    useCallback(() => {
      void reread();
    }, [reread]),
  );
  async function act(id: string, work: () => Promise<unknown>) {
    setBusy(id);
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
  const listed = organizations.data?.organizations ?? [];
  return (
    <ScrollScreen className="gap-0 px-0 pt-2">
      {error || organizations.error ? (
        <View className="px-4 pb-2">
          <Notice message={error || organizations.error} />
        </View>
      ) : null}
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
                        // Everything open is the other organization's: back to the tabs, at Chats.
                        if (router.canDismiss()) router.dismissAll();
                        router.replace("/");
                      })
              }
            />
          </SwipeRow>
        );
      })}
    </ScrollScreen>
  );
}
