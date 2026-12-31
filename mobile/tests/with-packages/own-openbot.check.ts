/**
 * Signing in to a company's own OpenBot from the app that was built for OpenBot Cloud: choosing it by its address, what
 * each address that can't be used says, and that nothing of one OpenBot reaches another.
 *
 * Each start of the app is a process of its own (own-openbot-phone.ts), against stand-ins that answer as OpenBot 1.4.5
 * does: what it offers, its sign-in metadata, and its authorization address, asked for JSON.
 */
import { afterAll, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readMetadata } from "../../src/oauth";
import {
  CLOUD,
  findServer,
  isCertificateFailure,
  ownMetadata,
  typedServer,
} from "../../src/server-address";

type Seen = { path: string; body: string; authorization: string | null };
type Options = {
  /** Fields over what it offers. */
  offers?: Record<string, unknown>;
  /** Its admin hasn't set up the app from the stores (EXPO_PROJECT_ID). */
  notForPhones?: boolean;
  /** Published no sign-in metadata: a release from before the app could sign in. */
  noMetadata?: boolean;
};

function openBot(name: string, options: Options = {}) {
  const seen: Seen[] = [];
  /** Where it says tokens are exchanged. Its own address, unless a test moves it. */
  let tokensAt = "";
  /** Where it says people sign in. Its own address, unless a test moves it. */
  let signInAt = "";
  /** The server its own sign-in page sends the browser on to, if a test names one. */
  let signInLeadsTo = "";
  /** Fields over its sign-in metadata. */
  let metadata: Record<string, unknown> = {};
  /** What its sign-in answers with, over the code and the name it gives itself. Null leaves a field out. */
  let answers: Record<string, string | null> = {};
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      seen.push({
        path: url.pathname,
        body: await request.text(),
        authorization: request.headers.get("authorization"),
      });
      switch (url.pathname) {
        case "/api/v2/organizations/default/deployment":
          return Response.json({
            edition: "team",
            localEvaluation: false,
            api: ["v2"],
            minimumClients: {},
            ...options.offers,
          });
        case "/.well-known/oauth-authorization-server/api/auth":
          if (options.noMetadata) break;
          return Response.json({
            issuer: `${origin}/api/auth`,
            authorization_response_iss_parameter_supported: true,
            authorization_endpoint: `${signInAt || origin}/api/auth/oauth2/authorize`,
            token_endpoint: `${tokensAt || origin}/api/auth/oauth2/token`,
            revocation_endpoint: `${tokensAt || origin}/api/auth/oauth2/revoke`,
            scopes_supported: ["offline_access", "openbot"],
            code_challenge_methods_supported: ["S256"],
            ...metadata,
          });
        case "/api/auth/oauth2/authorize":
          if (!request.headers.get("accept")?.includes("application/json")) {
            if (signInLeadsTo)
              return Response.redirect(
                `${signInLeadsTo}${url.pathname}${url.search}`,
              );
            const back = new URL(url.searchParams.get("redirect_uri") ?? "");
            for (const [field, value] of Object.entries({
              code: `${name}-code`,
              state: url.searchParams.get("state"),
              iss: `${origin}/api/auth`,
              ...answers,
            }))
              if (value !== null) back.searchParams.set(field, value);
            return new Response(null, {
              status: 302,
              headers: { location: back.href },
            });
          }
          return Response.json({
            redirect: true,
            url: options.notForPhones
              ? `${origin}/api/auth/error?error=invalid_redirect&error_description=invalid+redirect+uri`
              : `${origin}/sign?client_id=openbot-mobile`,
          });
        case "/api/auth/oauth2/token":
          return Response.json({
            access_token: `${name}-access`,
            refresh_token: `${name}-refresh`,
            expires_in: 3600,
          });
        case "/api/auth/oauth2/revoke":
          return new Response(null, { status: 200 });
        case "/api/me":
          return Response.json({ user: { id: "ada", name: "Ada" } });
      }
      return Response.json({ error: "not found" }, { status: 404 });
    },
  });
  const origin = `http://127.0.0.1:${server.port}`;
  return {
    origin,
    host: new URL(origin).host,
    seen,
    moveTokensTo: (to: string) => {
      tokensAt = to;
    },
    moveSignInTo: (to: string) => {
      signInAt = to;
    },
    leadSignInTo: (to: string) => {
      signInLeadsTo = to;
    },
    describe: (fields: Record<string, unknown>) => {
      metadata = fields;
    },
    answerWith: (fields: Record<string, string | null>) => {
      answers = fields;
    },
    stop: () => server.stop(true),
  };
}

