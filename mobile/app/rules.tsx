import MenuView from "@expo/ui/community/menu";
import { Redirect, Stack, useLocalSearchParams } from "expo-router";
import { Button } from "heroui-native/button";
import { Input } from "heroui-native/input";
import { TextField } from "heroui-native/text-field";
import { useState } from "react";
import { Alert, View } from "react-native";
import {
  type ApprovalRule,
  BEHAVIOUR_LABELS,
  loadApprovalSettings,
  ME,
  ORGANIZATION_ID,
  type RuleBehaviour,
} from "../src/api";
import {
  createPersonApprovalRule,
  deletePersonApprovalRule,
  updateApprovalPreferences,
  updatePersonApprovalRule,
} from "../src/api/generated/approvals/approvals";
import type { UpdateApprovalPreferencesRequest } from "../src/api/generated/model";
import { ruleTitle } from "../src/approval-words";
import { authClient } from "../src/auth";
import {
  ChoiceList,
  Icon,
  Notice,
  Row,
  Rows,
  ScrollScreen,
  Section,
  Text,
  Toggle,
} from "../src/components";
import { IconSelector } from "../src/icons";
import {
  isMoveHoldRule,
  mayChangeBot,
  ruleChoices,
  ruleDescription,
  ruleLabel,
} from "../src/move-hold-rule";
import { queries } from "../src/queries";
import { useAction } from "../src/use-action";
import { useFocusRefresh } from "../src/use-focus-refresh";
import { useLoad } from "../src/use-load";
import { usePull } from "../src/use-pull";

const BEHAVIOURS = (Object.keys(BEHAVIOUR_LABELS) as RuleBehaviour[]).map(
  (value) => ({ value, label: BEHAVIOUR_LABELS[value] }),
);

/**
 * A rule in its approval card's words, as the web's Approvals list titles it (`ruleTitle`): "Send
 * email on Gmail", never its stored ref (`composio-gmail/GMAIL_SEND_EMAIL`). Where it applies only
 * when the title doesn't already say.
 */
const describe = (rule: ApprovalRule) => {
  const { title, place } = ruleTitle(rule);
  return [
    title,
    rule.effect === "*" ? null : rule.effect,
    rule.scope === "*" || place ? null : rule.scope,
  ]
    .filter(Boolean)
    .join(" · ");
};

/**
 * Custom rules: what a Bot may do without asking, and the ask-first switches. Opened from a Bot, the header says
 * "Custom rules"; opened from Account, for every Bot, it says "Approvals", as the web app's settings do. The page
 * opens on the switches, then the team's rules, yours, and adding one.
 * Each of your rules is a row that opens the platform's menu: what a Bot does with it, and Remove.
 */
