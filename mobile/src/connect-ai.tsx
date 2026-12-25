/**
 * Connect your AI on the phone: pick a provider and paste its API key, as the web app's chooser does with a key
 * (app/src/components/settings/ai-connection-chooser.tsx). Used by finishing setting up (src/setup-gate.tsx) and by
 * app/setup/ai.tsx, where a conversation whose run had no AI sends the person.
 *
 * A ChatGPT or Claude plan, or an xAI account, signs in here where the server offers it (`signIns`): the provider's
 * page opens in the browser and the server keeps the sign-in (./ai-sign-in-panel.tsx). An API key is the other way
 * in. Where the server offers no sign-in, the screen says to connect a plan on a computer, and reads the person's AI
 * again every few seconds and on Check again, so one connected there shows here.
 */
import { Button } from "heroui-native/button";
import { Description } from "heroui-native/description";
import { Input } from "heroui-native/input";
import { Label } from "heroui-native/label";
import { TextField } from "heroui-native/text-field";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Linking, Pressable, View } from "react-native";
import { useCSSVariable } from "uniwind";
import { canSignIn, signInLabel } from "./ai-sign-in";
import { AiSignInPanel } from "./ai-sign-in-panel";
import { namedAlone, ProviderLogo } from "./brand-logo";
import { Icon, Notice, PrimaryButton, Row, Rows, Text } from "./components";
import {
  IconCheck,
  IconChevronDown,
  IconChevronLeft,
  IconChevronUp,
} from "./icons";
import { MenuRow } from "./menu-row";
import {
  asksForAddress,
  asksForModel,
  connectionInput,
  type KeyForm,
  type PhoneProvider,
  providerName,
  providersShownFirst,
  startingForm,
} from "./setup";
import { type AiState, aiConnected, connectAi, readAiState } from "./setup-api";
import { useAction } from "./use-action";
import { useLoad } from "./use-load";
import { webLink } from "./web-link";

/** What the person's Bots run on now, in a sentence, or null while they have nothing. */
function connectedLine(state: AiState): string | null {
  if (!aiConnected(state)) return null;
  if (state.personal?.uses === "organization")
    return "Bots use the AI your organization set up.";
  const provider =
    state.personal?.uses === "personal"
      ? state.personal.connection.provider
      : state.organization?.provider;
  return `${providerName(provider)} is connected.`;
}

/** The provider Bots use now, for its mark beside that line. */
function connectedProvider(state: AiState): string | undefined {
  if (state.personal?.uses === "personal")
    return state.personal.connection.provider ?? undefined;
  if (state.personal?.uses === "organization") return undefined;
  return state.organization?.provider ?? undefined;
}

