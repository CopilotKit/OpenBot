/**
 * Push after the 1.2.7 waste audit (src/notifications.ts): the phone registers in every organization the person is in,
 * and again when they come to work in another one or the push token changes. The generated client and the mutator run
 * for real against a stand-in deployment; Expo's push library, the secure store and the device are the platform, so
 * they are stood in for with what a phone that has notifications on gives.
 *
 * The stand-in for expo-notifications does what 58.1's does on a phone. Asking for the Expo push token without a device
 * token asks the phone for one (getDevicePushTokenAsync), and the phone then tells every push token listener the token
 * it gave, changed or not: iOS's PushTokenModule sends `onDevicePushToken` from `didRegister` each time, and Android's
 * calls `onNewToken` after every fetch. Build 7 asked again from inside its listener, which told the listener again:
 * about 10,000 registrations a minute, until the deployment's rate limit shut the phone out.
 */
import { afterAll, afterEach, beforeEach, expect, mock, test } from "bun:test";
import appConfig from "../../app.config";

/*
 * The clock and the random draw the phone waits by, in place before its code loads. They are the real ones until a test
 * stops the clock (`stopClock`): then no time passes for the phone but what the test moves on (`passes`), and a wait of
 * the phone's ends when the test reaches it, however slow the machine is.
 */
const realNow = Date.now;
const realRandom = Math.random;
const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;
/** The time the clock is stopped at; undefined while it runs. */
let stoppedAt: number | undefined;
/** How far a stopped clock was moved past the real one. Kept, so the phone's time never goes back. */
let ahead = 0;
/** What the phone draws; undefined for a real draw. */
let draw: number | undefined;
/** The waits the phone started while the clock was stopped. */
const waits = new Map<object, { due: number; over: () => void }>();
Date.now = () => stoppedAt ?? realNow() + ahead;
Math.random = () => draw ?? realRandom();
globalThis.setTimeout = ((over: () => void, ms = 0) => {
  if (stoppedAt === undefined) return realSetTimeout(over, ms);
  const wait = {};
  waits.set(wait, { due: stoppedAt + ms, over });
  return wait;
}) as typeof setTimeout;
globalThis.clearTimeout = ((wait: Timer | undefined) => {
  if (!wait || !waits.delete(wait)) realClearTimeout(wait);
}) as typeof clearTimeout;

function stopClock() {
  stoppedAt = Date.now();
}
function startClock() {
  if (stoppedAt !== undefined) ahead = stoppedAt - realNow();
  stoppedAt = undefined;
  draw = undefined;
  waits.clear();
}
/** Real time for whatever the phone sent to reach the server, with the phone's clock stopped. */
const sent = () => new Promise((resolve) => realSetTimeout(resolve, 50));
/** Moves the stopped clock on, ending each wait of the phone's that is due by then, in turn. */
async function passes(ms: number) {
  if (stoppedAt === undefined) throw new Error("The clock is running.");
  const until = stoppedAt + ms;
  for (;;) {
    const [next] = [...waits]
      .filter(([, wait]) => wait.due <= until)
      .sort(([, one], [, other]) => one.due - other.due);
    if (!next) break;
    waits.delete(next[0]);
    stoppedAt = Math.max(stoppedAt, next[1].due);
    next[1].over();
    await sent();
  }
  stoppedAt = until;
  await sent();
}

/** Each device registration that reached the server: `organization device token`. */
const registered: string[] = [];
/** Every registration the phone sent, answered or refused. */
let attempts = 0;
/** Registrations the server is answering at once, and the most it ever was. */
let inFlight = 0;
let mostInFlight = 0;
/** How long the server takes to answer a registration. */
let answerAfterMs = 0;
let organizations = ["org_work", "org_home"];
/** Organizations that refuse to register the phone (push turned off there). */
let refusing: string[] = [];
/** Registrations still to be refused as too many, as the deployment's rate limit does, and the Retry-After it sends. */
let rateLimited = 0;
let retryAfter: string | undefined;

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
      attempts++;
      inFlight++;
      mostInFlight = Math.max(mostInFlight, inFlight);
      try {
        if (answerAfterMs)
          await new Promise((resolve) => setTimeout(resolve, answerAfterMs));
        if (rateLimited > 0) {
          rateLimited--;
          // The rate limit's own page, not the API's problem.
          return new Response("<html>Too many requests</html>", {
            status: 429,
            headers: {
              "content-type": "text/html",
              ...(retryAfter ? { "retry-after": retryAfter } : {}),
            },
          });
        }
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
      } finally {
        inFlight--;
      }
    }
    return Response.json({ detail: "Not found." }, { status: 404 });
  },
});

