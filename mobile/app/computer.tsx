import { Redirect, useLocalSearchParams } from "expo-router";
import { Button } from "heroui-native/button";
import { Input } from "heroui-native/input";
import { Label } from "heroui-native/label";
import { TextField } from "heroui-native/text-field";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  AppState,
  Dimensions,
  Image,
  PixelRatio,
  Pressable,
  View,
} from "react-native";
import {
  type ComputerControl,
  ORGANIZATION_ID,
  organizationAddress,
} from "../src/api";
import {
  getComputerControl,
  getComputerScreenshot,
  releaseComputerControl,
  requestComputerControl,
  sendComputerHumanInput,
  supplyComputerSecret,
  takeComputerControl,
} from "../src/api/generated/computers/computers";
import type { ComputerHumanInput } from "../src/api/generated/model";
import { authClient, serverUrl } from "../src/auth";
import { cn, Notice, ScrollScreen, Text } from "../src/components";
import { useLiveStop } from "../src/live-stop";
import { KINDS } from "../src/queries";
import { queryClient } from "../src/query-client";
import { clientHeaders } from "../src/release";
import { frameUri, screenshotAsk } from "../src/screenshot-ask";
import { fullJitter } from "../src/shared-copy/retry-wait";
import { useSwapPress } from "../src/swap-press";
import { useAction } from "../src/use-action";
import { useLoad } from "../src/use-load";

type Frame = { uri: string; width: number; height: number };

/** The Bot's screen, live: the API's `computers/{botId}/screen` socket (api/asyncapi.yaml). */
const screenSocketPath = (botId: string) =>
  organizationAddress(`/computers/${encodeURIComponent(botId)}/screen`);

/**
 * The longest to wait before opening the screen again after it dropped, growing to the last. Each
 * wait is drawn at random up to it (`fullJitter`): a deploy drops every phone's screen at once.
 */
const SCREEN_RETRY_MS = [1_000, 2_000, 5_000, 10_000, 30_000];

/** React Native's WebSocket accepts headers, which is how the access token reaches the upgrade. */
const NativeSocket = WebSocket as unknown as new (
  url: string,
  protocols: string[] | null,
  options: { headers: Record<string, string> },
) => WebSocket;

/**
 * The live screen: frames from the same authenticated stream the web view uses. The latest
 * screenshot (a JPEG sized to the phone: `screenshotAsk`) shows while it connects, and again
 * whenever it drops, until it is open again, which it is tried at growing waits (SCREEN_RETRY_MS).
 *
 * A screen that says it can't be shown (the computer is asleep or starting) is left closed until
 * the computer says it changed (`wake`, a new read of its control: ./live-updates.ts hears it on the
 * socket) or the app comes back to the front. Nothing here reads on a timer. A computer that counts
 * confirmations (`confirmFrames` in its hello) is told each frame was drawn (`shown`, when the
 * picture has loaded), and sends the next one only then.
 *
 * OPENING THE SCREEN NEVER STARTS THE COMPUTER. The socket finds the computer it opens on, and finding
 * one that is off starts it, so the socket is opened only on a computer whose screenshot came back (it
 * is up), or once the person pressed Take control (`pressed`), which starts it. One that is off says so
 * (`off`) and stays off. The screenshot read starts nothing.
 */