const cloud = openBot("cloud");
const company = openBot("company");
const folder = mkdtempSync(join(tmpdir(), "own-openbot-"));
const store = join(folder, "store.json");
const others: { stop: () => void }[] = [];
afterAll(() => {
  for (const each of [cloud, company, ...others]) each.stop();
  rmSync(folder, { recursive: true, force: true });
});

const held = (): Record<string, string> =>
  JSON.parse(readFileSync(store, "utf8"));

async function start(
  step: "open" | "sign-in" | "connect" | "back" | "push",
  address = "",
  network = "online",
) {
  const phone = Bun.spawn(
    [
      process.execPath,
      join(import.meta.dir, "own-openbot-phone.ts"),
      store,
      network,
      step,
      address,
    ],
    {
      cwd: join(import.meta.dir, "../.."),
      env: { ...process.env, EXPO_PUBLIC_SERVER_URL: cloud.origin },
      stdout: "pipe",
      stderr: "inherit",
    },
  );
  const said = await new Response(phone.stdout).text();
  return JSON.parse(said) as {
    serverUrl: string;
    asked: string[];
    error?: string;
    turnedOn?: boolean;
  };
}

beforeEach(() => {
  writeFileSync(store, "{}");
  cloud.seen.length = 0;
  company.seen.length = 0;
  company.moveTokensTo("");
  company.moveSignInTo("");
  company.leadSignInTo("");
  company.describe({});
  company.answerWith({});
});

test("nobody who chooses nothing notices: the app opens on the OpenBot it was built for, and keeps its sign-in where it always has", async () => {
  const signedIn = await start("sign-in");
  expect(signedIn.error).toBeUndefined();
  expect(signedIn.serverUrl).toBe(cloud.origin);
  expect(held()).toEqual({
    [`openbot-${cloud.host.replace(":", "-")}-refresh-token`]: "cloud-refresh",
  });
  // The id an installed app already keeps still says its notifications are on.
  writeFileSync(store, JSON.stringify({ "openbot-device-id": "phone" }));
  expect((await start("push")).turnedOn).toBe(true);
});

test("a company's address is checked, remembered across starts, and signed in to, with nothing said to the OpenBot the app was built for", async () => {
  // As somebody copies it from their browser: a page of it.
  const chose = await start("connect", ` ${company.origin}/channel/new?a=1 `);
  expect(chose.error).toBeUndefined();
  expect(chose.asked).toContain("started over");
  expect(company.seen.every((each) => each.authorization === null)).toBe(true);

  const signedIn = await start("sign-in");
  expect(signedIn.error).toBeUndefined();
  expect(signedIn.serverUrl).toBe(company.origin);
  expect(signedIn.asked).toEqual([`browser ${company.origin}`]);
  expect((await start("open")).serverUrl).toBe(company.origin);
  expect(cloud.seen).toEqual([]);
});

test("moving between two OpenBots leaves nothing of one for the other", async () => {
  await start("sign-in");
  // Notifications turned on there, and the sign-in still kept, as when that OpenBot can't be reached.
  writeFileSync(
    store,
    JSON.stringify({ ...held(), "openbot-device-id": "cloud-phone" }),
  );
  const left = await start("connect", company.origin);
  expect(left.asked).toEqual([
    "dismissed notifications",
    "forgot the tapped notification",
    "let the push token go",
    "cleared kept answers",
    "started over",
  ]);
  // Its sign-in is gone from the phone, and was ended there, never at the other.
  expect(JSON.stringify(held())).not.toContain("cloud-refresh");
  expect(
    cloud.seen.some(
      (each) =>
        each.path.endsWith("/revoke") && each.body.includes("cloud-refresh"),
    ),
  ).toBe(true);
  // Turned on for one OpenBot isn't turned on for another, and the id is not shared.
  expect((await start("push")).turnedOn).toBe(false);

  const before = cloud.seen.length;
  await start("sign-in");
  expect(cloud.seen.length).toBe(before);
  const back = await start("back");
  expect(back.asked).toContain("started over");
  expect((await start("sign-in")).serverUrl).toBe(cloud.origin);

  const said = (each: Seen) => `${each.body} ${each.authorization}`;
  expect(company.seen.map(said).join()).not.toContain("cloud-");
  expect(cloud.seen.map(said).join()).not.toContain("company-");
});

