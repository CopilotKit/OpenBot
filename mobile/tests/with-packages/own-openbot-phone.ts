/**
 * One start of the app on a phone, for own-openbot.check.ts: a process of its own, as the app is, because the OpenBot
 * it talks to is read once as it starts. The phone's secure store is a file, so it outlives the start. Prints what it
 * found, and what it asked of the phone, as JSON.
 *
 * `bun own-openbot-phone.ts <store file> <offline|online> <step> [address]`
 */
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import appConfig from "../../app.config";

const [file, network, step, address = ""] = process.argv.slice(2) as [
  string,
  string,
  string,
  string?,
];
const secure: Record<string, string> = existsSync(file)
  ? JSON.parse(readFileSync(file, "utf8"))
  : {};
const save = () => writeFileSync(file, JSON.stringify(secure));
/** What the app asked of the phone, in order. */
const asked: string[] = [];

const stand = (name: string, exports: Record<string, unknown>) =>
  Bun.plugin({
    name,
    setup(build) {
      build.module(name, () => ({ exports, loader: "object" }));
    },
  });
stand("expo-secure-store", {
  AFTER_FIRST_UNLOCK: 0,
  getItem: (key: string) => secure[key] ?? null,
  getItemAsync: async (key: string) => secure[key] ?? null,
  setItemAsync: async (key: string, value: string) => {
    secure[key] = value;
    save();
  },
  deleteItemAsync: async (key: string) => {
    delete secure[key];
    save();
  },
});
stand("expo-crypto", {
  getRandomBytes: (size: number) => new Uint8Array(randomBytes(size)),
  digestStringAsync: async (_algorithm: string, value: string) =>
    createHash("sha256").update(value).digest("base64"),
  CryptoDigestAlgorithm: { SHA256: "SHA-256" },
  CryptoEncoding: { BASE64: "base64" },
  randomUUID: () => crypto.randomUUID(),
});
stand("expo-web-browser", {
  openAuthSessionAsync: async (opened: string) => {
    asked.push(`browser ${new URL(opened).origin}`);
    // The person says yes wherever the page leads, as a browser follows it, until it comes back to the app.
    let at = opened;
    while (!at.startsWith("openbotmobile:")) {
      const page = await fetch(at, { redirect: "manual" });
      const next = page.headers.get("location");
      if (!next) return { type: "dismiss" };
      at = new URL(next, at).href;
    }
    return { type: "success", url: at };
  },
});
stand("react-native", { Platform: { OS: "ios" } });
stand("expo-constants", { default: { expoConfig: appConfig } });
stand("expo-device", { isDevice: true });
stand("expo-network", {
  getNetworkStateAsync: async () => ({ isConnected: network !== "offline" }),
});
stand("expo-file-system", {
  Directory: class {},
  Paths: {
    cache: {
      list: () => {
        asked.push("cleared kept answers");
        return [];
      },
    },
  },
});
stand("expo-notifications", {
  getPermissionsAsync: async () => ({ status: "granted" }),
  dismissAllNotificationsAsync: async () => {
    asked.push("dismissed notifications");
  },
  clearLastNotificationResponse: () => {
    asked.push("forgot the tapped notification");
  },
  unregisterForNotificationsAsync: async () => {
    asked.push("let the push token go");
  },
});
stand("expo", {
  reloadAppAsync: async () => {
    asked.push("started over");
  },
});
(globalThis as { __DEV__?: boolean }).__DEV__ = true;

const { serverUrl } = await import("../../src/chosen-server");
let error: string | undefined;
let turnedOn: boolean | undefined;
try {
  if (step === "sign-in") {
    const { signIn } = await import("../../src/auth");
    await signIn();
  } else if (step === "connect") {
    const { moveToServerAt } = await import("../../src/change-server");
    await moveToServerAt(address);
  } else if (step === "back") {
    const { moveToBuiltForServer } = await import("../../src/change-server");
    await moveToBuiltForServer();
  } else if (step === "push") {
    const { pushTurnedOn } = await import("../../src/notifications");
    turnedOn = await pushTurnedOn();
  }
} catch (failure) {
  error = failure instanceof Error ? failure.message : String(failure);
}
console.log(JSON.stringify({ serverUrl, asked, error, turnedOn }));
process.exit(0);
