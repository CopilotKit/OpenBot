import { useQueries } from "@tanstack/react-query";
import { Redirect, useLocalSearchParams } from "expo-router";
import { Button } from "heroui-native/button";
import { Input } from "heroui-native/input";
import { Label } from "heroui-native/label";
import { TextField } from "heroui-native/text-field";
import { useEffect, useState } from "react";
import { AppState, Share, View } from "react-native";
import { ApiError, everyPage, ME, ORGANIZATION_ID } from "../src/api";
import {
  confirmPhoneDestination,
  deleteDestination,
  linkChatDestination,
  verifyPhoneDestination,
} from "../src/api/generated/destinations/destinations";
import type { ChatLinkCode } from "../src/api/generated/model";
import { listNotificationTransports } from "../src/api/generated/notification-settings/notification-settings";
import { authClient } from "../src/auth";
import { isPhoneNumber, isVerificationCode } from "../src/bot-settings";
import {
  ChoiceList,
  LoadMore,
  Notice,
  Row,
  Rows,
  ScrollScreen,
  Section,
  Text,
} from "../src/components";
import { conversationTitle } from "../src/conversation-title";
import {
  IconBrandSlack,
  IconBrandTeams,
  IconDeviceMobileMessage,
  type TablerIcon,
} from "../src/icons";
import { queries } from "../src/queries";
import {
  gateNotice,
  gateState,
  reachSentence,
} from "../src/shared-copy/feature-gates";
import { useAction } from "../src/use-action";
import { useLoad } from "../src/use-load";
import { useNewestPages } from "../src/use-newest-pages";
import { usePull } from "../src/use-pull";

type Transport = "slack" | "teams" | "sms";
type Platform = "slack" | "teams";

const TRANSPORTS: Transport[] = ["slack", "teams", "sms"];

const TRANSPORT: Record<
  Transport,
  { name: string; link: string; icon: TablerIcon; summary: string }
> = {
  slack: {
    name: "Slack",
    link: "Link Slack",
    icon: IconBrandSlack,
    summary: "Continue a conversation from Slack.",
  },
  teams: {
    name: "Microsoft Teams",
    link: "Link Microsoft Teams",
    icon: IconBrandTeams,
    summary: "Continue a conversation from Microsoft Teams.",
  },
  sms: {
    name: "Text messages",
    link: "Connect a phone",
    icon: IconDeviceMobileMessage,
    summary: "Continue a conversation by text message.",
  },
};

/** A link code made here, with the conversation it links. */
type HeldLink = ChatLinkCode & { conversationId: string };

/*
 * What waits on the person while they are away in Slack, Teams or their messages: the link code they
 * are to send, and the phone verification whose code is on its way. Kept for as long as the app runs,
 * so leaving this screen and coming back keeps them.
 */
const heldLinks = new Map<string, HeldLink>();
const pendingPhones = new Map<
  string,
  { verificationId: string; conversationId: string }
>();

const isTransport = (value: string): value is Transport =>
  value === "slack" || value === "teams" || value === "sms";

/**
 * Reaching you, as the web app's for one Bot: the places outside OpenBot its conversations continue,
 * each with Disconnect, and a way to connect another. Linking Slack or Microsoft Teams answers with a
 * message to send the OpenBot app there; the destination appears here once it is sent, read again
 * when the app comes back to the front. A phone is texted a code to type back here.
 */
