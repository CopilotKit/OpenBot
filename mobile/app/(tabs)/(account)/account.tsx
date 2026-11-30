import { router, useFocusEffect } from "expo-router";
import { Button } from "heroui-native/button";
import { useCallback, useEffect, useState } from "react";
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
  RowGlyph,
  ScrollScreen,
  type SwipeAction,
  SwipeRow,
  Text,
  Toggle,
} from "../../../src/components";
import { IconBell, IconCheck, IconLogout, IconTrash } from "../../../src/icons";
import {
  pushTurnedOn,
  registerPush,
  unregisterPush,
} from "../../../src/notifications";
import { type ListedOrganization, wayOut } from "../../../src/organization";
import { useLoad } from "../../../src/use-load";

/** The name over a group of rows, on the line the rows' words start on. */
function GroupLabel({ children }: { children: string }) {
  return (
    <Text
      variant="caption"
      tone="muted"
      accessibilityRole="header"
      className="px-4 pt-6 pb-1 font-medium"
    >
      {children}
    </Text>
  );
}

/**
 * Your account, a tab of its own: who is signed in, the organization they work in (and the others they can
 * switch to), notifications on this phone, and the two ways out.
 *
 * Drawn as the other tabs are, a list to the screen's edges with no cards: an organization is a row with its
 * letter, and the one worked in has the tick. A row swipes to the left for the way out of that organization
 * (src/organization.ts): its owner deletes it, anybody else leaves it, and the person's own has none.
 * Notifications is the phone's own switch. Sign out and Delete account are the two buttons at the foot, the
 * second in the quieter red of what can't be taken back.
 */
export default function Account() {
  const { data: session } = authClient.useSession();
  const muted = useCSSVariable("--color-muted") as string | undefined;
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [pushOn, setPushOn] = useState(false);
  // Said as it is on this phone, not as it was before the app last started.
  useEffect(() => {
    void pushTurnedOn()
      .then(setPushOn)
      .catch(() => {});
  }, []);
  const loadOrganizations = useCallback(() => organizationChoices(), []);
  // The person's own list, whichever organization they work in: it stays on screen while it is read again.
  const organizations = useLoad(loadOrganizations, Boolean(session), {
    keep: true,
  });
  // Deleting the account is offered where this OpenBot has it: one that answers where the deletion stands.
  // The person's own too, so the line stays while it is read again.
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
  /** The switch moves at once, and goes back if the phone or OpenBot refuses. */
  function setNotifications(on: boolean) {
    setPushOn(on);
    void act("push", async () => {
      try {
        if (on) await registerPush();
        else await unregisterPush();
      } catch (failure) {
        setPushOn(!on);
        throw failure;
      }
    });
  }
  /** What a row offers when it is swiped: the way out of that organization, asked about before it is done. */
  function swipe(organization: ListedOrganization): SwipeAction | undefined {
    const name = organization.name ?? organization.id;
    const way = wayOut(organization);
    if (way === "delete")
      return {
        label: "Delete",
        accessibilityLabel: `Delete ${name}`,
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
        label: "Leave",
        accessibilityLabel: `Leave ${name}`,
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
    <ScrollScreen className="gap-0 px-0 pt-3">
      <View className="items-center gap-3 px-4 pb-1">
        <PersonAvatar name={person} size={76} />
        <View className="items-center gap-0.5">
          <Text variant="heading" className="text-center text-xl">
            {person}
          </Text>
          {session?.user.name && session.user.email ? (
            <Text tone="muted" className="text-center">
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
          <GroupLabel>
            {listed.length > 1 ? "Organizations" : "Organization"}
          </GroupLabel>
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
                  description={current ? "You're working here" : undefined}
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
      <GroupLabel>This phone</GroupLabel>
      <ListRow
        leading={<RowGlyph icon={IconBell} />}
        title="Notifications"
        description={
          pushOn
            ? "Bots tell you when they finish or need you."
            : "Get told when a Bot finishes or needs you."
        }
        trailing={
          <Toggle
            value={pushOn}
            onValueChange={setNotifications}
            disabled={Boolean(busy)}
            label="Notifications"
          />
        }
      />
      <View className="gap-2.5 px-4 pt-7">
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
        <Text variant="caption" tone="muted" className="text-center">
          {`Signed in to ${server}`}
        </Text>
      </View>
      {deletion.data ? (
        <View className="px-4 pt-6">
          <Button
            variant="danger-soft"
            isDisabled={Boolean(busy)}
            onPress={() => router.push("/delete-account")}
          >
            Delete account
          </Button>
        </View>
      ) : null}
    </ScrollScreen>
  );
}