export function ConnectAi({
  framed = false,
  onConnectedChange,
  onChoosingChange,
}: {
  /** Told each time the answer comes in: whether Bots have an AI to run on now. */
  onConnectedChange?: (connected: boolean) => void;
  /** Onboarding says what it is for in its own words above it: the personal sentence here is left out. */
  framed?: boolean;
  /** Told when a provider's page opens or closes: the screen's own button waits while one is open. */
  onChoosingChange?: (choosing: boolean) => void;
}) {
  const { data, error, pending, refresh } = useLoad({
    queryKey: ["aiConnection"],
    queryFn: readAiState,
  });
  const [chosen, setChosen] = useState<PhoneProvider | null>(null);
  const [form, setForm] = useState<KeyForm>(() => startingForm(null));
  const choosing = useRef(onChoosingChange);
  choosing.current = onChoosingChange;
  useEffect(() => {
    choosing.current?.(chosen !== null);
  }, [chosen]);
  // The person chose a key over the provider's sign-in.
  const [byKey, setByKey] = useState(false);
  const action = useAction();
  const muted = useCSSVariable("--color-muted") as string | undefined;
  const connected = data ? aiConnected(data) : false;
  const told = useRef(onConnectedChange);
  told.current = onConnectedChange;
  useEffect(() => {
    if (data) told.current?.(connected);
  }, [data, connected]);

  const failed = error ? (
    <Notice
      message="Couldn't load your AI connections. Try again."
      action={
        <Button
          size="sm"
          variant="outline"
          className="self-start"
          isDisabled={pending}
          onPress={() => void refresh()}
        >
          Try again
        </Button>
      }
    />
  ) : null;

  if (!data)
    return (
      failed ?? (
        <ActivityIndicator
          color={muted}
          accessibilityLabel="Loading your AI"
          className="self-start"
        />
      )
    );

  const checkAgain = (
    <Button
      size="sm"
      variant="outline"
      className="self-start"
      isDisabled={pending}
      onPress={() => void refresh()}
    >
      Check again
    </Button>
  );

  if (data.mode === "ask-admin")
    return (
      <View className="gap-4">
        <Text>
          Your organization's admin sets up the AI Bots use. Ask them to connect
          one, then check again.
        </Text>
        {connected ? null : checkAgain}
      </View>
    );

  const mode = data.mode;
  const line = connectedLine(data);
  const input = chosen ? connectionInput(chosen, form) : null;
  const busy = action.busy !== "";

  const signIns = mode === "personal" ? data.personal?.signIns : undefined;
  const signingIn =
    chosen !== null && !byKey && canSignIn(chosen.id, signIns)
      ? chosen.id
      : null;

  // The connections kept for whoever this connects for: a provider with an address per region starts in theirs.
  const kept =
    (mode === "personal"
      ? data.personal?.connection.saved
      : data.organization?.saved) ?? [];

  function choose(next: PhoneProvider | null) {
    action.setError("");
    setByKey(false);
    setChosen(next);
    setForm(startingForm(next, kept));
  }

  async function connect() {
    if (!input) return;
    const done = await action.run("connect", () => connectAi(mode, input));
    if (!done) return;
    choose(null);
    await refresh();
  }

  // One provider's page: its mark and name, then its sign-in or its key.
  if (chosen)
    return (
      // Centered in the room the screen has: the provider, and the one thing to press.
      <View className="grow gap-6">
        <Pressable
          accessibilityRole="button"
          onPress={busy ? undefined : () => choose(null)}
          hitSlop={10}
          className="flex-row items-center gap-1 self-start active:opacity-60"
        >
          <Icon icon={IconChevronLeft} size={18} color="accent-muted" />
          <Text tone="muted">All providers</Text>
        </Pressable>
        <View className="grow justify-center gap-6 pb-10">
          <View className="items-center gap-3">
            {/* A provider named alone is its name alone here: no empty room above it. */}
            {namedAlone(chosen.id) ? null : (
              <ProviderLogo id={chosen.id} size={48} />
            )}
            <Text variant="heading" className="text-center text-xl">
              {chosen.name}
            </Text>
          </View>
          {signingIn ? (
            <AiSignInPanel
              provider={signingIn}
              model={chosen.preset?.model}
              onConnected={async () => {
                choose(null);
                await refresh();
              }}
              onUseKey={() => setByKey(true)}
            />
          ) : (
            <View className="gap-4">
              <KeyFields
                provider={chosen}
                form={form}
                busy={busy}
                onChange={(next) => {
                  action.setError("");
                  setForm(next);
                }}
              />
              <Notice message={action.error} />
              <PrimaryButton
                disabled={!input || busy}
                onPress={() => void connect()}
              >
                {busy ? "Connecting…" : "Connect"}
              </PrimaryButton>
              {canSignIn(chosen.id, signIns) ? (
                <TextLink onPress={() => setByKey(false)}>
                  {`${signInLabel(chosen.id)} instead`}
                </TextLink>
              ) : null}
            </View>
          )}
        </View>
      </View>
    );

  // The providers, once each: every one connected has a check.
  const using = connectedProvider(data);
  return (
    <View className="gap-5">
      {/* What was read before stays: without this, one just connected would look as if it weren't. */}
      {failed}
      {framed ? null : (
        <Text tone="muted" className="text-center">
          {mode === "personal"
            ? "Bots need an AI to work."
            : "Bots need an AI to work. It's set up for everyone in your organization."}
        </Text>
      )}
      {line && !using ? (
        <Text tone="muted" className="text-center">
          {line}
        </Text>
      ) : null}
      <ProviderList
        using={using}
        connected={data.connected ?? undefined}
        onChoose={choose}
      />
      {connected || signIns?.length ? null : (
        <View className="items-center gap-3">
          <Text tone="muted" className="text-center text-sm">
            Using a ChatGPT or Claude plan? Connect it on your computer.
          </Text>
          <TextLink onPress={() => void refresh()}>Check again</TextLink>
        </View>
      )}
    </View>
  );
}

/**
 * The providers, once each, as every picker lists them: the six shown first, then the rest behind Show more, which
 * opens to Show less (shared/ai-providers.ts). It is open while a connected provider is behind it, until the person
 * says otherwise, so every check is in view. Each provider connected has a check, and with two or more the one Bots
 * use when nobody picks a model says Default, as the web app's list does.
 */