type DevicePushToken = { type: "android"; data: string };
/** The token the phone's push service gives now. */
let deviceToken = "first";
/** How many times the phone was asked for its device token. */
let deviceTokenAsks = 0;
let permission = "granted";
/** How many times the phone asked the person for permission. */
let askedPermission = 0;
const tokenListeners = new Set<(token: DevicePushToken) => void>();
const secure = new Map<string, string>([["openbot-device-id", "phone_1"]]);

/** The phone's push service telling the app its token, as Expo's TokenEmitter hands it to every listener. */
function tellListeners(data: string) {
  for (const listener of [...tokenListeners])
    listener({ type: "android", data });
}
async function getDevicePushTokenAsync(): Promise<DevicePushToken> {
  deviceTokenAsks++;
  const data = deviceToken;
  // Told to every listener as well as answered, every time, whether the token changed or not: a native event, so it
  // comes on a later turn of the event loop.
  realSetTimeout(() => tellListeners(data), 0);
  return { type: "android", data };
}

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
// The OpenBot the app was built for (src/chosen-server.ts): nobody chose another.
mock.module("../../src/chosen-server", () => ({ chosenUrl: null }));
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
  getDevicePushTokenAsync,
  // As 58.1's: the device token it is given, else the phone's, asked for (which tells every listener).
  getExpoPushTokenAsync: async (
    options: { devicePushToken?: DevicePushToken } = {},
  ) => {
    const device = options.devicePushToken ?? (await getDevicePushTokenAsync());
    return { type: "expo", data: `ExponentPushToken[${device.data}]` };
  },
  addPushTokenListener: (listener: (token: DevicePushToken) => void) => {
    tokenListeners.add(listener);
    return { remove: () => tokenListeners.delete(listener) };
  },
}));

const { setSignedInPerson, chooseOrganization, rereadOrganizations } =
  await import("../../src/api");
const { keepPushRegistered, registerPush } = await import(
  "../../src/notifications"
);

/** Lets the registrations a listener started reach the server. */
const settle = (ms = 100) => new Promise((resolve) => setTimeout(resolve, ms));

/** What the last test started, stopped after it, so a test that fails leaves nothing running into the next. */
let running: (() => void) | undefined;
function keep() {
  running = keepPushRegistered();
  return running;
}

