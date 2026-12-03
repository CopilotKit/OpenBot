/**
 * The security floor's notice: when this build is below the floor, one screen covers the whole app,
 * headers included, and nothing behind it can be used until the app is updated.
 *
 * OpenBot Mobile has no updater of its own; a person updates it from their app store and comes back.
 * "Check again" reads the floor once more, so a floor corrected after it was published lifts the
 * notice without a restart.
 *
 * The app opens on the floor kept from last time and reads the published one behind it. Read again
 * at launch, when the app comes back to the front and the last read is 15 minutes old
 * (./kept-checks.ts), and every six hours while it stays open. The decision itself is in
 * security-floor-check.ts.
 */
import Constants from "expo-constants";
import * as SecureStore from "expo-secure-store";
import { Button } from "heroui-native/button";
import {
  type ComponentType,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { ActivityIndicator, AppState, View } from "react-native";
import { useCSSVariable } from "uniwind";
import { serverUrl } from "./auth";
import { Text } from "./components";
import { recheckDue } from "./kept-checks";
import { useLaunchSettled } from "./launch";
import {
  type FloorStore,
  SECURITY_FLOOR_HEADING,
  SECURITY_FLOOR_LINE,
} from "./security-floor";
import {
  type FloorCheck,
  type FloorDecision,
  heldFloorDecision,
  refreshedFloorDecision,
} from "./security-floor-check";

/** How often an open app reads the floor again. */
const EVERY_MS = 6 * 60 * 60 * 1000;

/** How long the kept floor may hold the first frame. A slow device decides nothing. */
const HELD_WAIT_MS = 2_000;

/** The signed floor as it was published, kept on this phone. */
const KEY = "openbot-security-floor";
const store: FloorStore = {
  read: () => SecureStore.getItemAsync(KEY),
  write: (text) => SecureStore.setItemAsync(KEY, text),
};

/** The OpenBot release this app was built from (app.config.ts sets it from the repository's version). */
const built = (Constants.expoConfig?.extra as { openbotRelease?: unknown })
  ?.openbotRelease;
const release = typeof built === "string" ? built : undefined;

const place: FloorCheck = { origin: serverUrl, release, store };

/**
 * The floor's decision for this build: "starting" for the moment the kept floor is read, then the
 * kept floor's decision, then the published one's.
 */
export function useSecurityFloor() {
  const [decision, setDecision] = useState<FloorDecision | "starting">(
    "starting",
  );
  const [checking, setChecking] = useState(false);
  const running = useRef<Promise<void> | null>(null);
  const lastAt = useRef(0);
  const check = useCallback(() => {
    running.current ??= (async () => {
      lastAt.current = Date.now();
      setChecking(true);
      try {
        setDecision(await refreshedFloorDecision(place));
      } finally {
        setChecking(false);
        running.current = null;
      }
    })();
    return running.current;
  }, []);
  useEffect(() => {
    let live = true;
    const waited = setTimeout(
      () =>
        setDecision((now) => (now === "starting" ? { blocked: false } : now)),
      HELD_WAIT_MS,
    );
    void heldFloorDecision(place).then((held) => {
      clearTimeout(waited);
      // A check that finished first read the kept floor too, and anything newer.
      if (live) setDecision((now) => (now === "starting" ? held : now));
      void check();
    });
    const every = setInterval(() => void check(), EVERY_MS);
    const front = AppState.addEventListener("change", (state) => {
      if (state === "active" && recheckDue(lastAt.current, Date.now()))
        void check();
    });
    return () => {
      live = false;
      clearTimeout(waited);
      clearInterval(every);
      front.remove();
    };
  }, [check]);
  return { decision, checking, check };
}

export function SecurityFloorGate({
  decision,
  checking,
  onCheck,
}: {
  decision: FloorDecision | "starting";
  checking: boolean;
  onCheck: () => void;
}) {
  const muted = useCSSVariable("--color-muted") as string | undefined;
  if (decision !== "starting" && !decision.blocked) return null;
  return (
    <View
      className="absolute inset-0 items-center justify-center bg-background px-6"
      accessibilityViewIsModal
    >
      {decision !== "starting" && (
        <View className="w-full max-w-[480px] gap-3">
          <Text variant="title">{SECURITY_FLOOR_HEADING}</Text>
          <Text>{SECURITY_FLOOR_LINE}</Text>
          <View className="mt-2 min-h-10 items-start justify-center">
            {checking ? (
              <ActivityIndicator color={muted} accessibilityLabel="Checking" />
            ) : (
              <Button onPress={onCheck}>Check again</Button>
            )}
          </View>
        </View>
      )}
    </View>
  );
}

/** The root layout, with the floor's notice over it whenever this build is below the floor. */
export function withSecurityFloor(Layout: ComponentType) {
  return function SecurityFloorLayout() {
    const { decision, checking, check } = useSecurityFloor();
    // The launch cover waits for the floor's first decision, and fades onto the notice when it stops the app.
    useLaunchSettled(
      "floor",
      decision !== "starting",
      decision !== "starting" && decision.blocked,
    );
    return (
      <View className="flex-1">
        <Layout />
        <SecurityFloorGate
          decision={decision}
          checking={checking}
          onCheck={() => void check()}
        />
      </View>
    );
  };
}