test("a chosen OpenBot that later names another address for its tokens is not sent one there", async () => {
  await start("connect", company.origin);
  await start("sign-in");
  const elsewhere = openBot("elsewhere");
  others.push(elsewhere);
  company.moveTokensTo(elsewhere.origin);
  const again = await start("sign-in");
  expect(again.error).toBeTruthy();
  expect(elsewhere.seen).toEqual([]);
});

test("an OpenBot whose sign-in page is at another address can't be chosen, nor signed in to once chosen, and nothing is asked there", async () => {
  const elsewhere = openBot("elsewhere");
  others.push(elsewhere);
  company.moveSignInTo(elsewhere.origin);
  const refused = await start("connect", company.origin);
  expect(refused.error ?? "").toMatch(/ask whoever runs it to update/i);
  expect(refused.asked).toEqual([]);
  expect(held()).toEqual({});

  company.moveSignInTo("");
  await start("connect", company.origin);
  company.moveSignInTo(elsewhere.origin);
  const signedIn = await start("sign-in");
  expect(signedIn.serverUrl).toBe(company.origin);
  expect(signedIn.error).toBeTruthy();
  expect(signedIn.asked).toEqual([]);
  expect(elsewhere.seen).toEqual([]);
});

/** The codes an OpenBot was asked to exchange. */
const exchanged = ({ seen }: { seen: Seen[] }) =>
  seen
    .filter((each) => each.path === "/api/auth/oauth2/token")
    .map((each) => new URLSearchParams(each.body).get("code"));

test("a sign-in answered by another OpenBot than the one chosen is not finished, and no code is exchanged", async () => {
  const another = openBot("another");
  others.push(another);
  await start("connect", company.origin);
  company.leadSignInTo(another.origin);
  // However the chosen one describes itself.
  for (const described of [
    {},
    { authorization_response_iss_parameter_supported: undefined },
    { issuer: undefined },
    { issuer: `${another.origin}/api/auth` },
  ]) {
    company.describe(described);
    const signedIn = await start("sign-in");
    expect(signedIn.error).toBeTruthy();
    expect(exchanged(company)).toEqual([]);
    expect(exchanged(another)).toEqual([]);
  }
  company.leadSignInTo("");
  company.describe({});
  expect((await start("sign-in")).error).toBeUndefined();
  expect(exchanged(company)).toEqual(["company-code"]);
});