beforeEach(async () => {
  registered.length = 0;
  attempts = 0;
  inFlight = 0;
  mostInFlight = 0;
  answerAfterMs = 0;
  organizations = ["org_work", "org_home"];
  refusing = [];
  rateLimited = 0;
  retryAfter = undefined;
  deviceToken = "first";
  deviceTokenAsks = 0;
  permission = "granted";
  askedPermission = 0;
  setSignedInPerson("ada");
  // The phone reads the person's organizations once for a sign-in: read again, so a test's own list is the one used.
  // A test refused as too many leaves the phone waiting (src/api/hold.ts): the next starts once the wait is over.
  for (;;) {
    try {
      await rereadOrganizations();
      break;
    } catch {
      await settle(100);
    }
  }
  attempts = 0;
});
afterEach(() => {
  running?.();
  running = undefined;
  startClock();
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

test("signed in, the phone registers once in each organization, though Expo tells the app the token it just asked for", async () => {
  keep();
  await settle(300);
  // Build 7 registered again on every telling: thousands here, not two.
  expect(registered.sort()).toEqual([
    "org_home phone_1 ExponentPushToken[first]",
    "org_work phone_1 ExponentPushToken[first]",
  ]);
  expect(deviceTokenAsks).toBe(1);
});

test("signed in, the phone registers now, again when Expo changes its token, and again on moving organization; stopping ends it", async () => {
  const stop = keep();
  await settle();
  expect(registered.length).toBe(2);

  registered.length = 0;
  deviceToken = "second";
  tellListeners("second");
  await settle();
  expect(registered.sort()).toEqual([
    "org_home phone_1 ExponentPushToken[second]",
    "org_work phone_1 ExponentPushToken[second]",
  ]);
  // Registered with the token Expo handed over, never asking the phone again (which would tell the listener again).
  expect(deviceTokenAsks).toBe(1);

  // Told the same token again, there is nothing new to register.
  registered.length = 0;
  tellListeners("second");
  await settle();
  expect(registered).toEqual([]);

  organizations = ["org_work", "org_home", "org_new"];
  await chooseOrganization("org_home");
  await settle();
  expect(registered.map((each) => each.split(" ")[0]).sort()).toContain(
    "org_new",
  );
  expect(deviceTokenAsks).toBe(1);

  stop();
  expect(tokenListeners.size).toBe(0);
  registered.length = 0;
  tellListeners("third");
  await chooseOrganization("org_work");
  await settle();
  expect(registered).toEqual([]);
});

test("one registration runs at a time: whatever comes during it makes one more, with the newest token", async () => {
  answerAfterMs = 40;
  keep();
  await settle(20);
  // Ten changes of token and a move, all while the first registration is still going.
  for (let each = 1; each <= 10; each++) {
    deviceToken = `token_${each}`;
    tellListeners(deviceToken);
  }
  await chooseOrganization("org_home");
  await settle(600);
  expect(mostInFlight).toBe(1);
  expect(registered.sort()).toEqual([
    "org_home phone_1 ExponentPushToken[first]",
    "org_home phone_1 ExponentPushToken[token_10]",
    "org_work phone_1 ExponentPushToken[first]",
    "org_work phone_1 ExponentPushToken[token_10]",
  ]);
});

/** Waits, in real time, until this many registrations were sent, answered or refused. */
async function untilAttempts(count: number) {
  while (attempts < count) await sent();
}

test("refused as too many, the phone waits out Retry-After before it registers again", async () => {
  rateLimited = 1;
  retryAfter = "1";
  stopClock();
  keep();
  await untilAttempts(1);
  await passes(200);
  // Refused once, and the other organizations aren't tried: the limit is on the phone, not on the organization.
  expect(attempts).toBe(1);
  expect(registered).toEqual([]);

  // A new token while it waits is kept for later, not sent now.
  deviceToken = "second";
  tellListeners("second");
  await passes(799);
  expect(attempts).toBe(1);

  await passes(1);
  await untilAttempts(3);
  await sent();
  expect(registered.sort()).toEqual([
    "org_home phone_1 ExponentPushToken[second]",
    "org_work phone_1 ExponentPushToken[second]",
  ]);
  expect(attempts).toBe(3);
});

/*
 * With no Retry-After two waits are drawn at random, and the phone registers again after the longer: every request's,
 * half a second to a second (src/api/hold.ts), and push's own, nothing to 30 seconds (src/notifications.ts). Read on the
 * real clock a second after the refusal, this failed whenever push drew under a second, about one run in thirty.
 */
test.each([
  { drawn: "shortest", at: 0, held: 500, registersAfter: 500 },
  { drawn: "longest", at: 1 - 1e-9, held: 1_000, registersAfter: 30_000 },
])(
  "refused as too many with no Retry-After, the phone still waits before it registers again: the $drawn wait",
  async ({ at, held, registersAfter }) => {
    draw = at;
    rateLimited = 1;
    stopClock();
    keep();
    await untilAttempts(1);
    await sent();
    tellListeners("second");
    await passes(held - 1);
    // While the phone waits out the refusal, even the pick of another organization isn't sent (src/api/hold.ts).
    await expect(chooseOrganization("org_home")).rejects.toMatchObject({
      status: 429,
    });
    await passes(registersAfter - held);
    expect(attempts).toBe(1);
    expect(registered).toEqual([]);

    // The wait over, it registers by itself.
    await passes(1);
    await untilAttempts(3);
    expect(attempts).toBe(3);
  },
);

test("a phone the person didn't turn notifications on for is left alone, and never asked", async () => {
  permission = "undetermined";
  keep();
  await settle();
  expect(registered).toEqual([]);
  expect(askedPermission).toBe(0);
});