export function ProviderList({
  using,
  connected = [],
  onChoose,
}: {
  /** The provider Bots use now: the default one. */
  using?: string;
  /** Every provider connected, where the server lists them. */
  connected?: readonly string[];
  onChoose: (provider: PhoneProvider) => void;
}) {
  const listed = providersShownFirst(using);
  const isConnected = (id: string) => id === using || connected.includes(id);
  const [asked, setAsked] = useState<boolean | null>(null);
  const open = asked ?? listed.more.some((one) => isConnected(one.id));
  const rows = open ? [...listed.first, ...listed.more] : listed.first;
  return (
    <View className="gap-2">
      <Rows>
        {rows.map((provider) => {
          const checked = isConnected(provider.id);
          const isDefault = connected.length > 1 && provider.id === using;
          return (
            <Row
              key={provider.id}
              leading={<ProviderLogo id={provider.id} />}
              title={provider.name}
              accessibilityLabel={`${provider.name}${checked ? ", connected" : ""}${isDefault ? ", default" : ""}`}
              trailing={
                checked ? (
                  <View className="flex-row items-center gap-2">
                    {isDefault ? (
                      <Text variant="caption" tone="muted">
                        Default
                      </Text>
                    ) : null}
                    <Icon icon={IconCheck} size={20} color="accent-success" />
                  </View>
                ) : undefined
              }
              onPress={() => onChoose(provider)}
            />
          );
        })}
      </Rows>
      {listed.more.length > 0 ? (
        <Button
          size="sm"
          variant="ghost"
          className="self-start"
          accessibilityState={{ expanded: open }}
          onPress={() => setAsked(!open)}
        >
          <Button.Label>{open ? "Show less" : "Show more"}</Button.Label>
          <Icon
            icon={open ? IconChevronUp : IconChevronDown}
            size={16}
            color="accent-muted"
          />
        </Button>
      ) : null}
    </View>
  );
}

/** A quiet action in words, centered: the other way in, or Check again. */
export function TextLink({
  children,
  onPress,
}: {
  children: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      hitSlop={10}
      className="min-h-11 items-center justify-center self-center px-2 active:opacity-60"
    >
      <Text className="font-medium">{children}</Text>
    </Pressable>
  );
}

/**
 * The provider's fields, as the web app's chooser asks for them: an address and a model where the address is the
 * person's own (a LiteLLM proxy starts at its usual one), the AWS Region where the provider has an address per
 * region (Amazon Bedrock), then the key, and the page where the provider's keys are made.
 */
export function KeyFields({
  provider,
  form,
  busy,
  onChange,
}: {
  provider: PhoneProvider;
  form: KeyForm;
  busy: boolean;
  onChange: (form: KeyForm) => void;
}) {
  const preset = provider.preset;
  const keyPage = preset ? webLink(preset.keyUrl) : null;
  const own = asksForAddress(provider);
  const regions = own ? undefined : preset?.regions;
  const region =
    regions?.find((one) => one.code === form.region) ?? regions?.[0];
  return (
    <View className="gap-5">
      {own ? (
        <TextField>
          <Label>Address</Label>
          <Input
            placeholder="https://api.example.com/v1"
            value={form.baseUrl}
            onChangeText={(baseUrl) => onChange({ ...form, baseUrl })}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            editable={!busy}
          />
          <Description>
            {preset
              ? `Your ${provider.name} proxy's address.`
              : "The address of a server that speaks OpenAI's API."}
          </Description>
        </TextField>
      ) : null}
      {asksForModel(provider) ? (
        <TextField>
          <Label>Model name</Label>
          <Input
            placeholder="The name the server knows it by"
            value={form.model}
            onChangeText={(model) => onChange({ ...form, model })}
            autoCapitalize="none"
            autoCorrect={false}
            editable={!busy}
          />
        </TextField>
      ) : null}
      {regions && region ? (
        // Nineteen regions: picked from the platform's own menu, which scrolls, as a row that states the one picked.
        <TextField>
          <Label>Region</Label>
          <Rows iconless>
            <MenuRow
              title={region.name}
              menuTitle="AWS Region"
              disabled={busy}
              groups={[
                {
                  choices: regions.map((one) => ({
                    id: one.code,
                    title: one.name,
                    on: one.code === region.code,
                  })),
                },
              ]}
              onPick={(code) => onChange({ ...form, region: code })}
            />
          </Rows>
          <Description>The AWS Region your Bots' models run in.</Description>
        </TextField>
      ) : null}
      <TextField>
        <Label>
          {own
            ? preset
              ? `${provider.name} API key, if it needs one`
              : "API key, if it needs one"
            : `${provider.name} API key`}
        </Label>
        <Input
          value={form.apiKey}
          onChangeText={(apiKey) => onChange({ ...form, apiKey })}
          secureTextEntry
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
          editable={!busy}
        />
      </TextField>
      {keyPage && preset ? (
        <Button
          size="sm"
          variant="ghost"
          className="self-start"
          onPress={() => void Linking.openURL(keyPage.href).catch(() => {})}
        >
          {preset.keyLink}
        </Button>
      ) : null}
    </View>
  );
}