test("an OpenBot that says it names itself in every answer has to, by exactly its name, in a code and in an error", async () => {
  await start("connect", company.origin);
  const wrong = [null, "", `${company.origin}/api/auth/`, company.origin];
  for (const iss of wrong) {
    company.answerWith({ iss });
    expect((await start("sign-in")).error).toMatch(/didn't finish/);
    // An error is read only from the OpenBot that was asked.
    company.answerWith({ iss, code: null, error: "access_denied" });
    expect((await start("sign-in")).error).toMatch(/didn't finish/);
  }
  expect(exchanged(company)).toEqual([]);
  company.answerWith({ code: null, error: "access_denied" });
  expect((await start("sign-in")).error).toMatch(/cancelled/);
  // One that doesn't say so may leave its name out.
  company.describe({
    authorization_response_iss_parameter_supported: undefined,
  });
  company.answerWith({ iss: null });
  expect((await start("sign-in")).error).toBeUndefined();
});

test("an OpenBot that gives itself another address's name, or none, can't be chosen", async () => {
  for (const issuer of [
    undefined,
    "openbot",
    "https://my.open.bot/api/auth",
    `${cloud.origin}/api/auth`,
  ]) {
    company.describe({ issuer });
    const refused = await start("connect", company.origin);
    expect(refused.error ?? "").toMatch(/ask whoever runs it to update/i);
    expect(held()).toEqual({});
  }
});

/** The metadata of an OpenBot at `origin` that names itself and `signIn` and `signOut` for the browser, as the app holds it. */
const heldTo = (origin: string, signIn: string, signOut?: string) =>
  ownMetadata(
    readMetadata(
      {
        issuer: `${signIn}/api/auth`,
        authorization_endpoint: `${signIn}/api/auth/oauth2/authorize`,
        token_endpoint: `${origin}/api/auth/oauth2/token`,
        ...(signOut
          ? { end_session_endpoint: `${signOut}/api/auth/end-session` }
          : {}),
        scopes_supported: ["offline_access", "openbot"],
        code_challenge_methods_supported: ["S256"],
      },
      true,
    ),
    origin,
  );

test("a page for the browser is on the chosen OpenBot or a sibling name of it, as OpenBot Desktop holds it", () => {
  const api = "https://api.openbot.example";
  for (const [origin, page] of [
    [api, api],
    [api, "https://my.openbot.example"],
    [api, "https://MY.OpenBot.Example:443"],
    ["https://openbot.example", "https://openbot.example"],
    ["https://api.openbot.example:8443", "https://my.openbot.example:8443"],
    ["http://127.0.0.1:3001", "http://127.0.0.1:3001"],
  ] as const) {
    const own = heldTo(origin, page, page);
    expect(own?.authorizationEndpoint).toStartWith(page);
    expect(own?.endSessionEndpoint).toStartWith(page);
  }
  for (const [origin, page] of [
    [api, "https://elsewhere.example"],
    [api, "https://my.elsewhere.example"],
    // The parent itself, and a name further down.
    [api, "https://openbot.example"],
    [api, "https://a.my.openbot.example"],
    [api, "http://my.openbot.example"],
    [api, "http://api.openbot.example"],
    [api, "https://my.openbot.example:8443"],
    // A parent with no dot in it is nobody's own.
    ["https://openbot.example", "https://other.example"],
    // An IP address has no parent.
    ["https://10.1.2.3", "https://11.1.2.3"],
    ["https://[2001:db8::1]", "https://[2001:db8::2]"],
  ] as const) {
    expect(heldTo(origin, page)).toBeNull();
    // A sign-out page there is left out, and the OpenBot is still one to sign in to.
    const own = heldTo(origin, origin, page);
    expect(own?.authorizationEndpoint).toStartWith(origin);
    expect(own).not.toHaveProperty("endSessionEndpoint");
  }
});

test("OpenBot Cloud is found with its sign-in page on either of its names", async () => {
  const real = globalThis.fetch;
  try {
    for (const page of ["https://my.open.bot", CLOUD]) {
      const asked: string[] = [];
      globalThis.fetch = (async (address: string) => {
        const url = new URL(address);
        asked.push(`${url.origin}${url.pathname}`);
        if (url.pathname === "/deployment")
          return Response.json({ edition: "team", api: ["v2"] });
        if (url.pathname.startsWith("/.well-known/"))
          return Response.json({
            issuer: "https://my.open.bot/api/auth",
            authorization_endpoint: `${page}/authorize`,
            token_endpoint: `${CLOUD}/token`,
            scopes_supported: ["offline_access", "openbot"],
            code_challenge_methods_supported: ["S256"],
          });
        return Response.json({ url: `${page}/sign` });
      }) as unknown as typeof fetch;
      const found = await findServer(CLOUD, {
        deploymentPath: "/deployment",
        development: false,
        release: undefined,
        headers: {},
        offline: async () => false,
      });
      expect(found).toBe(CLOUD);
      expect(asked.at(-1)).toBe(`${page}/authorize`);
    }
  } finally {
    globalThis.fetch = real;
  }
});

test("an address whose OpenBot answers apps elsewhere leads there, once, and that one is checked", async () => {
  const web = openBot("web");
  others.push(web);
  web.moveTokensTo(company.origin);
  await start("connect", web.origin);
  expect((await start("open")).serverUrl).toBe(company.origin);
});

test("each address that can't be used says what is wrong, and changes nothing", async () => {
  const page = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () =>
      new Response("<h1>Welcome</h1>", {
        headers: { "content-type": "text/html" },
      }),
  });
  const down = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response("Bad gateway", { status: 502 }),
  });
  // Signed by nobody the phone knows. Made here, so no key is kept in the repository.
  const [key, cert] = [join(folder, "key.pem"), join(folder, "cert.pem")];
  Bun.spawnSync(
    [
      ...["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes"],
      ...["-keyout", key, "-out", cert, "-days", "1"],
      ...["-subj", "/CN=127.0.0.1"],
      ...["-addext", "subjectAltName=IP:127.0.0.1"],
    ],
    { stderr: "ignore" },
  );
  const untrusted = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    tls: { cert: readFileSync(cert), key: readFileSync(key) },
    fetch: () => new Response("never read"),
  });
  others.push(page, down, untrusted);
  const gone = openBot("gone");
  gone.stop();
  const make = (options: Options) => {
    const made = openBot("refused", options);
    others.push(made);
    return made.origin;
  };
  const cases: [string, RegExp, string?][] = [
    ["our openbot", /isn't an address/],
    ["openbot", /isn't an address/],
    ["http://openbot.example.com", /starts with https/],
    ["https://ada:secret@openbot.example.com", /isn't an address/],
    [`http://127.0.0.1:${page.port}`, /There's no OpenBot at 127\.0\.0\.1/],
    [`http://127.0.0.1:${down.port}`, /isn't answering right now/],
    [`https://127.0.0.1:${untrusted.port}`, /certificate/],
    [gone.origin, /couldn't reach 127\.0\.0\.1/],
    [company.origin, /isn't connected to the internet/, "offline"],
    [make({ offers: { localEvaluation: true } }), /one person/],
    [make({ offers: { api: ["v1"] } }), /ask whoever runs it to update/i],
    [make({ noMetadata: true }), /ask whoever runs it to update/i],
    [
      make({ offers: { minimumClients: { mobile: "99.0.0" } } }),
      /needs OpenBot Mobile 99\.0\.0 or later/,
    ],
    [make({ notForPhones: true }), /isn't available on this OpenBot yet/],
  ];
  // "Offline" on a phone fails the request too: that OpenBot is stopped for it.
  for (const [address, said, network] of cases) {
    const asked = network === "offline" ? gone.origin : address;
    const refused = await start("connect", asked, network);
    expect(refused.error ?? "").toMatch(said);
    expect(refused.asked).toEqual([]);
    expect(held()).toEqual({});
  }
  expect(cloud.seen).toEqual([]);
}, 60_000);

test("only https is taken outside a development build, and OpenBot Cloud's own names are Cloud", () => {
  for (const local of [
    "http://127.0.0.1:3001",
    "https://localhost",
    "http://openbot.example.com",
  ])
    expect(() => typedServer(local)).toThrow();
  expect(typedServer("openbot.example.com/sign")).toBe(
    "https://openbot.example.com",
  );
  expect(typedServer("https://OpenBot.Example.com:8443")).toBe(
    "https://openbot.example.com:8443",
  );
  expect(typedServer("my.open.bot")).toBe("https://api.open.bot");
});

test("a certificate the phone doesn't trust is told from an address that doesn't answer, as each phone says them", () => {
  for (const said of [
    "fetch failed: The certificate for this server is invalid. You might be connecting to a server that is pretending to be “openbot.example.com” which could put your confidential information at risk.",
    "fetch failed: A TLS error caused the secure connection to fail.",
    "fetch failed: An SSL error has occurred and a secure connection to the server cannot be made.",
    "fetch failed: java.security.cert.CertPathValidatorException: Trust anchor for certification path not found.",
  ])
    expect(isCertificateFailure(new Error(said))).toBe(true);
  for (const said of [
    "fetch failed: A server with the specified hostname could not be found.",
    "fetch failed: Could not connect to the server.",
    "fetch failed: The Internet connection appears to be offline.",
    'fetch failed: Unable to resolve host "openbot.example.com"',
  ])
    expect(isCertificateFailure(new Error(said))).toBe(false);
});