function useLiveFrame(
  botId: string,
  enabled: boolean,
  wake: unknown,
  pressed: boolean,
) {
  const [frame, setFrame] = useState<Frame>();
  const [problem, setProblem] = useState("");
  /** The computer is off, as its screenshot says, and nobody pressed to start it. */
  const [off, setOff] = useState(false);
  // Says the last frame was drawn, when the computer counts confirmations.
  const confirm = useRef<(() => void) | null>(null);
  // Opens the screen again now, unless it is open.
  const reopen = useRef<() => void>(() => {});
  const started = useRef(pressed);
  started.current = pressed;
  useEffect(() => {
    if (!enabled) return;
    let closed = false;
    let socket: WebSocket | undefined;
    let streaming = false;
    let tries = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;
    // The screen said it can't be shown: it waits for word that the computer changed.
    let resting = false;

    /** The latest picture, and whether the computer is up: a frame came back. */
    const screenshot = async (): Promise<boolean> => {
      try {
        // A frame, or `ready: false` for a computer that is asleep or starting, which this does not wake.
        const value = await getComputerScreenshot(
          ORGANIZATION_ID,
          botId,
          screenshotAsk(Dimensions.get("window").width, PixelRatio.get()),
        );
        if (closed) return false;
        if (!("base64" in value)) {
          if (!streaming) setOff(value.state === "absent" && !started.current);
          return false;
        }
        setOff(false);
        if (streaming) return true;
        // The size is the screen's own, which taps are scaled back to, even when the picture is narrower.
        setFrame({
          uri: frameUri(value),
          width: value.width,
          height: value.height,
        });
        setProblem("");
        return true;
      } catch (failure) {
        if (closed || streaming) return false;
        setProblem(
          failure instanceof Error
            ? failure.message
            : "The screen is not available right now.",
        );
        return false;
      }
    };

    const drop = () => {
      if (retry) clearTimeout(retry);
      retry = undefined;
      streaming = false;
      confirm.current = null;
      const open = socket;
      socket = undefined;
      if (open) {
        open.onmessage = open.onerror = open.onclose = null;
        try {
          open.close();
        } catch {}
      }
    };

    const connect = async () => {
      if (closed || socket || AppState.currentState !== "active") return;
      const token = await authClient.getAccessToken();
      // Which organization could not be read: the screenshot says why.
      const path = await screenSocketPath(botId).catch(() => undefined);
      if (closed || socket || path === undefined) return;
      if (AppState.currentState !== "active") return;
      const opened = new NativeSocket(
        `${serverUrl.replace(/^http/, "ws")}${path}`,
        null,
        {
          headers: {
            ...clientHeaders(),
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
        },
      );
      socket = opened;
      let confirms = false;
      opened.onmessage = (event) => {
        let message: unknown;
        try {
          message = JSON.parse(String(event.data));
        } catch {
          return;
        }
        if (!message || typeof message !== "object") return;
        const value = message as {
          type?: unknown;
          data?: unknown;
          width?: unknown;
          height?: unknown;
          error?: unknown;
          confirmFrames?: unknown;
        };
        if (value.type === "hello") {
          confirms = value.confirmFrames === true;
          return;
        }
        if (value.type === "error" && typeof value.error === "string") {
          setProblem(value.error);
          resting = true;
          return;
        }
        if (value.type !== "frame" || typeof value.data !== "string") return;
        const width = typeof value.width === "number" ? value.width : 1280;
        const height = typeof value.height === "number" ? value.height : 800;
        if (!(width > 0 && height > 0 && width <= 8192 && height <= 8192))
          return;
        streaming = true;
        resting = false;
        tries = 0;
        setProblem("");
        confirm.current = confirms
          ? () => {
              confirm.current = null;
              if (socket === opened)
                opened.send(JSON.stringify({ type: "frame-received" }));
            }
          : null;
        setFrame({
          uri: `data:image/jpeg;base64,${value.data}`,
          width,
          height,
        });
      };
      const dropped = () => {
        if (socket !== opened) return;
        drop();
        if (closed || resting || AppState.currentState !== "active") return;
        // The latest picture while it is away, then open it again.
        void screenshot();
        const ms = fullJitter(
          SCREEN_RETRY_MS[Math.min(tries, SCREEN_RETRY_MS.length - 1)] ?? 0,
        );
        tries += 1;
        retry = setTimeout(() => {
          retry = undefined;
          void open();
        }, ms);
      };
      opened.onerror = dropped;
      opened.onclose = dropped;
    };

    // Opened on a computer that is up, or that the person pressed to start: never one that is off.
    const open = async () => {
      const up = await screenshot();
      if (up || started.current) await connect();
    };

    reopen.current = () => {
      if (socket || closed) return;
      resting = false;
      tries = 0;
      void open();
    };
    void open();
    // Only the background closes it: iOS is briefly "inactive" for an alert or the app switcher.
    const appState = AppState.addEventListener("change", (state) => {
      if (state === "active") reopen.current();
      else if (state === "background") drop();
    });
    return () => {
      closed = true;
      appState.remove();
      reopen.current = () => {};
      drop();
    };
  }, [botId, enabled]);
  // The computer changed (it woke, went to sleep, or changed hands): a screen that isn't open is opened again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: wake only says when to try again
  useEffect(() => {
    reopen.current();
  }, [wake]);
  // Take control was pressed: that starts the computer, so its screen is opened now.
  useEffect(() => {
    if (pressed) reopen.current();
  }, [pressed]);
  const shown = useCallback(() => confirm.current?.(), []);
  return { frame, problem, off: off && !pressed, shown };
}

/**
 * While control is changing hands, an OpenBot too old to say when it is done (`computers` on the
 * conversation events socket) is asked again this long after, then longer, and no more after the
 * last: only while it changes, never as the screen sits open.
 */
const HANDOVER_ASK_MS = [1_000, 2_000, 4_000, 8_000];

/**
 * A Bot's computer on the phone. It opens to watch: Take control puts it in your control, and the Bot
 * pauses at its next step while you tap and type; Return control hands it back. Who has control is read
 * again when the conversation events socket says the computer changed (`computers`), so nothing reads
 * on a timer.
 */
export default function ComputerScreen() {
  const { botId = "", channelId } = useLocalSearchParams<{
    botId: string;
    /** The conversation this opened over: its Stop is offered here while its run is live (../src/live-stop.ts). */
    channelId?: string;
  }>();
  const liveStop = useLiveStop(channelId, botId);
  const { data: session, isPending } = authClient.useSession();
  const action = useAction();
  const [requestId, setRequestId] = useState("");
  const [text, setText] = useState("");
  const [secret, setSecret] = useState("");
  const [size, setSize] = useState({ width: 0, height: 0 });
  const controlKey = useCallback(
    (id: string) => [...KINDS.computers, botId, "control", id || null],
    [botId],
  );
  const readControlOf = useCallback(
    (id: string) =>
      getComputerControl(
        ORGANIZATION_ID,
        botId,
        id ? { requestId: id } : undefined,
      ),
    [botId],
  );
  const controlRead = useLoad(
    {
      queryKey: controlKey(requestId),
      queryFn: () => readControlOf(requestId),
    },
    Boolean(session && botId),
  );
  const control = controlRead.data ?? null;
  const keepControl = useCallback(
    (id: string, state: ComputerControl) =>
      queryClient.setQueryData(controlKey(id), state),
    [controlKey],
  );
  const driving = control?.holder === "human" && !control.transitioning;
  /*
   * STOP BESIDE THE WHEEL, ON THE ONE RULE (./src/swap-press.ts). This screen covers the conversation's box, so while
   * its run is live it offers the box's own Stop. A tap of Stop and one of Take control (or Return control) a moment
   * apart never do both: each waits while the other's tap is going and for the second after it.
   */
  const [stoppedAt, setStoppedAt] = useState<number | null>(null);
  const [wheelAt, setWheelAt] = useState<number | null>(null);
  const wheel = useSwapPress(driving ? "release" : "take", {
    pending: Boolean(action.busy),
    turnedAt: stoppedAt,
  });
  const stopGate = useSwapPress(liveStop ? "stop" : undefined, {
    pending: wheel.busy,
    turnedAt: wheelAt,
  });
  // A person has the wheel (Take control, which starts the computer): its screen may open even while it comes up.
  const live = useLiveFrame(
    botId,
    Boolean(session && botId),
    controlRead.updatedAt,
    control?.holder === "human",
  );

  const take = useCallback(
    () =>
      action.run("take", async () => {
        const current = await queryClient.fetchQuery({
          queryKey: controlKey(requestId),
          queryFn: () => readControlOf(requestId),
          staleTime: 0,
        });
        const waiting =
          current.request?.status === "waiting" ? current.request.id : "";
        const id =
          waiting ||
          (
            await requestComputerControl(ORGANIZATION_ID, botId, {
              reason: "Taken on mobile.",
            })
          ).request?.id;
        if (!id) throw new Error("Control could not be requested.");
        keepControl(
          id,
          await takeComputerControl(ORGANIZATION_ID, botId, { requestId: id }),
        );
        setRequestId(id);
      }),
    [action, botId, controlKey, keepControl, readControlOf, requestId],
  );

  /*
   * OPENING THE SCREEN TAKES NOTHING; TAKE CONTROL DOES. It used to take control the moment it opened, which paused the
   * Bot mid-task and started a computer that was off, for a person who may only have wanted to look. A page load is never
   * a request to change anything (RFC 9110's safe methods); a request caused by a press goes in its handler (React's "You
   * Might Not Need an Effect"). Leaving still hands back control taken here.
   */

  // A hand-over under way, on an OpenBot that may not say when it is done: asked again a few times, then left.
  const transitioning = Boolean(control?.transitioning);
  const refreshControl = controlRead.refresh;
  useEffect(() => {
    if (!transitioning) return;
    const timers = HANDOVER_ASK_MS.map((ms) =>
      setTimeout(() => {
        if (AppState.currentState === "active") void refreshControl();
      }, ms),
    );
    return () => {
      for (const timer of timers) clearTimeout(timer);
    };
  }, [transitioning, refreshControl]);

  // Leaving the screen hands control back rather than stranding the Bot.
  const release = useRef<() => void>(() => {});
  release.current = () => {
    if (requestId && control?.holder === "human")
      void releaseComputerControl(ORGANIZATION_ID, botId, {
        requestId,
      }).catch(() => undefined);
  };
  useEffect(() => () => release.current(), []);

  if (!session && !isPending) return <Redirect href="/" />;

  const send = (
    kind: "click" | "type" | "key" | "scroll",
    gesture: ComputerHumanInput,
  ) =>
    action.run(kind, () =>
      sendComputerHumanInput(ORGANIZATION_ID, botId, kind, gesture),
    );
  const frame = live.frame;

  return (
    <ScrollScreen className="gap-4">
      {/* Who has control, as a quiet line: a dot in the color of what is working when it is you. */}
      <View className="flex-row items-start gap-2.5 px-1">
        <View
          className={cn(
            "mt-1.5 size-2 rounded-full",
            driving ? "bg-success" : "bg-muted",
          )}
        />
        <View className="flex-1 gap-0.5">
          <Text variant="label" className="text-sm">
            {!control
              ? "Checking who has control…"
              : control.transitioning
                ? "Finishing the Bot's current action before giving you control…"
                : driving
                  ? "You have control. Tap the screen to click."
                  : "The Bot has control."}
          </Text>
          {control?.reason ? (
            <Text variant="caption" tone="muted">
              {control.reason}
            </Text>
          ) : null}
        </View>
      </View>
      <Notice message={action.error || live.problem || undefined} />
      {control?.secretWanted ? (
        <View className="gap-2">
          <TextField>
            <Label>{control.secretWanted}</Label>
            <Input
              accessibilityLabel="Secret value"
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              value={secret}
              onChangeText={setSecret}
            />
          </TextField>
          <Button
            isDisabled={!secret || Boolean(action.busy)}
            onPress={() => {
              void action
                .run("secret", () =>
                  supplyComputerSecret(ORGANIZATION_ID, botId, {
                    text: secret,
                  }),
                )
                // Never kept after it is sent, whether or not it was accepted.
                .finally(() => setSecret(""));
            }}
          >
            Enter it for the Bot
          </Button>
        </View>
      ) : null}
      <Pressable
        accessibilityLabel="Bot computer screen"
        accessibilityHint={driving ? "Tap to click here" : undefined}
        disabled={!driving || !frame}
        onLayout={(event) => setSize(event.nativeEvent.layout)}
        onPress={(event) => {
          if (!frame || !size.width) return;
          const scale = frame.width / size.width;
          void send("click", {
            x: Math.round(event.nativeEvent.locationX * scale),
            y: Math.round(event.nativeEvent.locationY * scale),
          });
        }}
        className={cn(
          "w-full items-center justify-center overflow-hidden rounded-lg border bg-fill",
          driving ? "border-2 border-success" : "border-border",
        )}
        // The frame's own shape, which a class can't say.
        style={{ aspectRatio: frame ? frame.width / frame.height : 16 / 10 }}
      >
        {frame ? (
          <Image
            source={{ uri: frame.uri }}
            resizeMode="contain"
            className="h-full w-full"
            // Drawn: a computer that counts confirmations sends the next frame now.
            onLoadEnd={live.shown}
          />
        ) : live.off ? (
          <Text tone="muted" className="px-4 text-center">
            The Bot's computer is off. It starts when the Bot next uses it, or
            when you take control.
          </Text>
        ) : (
          <Text tone="muted">Connecting to the screen…</Text>
        )}
      </Pressable>
      {driving ? (
        <View className="gap-3">
          <View className="flex-row items-end gap-2">
            <View className="flex-1">
              <TextField>
                <Input
                  accessibilityLabel="Type into the page"
                  placeholder="Type into the focused field"
                  autoCapitalize="none"
                  autoCorrect={false}
                  value={text}
                  onChangeText={setText}
                />
              </TextField>
            </View>
            <Button
              isDisabled={!text || Boolean(action.busy)}
              onPress={() => {
                void send("type", { text }).then((sent) => {
                  if (sent) setText("");
                });
              }}
            >
              Type
            </Button>
          </View>
          <View className="flex-row flex-wrap gap-2">
            {(["Enter", "Tab", "Backspace", "Escape"] as const).map((key) => (
              <Button
                key={key}
                size="sm"
                variant="secondary"
                isDisabled={Boolean(action.busy)}
                onPress={() => {
                  void send("key", { key });
                }}
              >
                {key}
              </Button>
            ))}
            <Button
              size="sm"
              variant="secondary"
              onPress={() => {
                void send("scroll", { deltaY: -500 });
              }}
            >
              Scroll up
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onPress={() => {
                void send("scroll", { deltaY: 500 });
              }}
            >
              Scroll down
            </Button>
          </View>
          <Button
            variant="secondary"
            isDisabled={wheel.inert}
            onPress={() =>
              wheel.press(() => {
                setWheelAt(Date.now());
                return action.run("release", async () => {
                  keepControl(
                    requestId,
                    await releaseComputerControl(ORGANIZATION_ID, botId, {
                      requestId,
                    }),
                  );
                });
              })
            }
          >
            Return control to the Bot
          </Button>
        </View>
      ) : (
        <Button
          isDisabled={wheel.inert || control?.transitioning}
          onPress={() =>
            wheel.press(() => {
              setWheelAt(Date.now());
              return take();
            })
          }
        >
          Take control
        </Button>
      )}
      {/* Stacked under the wheel's button, never crammed beside it: the words of both stay whole on a small phone. */}
      {liveStop ? (
        <Button
          variant="outline"
          accessibilityLabel="Stop the Bot"
          isDisabled={stopGate.inert || liveStop.stopping}
          onPress={() =>
            stopGate.press(() => {
              setStoppedAt(Date.now());
              liveStop.stop();
            })
          }
        >
          {liveStop.stopping ? "Stopping…" : "Stop"}
        </Button>
      ) : null}
    </ScrollScreen>
  );
}