export default function BotReachScreen() {
  const { botId = "" } = useLocalSearchParams<{ botId: string }>();
  const { data: session, isPending } = authClient.useSession();
  const signedIn = Boolean(session && botId);
  const action = useAction();
  const connected = useLoad(queries.botDestinations(botId), signedIn);
  const transports = useLoad(
    {
      queryKey: ["notificationTransports"],
      queryFn: () =>
        everyPage(
          (page) => listNotificationTransports(ORGANIZATION_ID, page),
          (page) => page.notificationTransports,
        ),
    },
    signedIn,
  );
  // What this OpenBot has set up, for why a way to reach the person isn't offered.
  const deployment = useLoad(queries.deployment(), signedIn);
  /*
   * What the screen shows of this Bot's conversations, and no more: the newest 50 to pick from, older ones 50 at a
   * time as the person asks, read again only for a chat they don't have yet (src/queries.ts); and each connected
   * destination's conversation by itself, for its name.
   */
  const conversations = useNewestPages(
    queries.reachConversations(botId),
    signedIn,
  );
  const named = useQueries({
    queries: [
      ...new Set((connected.data ?? []).map((each) => each.conversationId)),
    ].map((id) => ({ ...queries.conversation(id), enabled: signedIn })),
  });
  const pull = usePull(
    connected.refresh,
    transports.refresh,
    conversations.refresh,
  );
  // Back from Slack, Teams or the phone's messages: what was connected there shows at once.
  const refreshConnected = connected.refresh;
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void refreshConnected();
    });
    return () => subscription.remove();
  }, [refreshConnected]);
  const [connecting, setConnecting] = useState<Transport | null>(null);
  const [conversationId, setConversationId] = useState("");
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  // Bumped when a held code or verification changes, so the screen draws it.
  const [, setHeld] = useState(0);
  if (!session && !isPending) return <Redirect href="/" />;

  const pending = pendingPhones.get(botId);
  const heldLink = (platform: Platform) => {
    const held = heldLinks.get(`${botId}:${platform}`);
    return held && Date.parse(held.expiresAt) > Date.now() ? held : undefined;
  };
  const available = new Set(
    (transports.data ?? [])
      .map((transport) => transport.id)
      .filter(isTransport),
  );
  const opens = (transport: Transport) =>
    available.has(transport) || (transport === "sms" && pending !== undefined);
  const summary = (transport: Transport) => {
    if (transport === "sms" && pending)
      return "A verification code is on its way. Enter it to finish.";
    if (transport !== "sms" && heldLink(transport))
      return "Your link code is ready to send. Open this to see it again.";
    if (opens(transport)) return TRANSPORT[transport].summary;
    /*
     * Not offered: said by the web app's one rule (shared/feature-gates.ts, copied). A transport
     * this OpenBot doesn't have set up isn't available here, and nobody is sent to an admin for it.
     * It said "An admin has to turn on Slack and Teams first" on OpenBot Cloud, where no admin can.
     */
    const state = gateState(transport, {
      ...(deployment.data ? { deployment: deployment.data } : {}),
      before: false,
    });
    return (
      gateNotice(
        transport,
        // Not offered, yet set up as far as the deployment says: still not available here.
        state.kind === "on" ? { kind: "notSetUp", setUpBy: "openbot" } : state,
        {
          admin: false,
          setsUp: false,
          edition:
            deployment.data?.edition === "personal" ? "personal" : "team",
        },
      )?.text ?? ""
    );
  };
  const chats = (conversations.data ?? []).filter(
    (conversation) =>
      conversation.active && conversation.botIds.includes(botId),
  );
  const chatName = (id: string) => {
    const listed = conversations.data?.find(
      (conversation) => conversation.id === id,
    );
    // As the sidebar titles it; the Bots' names only where it has no title yet.
    return (
      (listed ? conversationTitle(listed) || listed.name : undefined) ??
      named.find((each) => each.data?.conversation.id === id)?.data
        ?.conversation.name
    );
  };
  const open = (transport: Transport) => {
    setConnecting(transport);
    const held =
      transport === "sms"
        ? pendingPhones.get(botId)?.conversationId
        : heldLink(transport)?.conversationId;
    setConversationId(held ?? chats[0]?.id ?? "");
    setCode("");
  };

  const disconnect = (id: string) =>
    void action.run(`remove:${id}`, async () => {
      try {
        await deleteDestination(ORGANIZATION_ID, ME, id);
      } catch (failure) {
        // One already disconnected is not found, which is done.
        if (!(failure instanceof ApiError && failure.status === 404))
          throw failure;
      }
      await connected.refresh();
    });
  const link = (platform: Platform) =>
    void action.run("link", async () => {
      const made = await linkChatDestination(ORGANIZATION_ID, ME, {
        platform,
        conversationId,
        botId,
      });
      heldLinks.set(`${botId}:${platform}`, { ...made, conversationId });
      setHeld((now) => now + 1);
    });
  const sendCode = () =>
    void action.run("verify", async () => {
      const verification = await verifyPhoneDestination(ORGANIZATION_ID, ME, {
        phone: phone.trim(),
        conversationId,
        botId,
      });
      pendingPhones.set(botId, {
        verificationId: verification.verificationId,
        conversationId,
      });
      setHeld((now) => now + 1);
    });
  const confirm = () =>
    void action.run("confirm", async () => {
      if (!pending) return;
      await confirmPhoneDestination(ORGANIZATION_ID, ME, {
        verificationId: pending.verificationId,
        code: code.trim(),
      });
      pendingPhones.delete(botId);
      setCode("");
      setConnecting(null);
      await connected.refresh();
    });

  const held =
    connecting && connecting !== "sms" ? heldLink(connecting) : undefined;
  const minutesLeft = held
    ? Math.max(1, Math.ceil((Date.parse(held.expiresAt) - Date.now()) / 60_000))
    : 0;

  return (
    <ScrollScreen refreshing={pull.refreshing} onRefresh={pull.onRefresh}>
      <Text tone="muted" className="px-1 text-sm">
        Continue a conversation with this Bot outside OpenBot.
      </Text>
      <Notice
        message={
          action.error ||
          connected.error ||
          transports.error ||
          conversations.error
        }
      />
      <Section title="Connected destinations">
        {connected.data?.length === 0 ? (
          <Text tone="muted" className="px-1 text-sm">
            {/* Only the ways this OpenBot offers, as the web app says it (shared/feature-gates.ts). */}
            {transports.data
              ? `No destinations connected. ${reachSentence({
                  slack: available.has("slack"),
                  teams: available.has("teams"),
                  sms: available.has("sms"),
                })}`
              : "No destinations connected."}
          </Text>
        ) : null}
        {connected.data?.length ? (
          <Rows>
            {connected.data.map((destination) => {
              const known = isTransport(destination.transport)
                ? TRANSPORT[destination.transport]
                : undefined;
              return (
                <Row
                  key={destination.id}
                  icon={known?.icon}
                  title={
                    destination.transport === "sms" || !known
                      ? destination.address
                      : known.name
                  }
                  description={[
                    chatName(destination.conversationId),
                    destination.optedOutAt
                      ? "You texted STOP. Text START to resume."
                      : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                  trailing={
                    <Button
                      size="sm"
                      variant="secondary"
                      isDisabled={Boolean(action.busy)}
                      onPress={() => disconnect(destination.id)}
                    >
                      Disconnect
                    </Button>
                  }
                />
              );
            })}
          </Rows>
        ) : null}
      </Section>
      <Section title="Connect a conversation">
        {/* Said only where Slack or Teams is offered: it explains a channel nobody here can link. */}
        {available.has("slack") || available.has("teams") ? (
          <Text tone="muted" className="px-1 text-sm">
            In a Slack or Teams channel that others can read, the Bot replies to
            you in a direct message.
          </Text>
        ) : null}
        {transports.data && (deployment.data || deployment.error) ? (
          <Rows>
            {TRANSPORTS.map((transport) => (
              <Row
                key={transport}
                icon={TRANSPORT[transport].icon}
                title={TRANSPORT[transport].link}
                description={summary(transport)}
                onPress={opens(transport) ? () => open(transport) : undefined}
              />
            ))}
          </Rows>
        ) : null}
      </Section>
      {connecting ? (
        <Section title={TRANSPORT[connecting].link}>
          <Text tone="muted" className="px-1 text-sm">
            Each account or phone number works with one conversation at a time.
            Linking it here moves it from the one it's linked to now.
          </Text>
          {chats.length === 0 && !conversations.more ? (
            <Text tone="muted" className="px-1 text-sm">
              Start a chat with this Bot first, then connect it here.
            </Text>
          ) : (
            <ChoiceList
              label="Conversation"
              options={chats.map((chat) => ({
                value: chat.id,
                label: conversationTitle(chat) || chat.name,
              }))}
              value={conversationId}
              onChange={setConversationId}
            />
          )}
          {/* The newest 50 first; older ones as the person asks. */}
          <LoadMore
            more={conversations.more}
            loading={conversations.loadingMore}
            onPress={() => void conversations.loadMore()}
          />
          {connecting === "sms" ? (
            <View className="gap-3">
              <TextField>
                <Label>Phone number</Label>
                <Input
                  accessibilityLabel="Phone number"
                  placeholder="+15551234567"
                  keyboardType="phone-pad"
                  autoComplete="tel"
                  value={phone}
                  onChangeText={setPhone}
                />
              </TextField>
              <Button
                size="sm"
                variant={pending ? "secondary" : "primary"}
                className="self-end"
                isDisabled={
                  !conversationId ||
                  !available.has("sms") ||
                  !isPhoneNumber(phone) ||
                  Boolean(action.busy)
                }
                onPress={sendCode}
              >
                Send verification code
              </Button>
              {pending ? (
                <>
                  <TextField>
                    <Label>Verification code</Label>
                    <Input
                      accessibilityLabel="Verification code"
                      keyboardType="number-pad"
                      autoComplete="one-time-code"
                      textContentType="oneTimeCode"
                      value={code}
                      onChangeText={setCode}
                    />
                  </TextField>
                  <Button
                    size="sm"
                    className="self-end"
                    isDisabled={
                      !isVerificationCode(code) || Boolean(action.busy)
                    }
                    onPress={confirm}
                  >
                    Confirm phone
                  </Button>
                </>
              ) : null}
            </View>
          ) : (
            <View className="gap-3">
              {held ? (
                <Rows iconless>
                  <Row
                    title={held.command}
                    description={`Send this message to the OpenBot app in a direct message in ${TRANSPORT[connecting].name} within ${minutesLeft} ${minutesLeft === 1 ? "minute" : "minutes"}. It links that account to this conversation and Bot.`}
                    trailing={
                      <Button
                        size="sm"
                        variant="secondary"
                        onPress={() =>
                          void Share.share({ message: held.command })
                        }
                      >
                        Share
                      </Button>
                    }
                  />
                </Rows>
              ) : null}
              <Button
                size="sm"
                variant={held ? "secondary" : "primary"}
                className="self-end"
                isDisabled={
                  !conversationId ||
                  !available.has(connecting) ||
                  Boolean(action.busy)
                }
                onPress={() => link(connecting)}
              >
                {held ? "Make a new code" : TRANSPORT[connecting].link}
              </Button>
            </View>
          )}
          <Button
            size="sm"
            variant="ghost"
            className="self-start"
            onPress={() => setConnecting(null)}
          >
            Close
          </Button>
        </Section>
      ) : null}
    </ScrollScreen>
  );
}