export default function RulesScreen() {
  const { botId = "*" } = useLocalSearchParams<{ botId?: string }>();
  const { data: session, isPending } = authClient.useSession();
  const action = useAction();
  const [toolRef, setToolRef] = useState("");
  const [behaviour, setBehaviour] = useState<RuleBehaviour>("ask");
  const [rowWidth, setRowWidth] = useState(0);
  const settings = useLoad(
    { queryKey: ["approvalSettings"], queryFn: loadApprovalSettings },
    Boolean(session),
  );
  // Who may change this Bot: only they can remove its move rule. Opened for every Bot, there is none.
  const bot = useLoad(queries.bot(botId), Boolean(session) && botId !== "*");
  const pull = usePull(settings.refresh);
  // Rules change on the web app too, and no event says so: read again when the screen is back in view.
  useFocusRefresh(settings.refresh);
  if (!session && !isPending) return <Redirect href="/" />;
  const data = settings.data;
  const rules = data?.rules.filter(
    (rule) => rule.botId === botId || rule.botId === "*",
  );
  const teamRules = data?.teamRules.filter(
    (rule) => rule.botId === botId || rule.botId === "*",
  );
  const editable = data?.team?.customRulesEnabled !== false;
  const mayChange = mayChangeBot(bot.data?.bot);

  const setPreference = (change: { enabled?: boolean; autoReview?: boolean }) =>
    action.run("preferences", async () => {
      await updateApprovalPreferences(
        ORGANIZATION_ID,
        ME,
        change as UpdateApprovalPreferencesRequest,
      );
      await settings.refresh();
    });
  /** A rule's behaviour is edited in place, so it keeps its id and its audit history. */
  const changeRule = (rule: ApprovalRule, next: RuleBehaviour) =>
    action.run(rule.id, async () => {
      await updatePersonApprovalRule(ORGANIZATION_ID, ME, rule.id, {
        behaviour: next,
      });
      await settings.refresh();
    });

  const confirmRemove = (rule: ApprovalRule) =>
    Alert.alert("Remove this rule?", describe(rule), [
      { text: "Cancel", style: "cancel" },
      {
        text: "Remove",
        style: "destructive",
        onPress: () => {
          void action.run(rule.id, async () => {
            await deletePersonApprovalRule(ORGANIZATION_ID, ME, rule.id);
            await settings.refresh();
          });
        },
      },
    ]);

  return (
    <ScrollScreen refreshing={pull.refreshing} onRefresh={pull.onRefresh}>
      <Stack.Screen
        options={{ title: botId === "*" ? "Approvals" : "Custom rules" }}
      />
      <Notice message={action.error || settings.error || undefined} />
      {data?.preferences ? (
        <Rows iconless>
          <Row
            title="Ask before acting on my behalf"
            trailing={
              <Toggle
                label="Ask before acting on my behalf"
                value={data.preferences.enabled}
                disabled={Boolean(action.busy)}
                onValueChange={(enabled) => {
                  void setPreference({ enabled });
                }}
              />
            }
          />
          <Row
            title="Auto-review low-risk actions"
            description={
              data.team?.enforceAutoReview ? "Required by your team" : undefined
            }
            trailing={
              <Toggle
                label="Auto-review low-risk actions"
                value={data.preferences.autoReview}
                disabled={
                  Boolean(action.busy) || Boolean(data.team?.enforceAutoReview)
                }
                onValueChange={(autoReview) => {
                  void setPreference({ autoReview });
                }}
              />
            }
          />
        </Rows>
      ) : null}
      {teamRules && teamRules.length > 0 ? (
        <Section title="Team rules">
          <Rows iconless>
            {teamRules.map((rule) => (
              <Row
                key={rule.id}
                title={describe(rule)}
                description={`${BEHAVIOUR_LABELS[rule.behaviour]} · Set by your team`}
              />
            ))}
          </Rows>
        </Section>
      ) : null}
      <Section title="Your rules">
        {!editable ? (
          <Text tone="muted" className="px-1 text-sm">
            Your workspace has switched custom rules off.
          </Text>
        ) : null}
        {rules?.length === 0 ? (
          <Text tone="muted" className="px-1 text-sm">
            No rules yet.
          </Text>
        ) : null}
        {rules?.length ? (
          <View
            onLayout={(event) =>
              // Inside the card's hairline border.
              setRowWidth(event.nativeEvent.layout.width - 2)
            }
          >
            <Rows iconless>
              {rules.map((rule) => {
                const choices = ruleChoices(rule, { editable, mayChange });
                const row = (
                  <Row
                    title={describe(rule)}
                    description={ruleDescription(
                      rule,
                      [
                        BEHAVIOUR_LABELS[rule.behaviour],
                        rule.botId === "*" ? "Every Bot" : null,
                      ]
                        .filter(Boolean)
                        .join(" · "),
                    )}
                    wholeDescription={isMoveHoldRule(rule)}
                    trailing={
                      choices !== "none" ? (
                        <Icon
                          icon={IconSelector}
                          size={16}
                          color="accent-muted"
                        />
                      ) : undefined
                    }
                  />
                );
                if (choices === "none" || action.busy)
                  return <View key={rule.id}>{row}</View>;
                return (
                  <MenuView
                    key={rule.id}
                    title={describe(rule)}
                    actions={[
                      ...(choices === "all"
                        ? [
                            {
                              id: "behaviour",
                              title: "What a Bot does with it",
                              displayInline: true,
                              subactions: BEHAVIOURS.map((option) => ({
                                id: option.value,
                                title: option.label,
                                state:
                                  option.value === rule.behaviour
                                    ? ("on" as const)
                                    : ("off" as const),
                              })),
                            },
                          ]
                        : []),
                      {
                        id: "remove",
                        title: "Remove rule",
                        attributes: { destructive: true },
                      },
                    ]}
                    onPressAction={({ nativeEvent }) => {
                      const picked = nativeEvent.event;
                      if (picked === "remove") return confirmRemove(rule);
                      const next = BEHAVIOURS.find(
                        (option) => option.value === picked,
                      );
                      if (next && next.value !== rule.behaviour)
                        void changeRule(rule, next.value);
                    }}
                  >
                    <View
                      // The menu sizes itself to its trigger, so the row says its own width to reach the card's edge.
                      style={rowWidth ? { width: rowWidth } : undefined}
                      accessible
                      accessibilityRole="button"
                      accessibilityLabel={ruleLabel(
                        rule,
                        describe(rule),
                        BEHAVIOUR_LABELS[rule.behaviour],
                      )}
                      accessibilityHint={
                        choices === "all"
                          ? "Change what a Bot does with it, or remove it"
                          : "Remove it"
                      }
                    >
                      {row}
                    </View>
                  </MenuView>
                );
              })}
            </Rows>
          </View>
        ) : null}
      </Section>
      {editable ? (
        <Section title="Add a rule">
          <View className="gap-3">
            <TextField>
              <Input
                accessibilityLabel="Tool or connector"
                placeholder="Tool or connector (gmail/send_email, or * for any)"
                autoCapitalize="none"
                autoCorrect={false}
                value={toolRef}
                onChangeText={setToolRef}
                maxLength={300}
              />
            </TextField>
            <ChoiceList
              label="What a Bot does with it"
              options={BEHAVIOURS}
              value={behaviour}
              onChange={setBehaviour}
            />
            <Button
              size="sm"
              className="self-end"
              isDisabled={Boolean(action.busy) || !toolRef.trim()}
              onPress={() => {
                void action.run("add", async () => {
                  await createPersonApprovalRule(ORGANIZATION_ID, ME, {
                    botId,
                    toolRef: toolRef.trim(),
                    behaviour,
                  });
                  setToolRef("");
                  await settings.refresh();
                });
              }}
            >
              {action.busy === "add" ? "Adding…" : "Add rule"}
            </Button>
          </View>
        </Section>
      ) : null}
    </ScrollScreen>
  );
}
