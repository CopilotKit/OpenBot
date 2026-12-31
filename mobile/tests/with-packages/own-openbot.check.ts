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
import { isCertificateFailure, typedServer } from "../../src/server-address";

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
            authorization_endpoint: `${origin}/api/auth/oauth2/authorize`,
            token_endpoint: `${tokensAt || origin}/api/auth/oauth2/token`,
            revocation_endpoint: `${tokensAt || origin}/api/auth/oauth2/revoke`,
            scopes_supported: ["offline_access", "openbot"],
            code_challenge_methods_supported: ["S256"],
          });
        case "/api/auth/oauth2/authorize":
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
