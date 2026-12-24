import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient } from "@tanstack/react-query";
import {
  openSignedOutPage,
  signOutMutationOptions,
} from "../src/lib/auth/mutations";
import { deploymentCapabilitiesQueryOptions } from "../src/lib/deployment/queries";
import { configureEmbed, resetEmbedForTests } from "../src/lib/embed/config";
import {
  EMBED_SESSION_PATH,
  EMBED_SIGNED_OUT,
  embeddedSignedOut,
  renewEmbedSession,
} from "../src/lib/embed/session";
import { waitUntil } from "../../tests/support/wait-until";

// The embedded address is worked out from the page's own origin, so the page has to have one.
beforeAll(() => GlobalRegistrator.register({ url: "https://app.example.com" }));
afterAll(() => GlobalRegistrator.unregister());

const realFetch = globalThis.fetch;
let addresses: string[];
let pagesOpened: string[];
let realAssign: typeof window.location.assign;

function answerWith(respond: () => Response | Promise<Response>) {
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      addresses.push(String(input));
      return respond();
    },
    {
      preconnect: realFetch.preconnect,
    },
  ) as typeof fetch;
}

/** A hosted OpenBot (`hostedSignIn`), whose sign-out goes on to the hosted one. */
function hostedClient() {
  const client = new QueryClient();
  client.setQueryData(deploymentCapabilitiesQueryOptions().queryKey, {
    hostedSignIn: true,
  } as never);
  return client;
}

function signOut(client = new QueryClient()) {
  const { mutationFn } = signOutMutationOptions(client);
  return (mutationFn as () => Promise<unknown>)();
}

function embed(onSignedOut: () => void) {
  configureEmbed({
    apiBaseUrl: "https://openbot.example.com",
    getAssertion: async () => "assertion",
    onSignedOut,
  });
}

beforeEach(() => {
  addresses = [];
  pagesOpened = [];
  realAssign = window.location.assign;
  window.location.assign = ((address: string) => {
    pagesOpened.push(address);
  }) as typeof window.location.assign;
  resetEmbedForTests();
  answerWith(() => Response.json({ success: true }));
});

afterEach(() => {
  window.location.assign = realAssign;
  globalThis.fetch = realFetch;
  resetEmbedForTests();
});

describe("telling the host app about a sign-out", () => {
  test("embedded, onSignedOut is called once after the sign-out", async () => {
    let calls = 0;
    embed(() => void calls++);
    await signOut();
    expect(calls).toBe(1);
  });

  test("not embedded, nothing is called and the sign-out still finishes", async () => {
    await expect(signOut()).resolves.toEqual({ leaving: false });
  });

  test("a failed sign-out does not call it", async () => {
    let calls = 0;
    embed(() => void calls++);
    answerWith(() => {
      throw new Error("offline");
    });
    await expect(signOut()).rejects.toThrow();
    expect(calls).toBe(0);
  });

  test("a throw from onSignedOut is ignored", async () => {
    embed(() => {
      throw new Error("host failed");
    });
    await expect(signOut()).resolves.toEqual({ leaving: false });
  });
});

