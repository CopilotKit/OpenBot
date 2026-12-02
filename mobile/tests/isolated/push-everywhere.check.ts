/**
 * Push after the 1.2.7 waste audit (src/notifications.ts): the phone registers in every organization the person is in,
 * and again when they come to work in another one or the push token changes. The generated client and the mutator run
 * for real against a stand-in deployment; Expo's push library, the secure store and the device are the platform, so
 * they are stood in for with what a phone that has notifications on gives.
 */
import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import appConfig from "../../app.config";

/** Each device registration that reached the server: `organization device token`. */
const registered: string[] = [];
let organizations = ["org_work", "org_home"];
/** Organizations that refuse to register the phone (push turned off there). */
let refusing: string[] = [];

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/api/v2/people/me/organizations")
      return Response.json({
        organizations: organizations.map((id, index) => ({
          id,
          slug: id,
          name: id,
          role: "member",
          active: index === 0,
        })),
        canCreate: false,
        nextCursor: null,
      });
    const device =
      /^\/api\/v2\/organizations\/([^/]+)\/people\/me\/devices\/([^/]+)$/.exec(
        url.pathname,
      );
    if (device && request.method === "PUT") {
      const organization = device[1] as string;
      if (refusing.includes(organization))
        return Response.json(
          { detail: "Push is off here.", code: "FORBIDDEN" },
          {
            status: 403,
            headers: { "content-type": "application/problem+json" },
          },
        );
      const { token } = (await request.json()) as { token: string };
      registered.push(`${organization} ${device[2]} ${token}`);
      return Response.json({ id: device[2], token, platform: "android" });
    }
    return Response.json({ detail: "Not found." }, { status: 404 });
  },
});

let pushToken = "ExponentPushToken[first]";
let permission = "granted";
/** How many times the phone asked the person for permission. */
let askedPermission = 0;
const tokenListeners = new Set<() => void>();
const secure = new Map<string, string>([["openbot-device-id", "phone_1"]]);

mock.module("../../src/auth", () => ({
  serverUrl: `http://127.0.0.1:${server.port}`,
  authClient: {
    getAccessToken: async () => "oba_signed-in",
    refreshAfterRefusal: async () => null,
  },
  renewHostedSignIn: async () => {},
  organizationStore: {
    read: async () => null,
    write: async () => {},
    forget: async () => {},
  },
}));
mock.module("expo-crypto", () => ({ randomUUID: () => "phone_new" }));
mock.module("expo-constants", () => ({
  default: {
    expoConfig: {
      ...appConfig,
      extra: { ...appConfig.extra, eas: { projectId: "project_1" } },
    },
  },
}));
mock.module("expo-device", () => ({ isDevice: true }));
mock.module("react-native", () => ({ Platform: { OS: "android" } }));
mock.module("expo-secure-store", () => ({
  getItemAsync: async (key: string) => secure.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => {
    secure.set(key, value);
  },
  deleteItemAsync: async (key: string) => {
    secure.delete(key);
  },
}));
mock.module("expo-notifications", () => ({
  AndroidImportance: { HIGH: 4 },
  setNotificationChannelAsync: async () => {},
  getPermissionsAsync: async () => ({ status: permission }),
  requestPermissionsAsync: async () => {
    askedPermission++;
    return { status: permission };
  },
  getExpoPushTokenAsync: async () => ({ data: pushToken }),
  addPushTokenListener: (listener: () => void) => {
    tokenListeners.add(listener);
    return { remove: () => tokenListeners.delete(listener) };
  },
}));

const { setSignedInPerson, chooseOrganization } = await import("../../src/api");
const { keepPushRegistered, registerPush } = await import(
  "../../src/notifications"
);

/** Lets the registrations a listener started reach the server. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

beforeEach(() => {
  registered.length = 0;
  organizations = ["org_work", "org_home"];
  refusing = [];
  pushToken = "ExponentPushToken[first]";
  permission = "granted";
  askedPermission = 0;
  setSignedInPerson("ada");
});
afterAll(() => {
  server.stop(true);
});

test("turning notifications on registers the phone in every organization the person is in", async () => {
  expect(await registerPush()).toBe("phone_1");
  expect(registered.sort()).toEqual([
    "org_home phone_1 ExponentPushToken[first]",
    "org_work phone_1 ExponentPushToken[first]",
  ]);
});

test("an organization with push off doesn't keep the others from reaching the phone", async () => {
  refusing = ["org_home"];
  await registerPush();
  expect(registered).toEqual(["org_work phone_1 ExponentPushToken[first]"]);
});

test("signed in, the phone registers now, again when Expo changes its token, and again on moving organization; stopping ends it", async () => {
  const stop = keepPushRegistered();
  await settle();
  expect(registered.length).toBe(2);

  registered.length = 0;
  pushToken = "ExponentPushToken[second]";
  for (const listener of tokenListeners) listener();
  await settle();
  expect(registered.sort()).toEqual([
    "org_home phone_1 ExponentPushToken[second]",
    "org_work phone_1 ExponentPushToken[second]",
  ]);

  registered.length = 0;
  organizations = ["org_work", "org_home", "org_new"];
  await chooseOrganization("org_home");
  await settle();
  expect(registered.map((each) => each.split(" ")[0]).sort()).toContain(
    "org_new",
  );

  stop();
  expect(tokenListeners.size).toBe(0);
  registered.length = 0;
  for (const listener of tokenListeners) listener();
  await chooseOrganization("org_work");
  await settle();
  expect(registered).toEqual([]);
});

test("a phone the person didn't turn notifications on for is left alone, and never asked", async () => {
  permission = "undetermined";
  const stop = keepPushRegistered();
  await settle();
  stop();
  expect(registered).toEqual([]);
  expect(askedPermission).toBe(0);
});