describe("staying signed out inside the host's page", () => {
  test("embedded, the sign-out stays on the host's page and nothing renews afterwards", async () => {
    embed(() => undefined);
    await expect(signOut()).resolves.toEqual({ leaving: false });
    expect(embeddedSignedOut()).toBe(true);
    addresses = [];
    expect(await renewEmbedSession()).toMatchObject({
      code: EMBED_SIGNED_OUT,
    });
    expect(addresses.some((a) => a.endsWith(EMBED_SESSION_PATH))).toBe(false);
  });

  test("the host configuring the app again with a new getAssertion lets it renew", async () => {
    embed(() => undefined);
    await signOut();
    embed(() => undefined);
    expect(embeddedSignedOut()).toBe(false);
    expect(await renewEmbedSession()).toBe("ok");
  });

  test("a request refused while the sign-out is out does not sign the person back in", async () => {
    embed(() => undefined);
    let release = () => {};
    const outstanding = new Promise<void>((resolve) => {
      release = resolve;
    });
    answerWith(async () => {
      await outstanding;
      return Response.json({ success: true });
    });
    const signingOut = signOut();
    await waitUntil(
      () => addresses.some((a) => a.endsWith("/api/auth/sign-out")),
      "the sign-out sent",
      { every: 1 },
    );
    expect(await renewEmbedSession()).toMatchObject({
      code: EMBED_SIGNED_OUT,
    });
    release();
    await expect(signingOut).resolves.toEqual({ leaving: false });
    expect(addresses.some((a) => a.endsWith(EMBED_SESSION_PATH))).toBe(false);
  });

  test("a renewal already under way when the person signs out is ended again", async () => {
    embed(() => undefined);
    let releaseRenewal = () => {};
    const renewalHeld = new Promise<void>((resolve) => {
      releaseRenewal = resolve;
    });
    answerWith(async () => {
      if (addresses.at(-1)?.endsWith(EMBED_SESSION_PATH)) await renewalHeld;
      return Response.json({ success: true });
    });
    const renewal = renewEmbedSession();
    await waitUntil(
      () => addresses.some((a) => a.endsWith(EMBED_SESSION_PATH)),
      "the renewal sent",
      { every: 1 },
    );
    await expect(signOut()).resolves.toEqual({ leaving: false });
    releaseRenewal();
    expect(await renewal).toMatchObject({ code: EMBED_SIGNED_OUT });
    expect(embeddedSignedOut()).toBe(true);
    // Signed out twice: once by the person, once more for the session the renewal started.
    expect(
      addresses.filter((a) => a.endsWith("/api/auth/sign-out")),
    ).toHaveLength(2);
  });

  test("the host repeating the same configuration keeps the person signed out", async () => {
    const getAssertion = async () => "assertion";
    const same = () =>
      configureEmbed({
        apiBaseUrl: "https://openbot.example.com",
        getAssertion,
        onSignedOut: () => undefined,
      });
    same();
    await signOut();
    same();
    // The same server with a trailing slash is the same server.
    configureEmbed({
      apiBaseUrl: "https://openbot.example.com/",
      getAssertion,
    });
    expect(embeddedSignedOut()).toBe(true);
    addresses = [];
    expect(await renewEmbedSession()).toMatchObject({
      code: EMBED_SIGNED_OUT,
    });
    expect(addresses).toEqual([]);
  });

  test("the host configuring another server lets it renew", async () => {
    const getAssertion = async () => "assertion";
    configureEmbed({ apiBaseUrl: "https://openbot.example.com", getAssertion });
    await signOut();
    configureEmbed({ apiBaseUrl: "https://other.example.com", getAssertion });
    expect(embeddedSignedOut()).toBe(false);
  });

  test("a failed sign-out does not stop renewing", async () => {
    embed(() => undefined);
    answerWith(() => {
      throw new Error("offline");
    });
    await expect(signOut()).rejects.toThrow();
    expect(embeddedSignedOut()).toBe(false);
  });

  test("embedded, a hosted OpenBot's sign-out never sends the host's page away", async () => {
    embed(() => undefined);
    await expect(signOut(hostedClient())).resolves.toEqual({ leaving: false });
    expect(pagesOpened).toEqual([]);
  });

  test("not embedded, a hosted OpenBot's sign-out still goes on to the hosted one", async () => {
    await expect(signOut(hostedClient())).resolves.toEqual({ leaving: true });
    expect(pagesOpened).toHaveLength(1);
  });
});

describe("where the app goes after signing out", () => {
  function destination(): unknown {
    let went: unknown;
    void openSignedOutPage(((options: unknown) => {
      went = options;
      return Promise.resolve();
    }) as never);
    return went;
  }

  test("embedded, the page that says they are signed out, never the sign-in screen", () => {
    embed(() => undefined);
    expect(destination()).toEqual({
      to: "/embed-refused",
      search: { code: EMBED_SIGNED_OUT },
    });
  });

  test("not embedded, the sign-in screen", () => {
    expect(destination()).toEqual({ to: "/sign" });
  });
});
