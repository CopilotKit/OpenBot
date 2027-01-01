/**
 * The addresses of the server a client may write by hand, and the requests it may send by hand,
 * each with the rule it follows. api/client-boundary.test.ts fails on anything else.
 *
 * Every client reaches the server through the API, using the client generated from
 * api/openapi.yaml. What is left outside is outside for a reason that has a name:
 *
 * - sign-in-protocol: sign-in's own protocol, `/api/auth/*`, OAuth, and an app account's verifier.
 *   Better Auth and the OAuth flows own their addresses and their wire format.
 * - before-sign-in: a liveness check made before anybody signs in (`/health`, `/release`, and
 *   `/api/capabilities`, which released Desktop shells, 1.0.2 and 1.0.3, ask when they start a newer
 *   installation).
 * - machine-credential: a caller that is a machine with its own credential, not a person or an
 *   app: Desktop's host token, a Bot's harness calling back for a tool, the model proxy, the
 *   Learning model, a webhook.
 * - runtime: the CopilotKit runtime's protocol, `/api/copilotkit/*`, which carries runs.
 * - socket: a WebSocket, described in api/asyncapi.yaml rather than api/openapi.yaml.
 * - stored-format: an address kept inside stored data, such as a sent message's attachment, which
 *   the client resolves to the API's address before it reads it.
 * - installed-client: an address a released client calls and cannot be moved off: the connect code
 *   released Desktop shells, 1.0.2 and 1.0.3, ask for and hand to a Recorder.
 * - hand-built-v2: an address in the API's place, built by a client that has no generated client:
 *   Desktop's native side, which is Rust. A whole one must be an operation or a channel the API
 *   describes.
 * - server-routes: a path table in shared/ that the server registers today's routes from, which no
 *   client calls. It goes when those addresses are retired.
 * - third-party: another service's address, not OpenBot's server.
 * - transport: the code that sends every request (the generated client's own transport, a client's
 *   one request function, the app's server forwarding `/api`), naming no address of its own.
 * - temporary: a call made by hand today that is moving onto the API. Each one is in TEMPORARY and
 *   names what removes it; that change deletes its entry, and the test then fails if the call is
 *   still there.
 */

export const RULES = [
  "sign-in-protocol",
  "before-sign-in",
  "machine-credential",
  "runtime",
  "socket",
  "stored-format",
  "installed-client",
  "hand-built-v2",
  "server-routes",
  "third-party",
  "transport",
  "temporary",
] as const;
export type Rule = (typeof RULES)[number];

export type Allowed = {
  /** The file, from the repository's root. */
  file: string;
  /** The address (interpolations written `{}`) or the request (`fetch()`, `new WebSocket()`). */
  what: string | RegExp;
  rule: Rule;
  why: string;
};
export type Temporary = Allowed & {
  rule: "temporary";
  /** What removes it. */
  until: string;
};

/**
 * The addresses outside the API that stay. A path names one address, while a prefix names a group.
 */
export const STAYS: ({ rule: Rule; why: string } & (
  | { path: string }
  | { prefix: string }
))[] = [
  {
    prefix: "/api/auth",
    rule: "sign-in-protocol",
    why: "Better Auth's sign-in, sessions, SSO and SCIM",
  },
  {
    prefix: "/api/plugins/arcade/verify",
    rule: "sign-in-protocol",
    why: "where an app account's sign-in comes back to be verified",
  },
  {
    prefix: "/api/plugins/oauth/callback",
    rule: "sign-in-protocol",
    why: "where an app account's OAuth sign-in comes back to",
  },
  {
    prefix: "/api/plugins/composio",
    rule: "sign-in-protocol",
    why: "where an app account's Composio sign-in comes back to, and is verified",
  },
  {
    prefix: "/api/install/enter",
    rule: "sign-in-protocol",
    why: "where a single-user OpenBot's own app enters with its install's token, which sets the cookie it carries",
  },
  {
    prefix: "/api/install/codes",
    rule: "sign-in-protocol",
    why: "where a single-user OpenBot's own app trades its install's token, sent in a header, for a one-use code to enter with",
  },
  {
    prefix: "/api/copilotkit",
    rule: "runtime",
    why: "the CopilotKit runtime, which carries runs",
  },
  {
    path: "/api/intelligence/client/websocket",
    rule: "socket",
    why: "the OpenBot relay address for the Recorder capture channel described in api/asyncapi.yaml",
  },
  {
    prefix: "/api/agent-tools",
    rule: "machine-credential",
    why: "a Bot's harness calling back for a tool",
  },
  {
    prefix: "/api/model-provider",
    rule: "machine-credential",
    why: "the model proxy a Bot's harness calls",
  },
  {
    prefix: "/api/learning-model",
    rule: "machine-credential",
    why: "the model Learning calls",
  },
  {
    prefix: "/api/desktop",
    rule: "machine-credential",
    why: "Desktop asking its own server, with its host token",
  },
  {
    prefix: "/api/host-access/desktop",
    rule: "machine-credential",
    why: "Desktop's host access, with its host token",
  },
  {
    prefix: "/api/events",
    rule: "machine-credential",
    why: "webhooks from GitHub and email, signed by their senders",
  },
  {
    prefix: "/api/capabilities",
    rule: "before-sign-in",
    why: "released Desktop shells, 1.0.2 and 1.0.3, ask it when they start a newer installation",
  },
  {
    prefix: "/api/recorder/connect-codes",
    rule: "installed-client",
    why: "released Desktop shells, 1.0.2 and 1.0.3, hand a Recorder its connect code here",
  },
  {
    prefix: "/api/me",
    rule: "sign-in-protocol",
    why: "who an app's access token belongs to, one of the four addresses outside /api/v2 the API's token scheme names (people:read), and the one that answers somebody in no organization",
  },
  {
    prefix: "/api/attachments",
    rule: "stored-format",
    why: "the form a sent message keeps its attachment in",
  },
  { prefix: "/health", rule: "before-sign-in", why: "a liveness check" },
  {
    prefix: "/release",
    rule: "before-sign-in",
    why: "which release a server on this machine runs",
  },
  {
    prefix: "/.well-known",
    rule: "before-sign-in",
    why: "OAuth's discovery and other published metadata",
  },
];

/** What stays outside the generated client for good. */
export const ALLOWED: Allowed[] = [
  {
    file: "app/src/components/manage/host-token-page.tsx",
    what: "/.well-known/jwks.json",
    rule: "before-sign-in",
    why: "shown, never requested: where OpenBot publishes the key a host's token endpoint must trust",
  },
  // The transports every request goes through.
  {
    file: "app/src/lib/client.ts",
    what: "fetch()",
    rule: "transport",
    why: "the app's one request function, which the generated client's mutator calls",
  },
  {
    file: "app/src/lib/client.ts",
    what: "new XMLHttpRequest()",
    rule: "transport",
    why: "the app's one request function, sending a request whose caller follows its upload's progress, which fetch reports in no browser",
  },
  {
    file: "app/serve.ts",
    what: /^\/api(\/|\/v2\/organizations\/\[\^\/\]\+)?$/,
    rule: "transport",
    why: "the installed app's server forwards /api to the server, and names three addresses of the API only to give them longer to answer",
  },
  {
    file: "app/serve.ts",
    what: "fetch()",
    rule: "transport",
    why: "the installed app's server forwarding a call to the server",
  },
  {
    file: "app/vite.config.ts",
    what: "/api",
    rule: "transport",
    why: "the development server's proxy of /api",
  },
  {
    file: "app/src/components/channels/attachment-view.tsx",
    what: "fetch()",
    rule: "transport",
    why: "asks with HEAD whether a sent document is still there, at the address the generated client builds (getGetAttachmentUrl)",
  },
  {
    file: "mobile/src/api/request.ts",
    what: /^(fetch\(\)|\/api\/|\/api\/v2\/|\/api\/v2\/organizations\/\{\})$/,
    rule: "transport",
    why: "mobile's one request function, the generated client's mutator, which checks it is given an address of the server, keys the API's writes, and recognises where a generated call wrote the organization",
  },
  {
    file: "mobile/src/organization.ts",
    what: /^\/api\/v2\/organizations\/(\{organizationId\}|\{\}\{\})$/,
    rule: "transport",
    why: "fills the organization the person is working in into an address the generated client built, and into the screen socket's",
  },
  {
    file: "extension/src/shared/openbot-client.ts",
    what: "fetch()",
    rule: "transport",
    why: "the Recorder's one request function, the generated client's mutator, with its bearer and no cookies",
  },
  // Sign-in.
  {
    file: "app/src/lib/auth/client.ts",
    what: "fetch()",
    rule: "sign-in-protocol",
    why: "Better Auth's client sends sign-in's own requests (sign-in, SSO, sign-out) through the page's fetch",
  },
  {
    file: "app/src/lib/auth/client.ts",
    what: "/api/",
    rule: "transport",
    why: "points Better Auth's page-origin addresses at the configured API address",
  },
  {
    file: "app/src/lib/embed/session.ts",
    what: "fetch()",
    rule: "sign-in-protocol",
    why: "trades the host app's assertion for a session, on Better Auth's own address",
  },
  {
    file: "app/src/lib/embed/session.ts",
    what: "/api/auth/embed/session",
    rule: "sign-in-protocol",
    why: "where the host app's assertion is traded for a session",
  },
  {
    file: "app/src/lib/organizations/queries.ts",
    what: "/api/auth/organization/set-active",
    rule: "sign-in-protocol",
    why: "Better Auth's own address for the organization a session works in, which switching sets",
  },
  {
    file: "mobile/src/auth.ts",
    what: "fetch()",
    rule: "sign-in-protocol",
    why: "the phone's OAuth sign-in: the discovery document, the code's exchange, the refresh token's rotation and revocation at sign-out",
  },
  {
    file: "mobile/src/server-address.ts",
    what: "fetch()",
    rule: "before-sign-in",
    why: "whether the address a person typed is an OpenBot this app can sign in to, asked of that address with no credential before the app talks to it, so the generated client, which is bound to the OpenBot in use, can't ask it",
  },
  {
    file: "mobile/src/oauth.ts",
    what: "/.well-known/oauth-authorization-server/api/auth",
    rule: "before-sign-in",
    why: "OAuth's discovery document, which names the sign-in's addresses and scopes",
  },
  {
    file: "mobile/src/oauth.ts",
    what: "/api/auth/signed-out",
    rule: "sign-in-protocol",
    why: "the page OpenBot's backend serves to a browser coming back from ending its session, which the phone's sign-out on Android names as where to come back to (?app=1 sends it on to the app)",
  },
  {
    file: "mobile/src/auth.ts",
    what: "/api/me",
    rule: "sign-in-protocol",
    why: "who an access token belongs to, the address the API's token scheme names for an app's sign-in, asked once each time the phone signs in or opens",
  },
  {
    file: "app/src/artifacts-host/host-page.tsx",
    what: "/api/auth/artifacts-host/start?{}",
    rule: "sign-in-protocol",
    why: "signing in on the artifacts host: a page that leaves for the app's own sign-in and comes back to the artifact with a session of the artifacts host's own",
  },
  {
    file: "mobile/src/api/request.ts",
    what: "/api/auth/hosted/sign-in",
    rule: "sign-in-protocol",
    why: "where the phone renews a hosted OpenBot's sign-in when the server names no other, opened in the in-app browser",
  },
  {
    file: "app/src/lib/auth/hosted.ts",
    what: "/api/auth/hosted/sign-in",
    rule: "sign-in-protocol",
    why: "a hosted OpenBot's sign-in, opened as a page that leaves for OpenBot by CopilotKit's own sign-in and comes back",
  },
  {
    file: "app/src/lib/auth/hosted.ts",
    what: "/api/auth/hosted/sign-out",
    rule: "sign-in-protocol",
    why: "a hosted OpenBot's sign-out, opened as a page that leaves for OpenBot by CopilotKit's own sign-out and comes back to the sign-in screen",
  },
  {
    file: "app/src/lib/auth/window-session.ts",
    what: "/api/auth/window/session",
    rule: "sign-in-protocol",
    why: "OpenBot Desktop's window swaps the one-time code its person's browser sign-in handed Desktop for its own session cookie",
  },
  {
    file: "app/src/lib/desktop/window-sign-in.ts",
    what: "/api/auth/window/sign-in",
    rule: "sign-in-protocol",
    why: "where OpenBot Desktop's sign-in starts in the person's browser, which the sign-in screen opens as a page once they are signed in",
  },
  {
    file: "app/src/lib/auth/resume.ts",
    what: "/api/plugins/arcade/verify",
    rule: "sign-in-protocol",
    why: "where sign-in sends a person back to finish verifying an app account",
  },
  {
    file: "app/src/lib/auth/resume.ts",
    what: "/api/auth/shell/handoff",
    rule: "sign-in-protocol",
    why: "where sign-in sends a phone app's sign-in sheet on to, a page the server draws (Continue to the OpenBot app): a document navigation in the sheet's browser, not a data request, so not through the generated client",
  },
  {
    file: "app/src/lib/plugins/finish-on-return.ts",
    what: "fetch()",
    rule: "sign-in-protocol",
    why: "OpenBot Desktop's window finishes an app account's verification in the background, at the verifier resume.ts names",
  },
  // The runtime and the sockets.
  {
    file: "app/src/lib/copilot/provider.tsx",
    what: "/api/copilotkit",
    rule: "runtime",
    why: "the CopilotKit runtime the app's runs go through",
  },
  {
    file: "app/src/lib/copilot/thread-messages.ts",
    // `agentId`, then `after=<id>` when the screen already has the history up to that message, or
    // `before=<id>` for an older page, and `limit` for a page of a long conversation.
    what: "/api/copilotkit/threads/{}/messages?{}",
    rule: "runtime",
    why: "a conversation's stored runs, read back from the runtime to replay them",
  },
  {
    file: "app/src/lib/copilot/carried-turn.ts",
    what: "/api/copilotkit/agent/{}/stop/{}",
    rule: "runtime",
    why: "the runtime's stop for a thread, which also takes the person's turn the server is carrying on off its queue, between runs included",
  },
  {
    file: "shared/recorder-api.ts",
    what: "/api/copilotkit/trajectory/{}/connect",
    rule: "runtime",
    why: "the runtime's pass for a recording to stream to Intelligence's gateway",
  },
  {
    file: "app/src/lib/socket-url.ts",
    what: "/api/v2/organizations/{}{}",
    rule: "socket",
    why: "the address of the API's sockets (api/asyncapi.yaml)",
  },
  ...[
    "app/src/lib/channels/use-channel-events.ts",
    "app/src/components/computer/live-screen.tsx",
    "app/src/components/computer/live-terminal.tsx",
    "app/src/lib/artifacts/events.ts",
  ].map(
    (file): Allowed => ({
      file,
      what: "new WebSocket()",
      rule: "socket",
      why: "one of the API's sockets, at the address socket-url.ts builds (api/asyncapi.yaml)",
    }),
  ),
  // Stored data.
  {
    file: "shared/attachments.ts",
    what: "/api/attachments/{}",
    rule: "stored-format",
    why: "the form a sent message keeps its attachment in; the app reads it at the API's address",
  },
  {
    file: "app/src/lib/markdown.tsx",
    what: "/api/",
    rule: "transport",
    why: "tells a link in a Bot's words that points at the server apart from a page of the app, so the browser opens it rather than the app's router; it calls nothing",
  },
  // Clients already released.
  {
    file: "shared/recorder-api.ts",
    what: "/api/recorder/connect-codes",
    rule: "installed-client",
    why: "where released Desktop shells, 1.0.2 and 1.0.3, ask for the connect code they hand a Recorder",
  },
  // The app's own page.
  {
    file: "app/src/lib/chunk-recovery.ts",
    what: "fetch()",
    rule: "before-sign-in",
    why: "reads the app's own page, `/`, which answers anybody, to learn which build the OpenBot serves before loading it again; it calls nothing of the API",
  },
  // Desktop's native side.
  {
    file: "desktop/src-tauri/src/main.rs",
    what: "/api/capabilities",
    rule: "before-sign-in",
    why: "whether a deployment this app manages is already running, and the Recorder host's ping, asked with no credential",
  },
  {
    file: "desktop/src-tauri/src/desktop_move.rs",
    what: "/api/capabilities",
    rule: "before-sign-in",
    why: "whether the earlier OpenBot's server on this computer answers again after the move started it with its routines off, asked with no credential",
  },
  {
    file: "desktop/src-tauri/src/stack.rs",
    what: "/health",
    rule: "before-sign-in",
    why: "whether the server and the app answer yet",
  },
  {
    file: "desktop/src-tauri/src/host_access.rs",
    what: /^\/api\/host-access\/desktop\/(next|result|shown|restore)$/,
    rule: "machine-credential",
    why: "Desktop's host access, with its host token",
  },
  {
    file: "desktop/src-tauri/src/desktop_connection.rs",
    what: "/api/desktop/connection-failure",
    rule: "machine-credential",
    why: "why the server could not sign in to the model or Intelligence, asked with the host token",
  },
  {
    file: "desktop/src-tauri/src/env.rs",
    what: /^\/api\/(model-provider\/v1|agent-tools\/call)$/,
    rule: "machine-credential",
    why: "the addresses Desktop gives a Bot's harness, Regular's and native's server alike (env::model_settings): the model proxy and the tool callback",
  },
  {
    file: "desktop/src-tauri/src/ai_connection.rs",
    what: "/api/model-provider",
    rule: "machine-credential",
    why: "the model gateway Desktop gives every engine, which presents the gateway token",
  },
  {
    file: "scripts/start.sh",
    what: "/api/model-provider",
    rule: "machine-credential",
    why: "the model gateway start.sh gives every engine, as Desktop does, which presents the gateway token",
  },
  {
    file: "shared/model-pass.ts",
    what: "/api/model-provider/",
    rule: "machine-credential",
    why: "the model gateway's root, where a TypeScript engine trades a run's refresh credential for a new pass (`/pass`)",
  },
  {
    file: "desktop/src-tauri/src/learning_model.rs",
    what: "/api/learning-model/v1",
    rule: "machine-credential",
    why: "the address Desktop gives Intelligence's Learning for its model",
  },
  {
    file: "desktop/src-tauri/src/recorder_host.rs",
    what: "/api/v2/organizations/default/people/me/recorder-connect-codes",
    rule: "hand-built-v2",
    why: "the Recorder host's handoff, from Rust, which has no generated client",
  },
  {
    file: "desktop/src-tauri/src/move_to_cloud.rs",
    what: /^\/api\/v2\/(people\/me\/(organizations|desktop-installations)|organizations\/\{\}\{path\})$/,
    rule: "hand-built-v2",
    why: "the move to OpenBot Cloud, from Rust, which has no generated client: the export from the OpenBot on this computer and the import into OpenBot Cloud, in the organization each answers for the person, and the installation told to OpenBot Cloud after the move's sign-in (recordDesktopInstallation, held to the spec by api/openapi-desktop-installations.test.ts)",
  },
  {
    file: "desktop/src-tauri/src/install_token.rs",
    what: "/api/install/enter",
    rule: "sign-in-protocol",
    why: "the window enters the OpenBot on this computer once, with a one-use code (or, on a server from before the codes, its install's token)",
  },
  {
    file: "desktop/src-tauri/src/install_token.rs",
    what: "/api/install/codes",
    rule: "sign-in-protocol",
    why: "Desktop asks the OpenBot on this computer for a one-use code to enter with, sending its install's token in a header so the token is never in an address",
  },
  // Desktop's native services and relays.
  {
    file: "desktop/src-tauri/src/native_intelligence.rs",
    what: /^\/api\/(health|v2\/runtime\/project|entitlements\/runtime)$/,
    rule: "third-party",
    why: "the owned Intelligence App API's health, scoped project and runtime entitlement checks",
  },
  {
    file: "desktop/src-tauri/src/native_openbot.rs",
    what: /^\/api\/v2\/organizations\/default\/(bots|deployment)$/,
    rule: "hand-built-v2",
    why: "the owned OpenBot startup checks use the published listBots and getDeployment operations from Rust",
  },
  {
    file: "desktop/src-tauri/src/native_openbot.rs",
    what: "/health",
    rule: "before-sign-in",
    why: "checks that the owned OpenBot listener is up before entry",
  },
  {
    file: "desktop/src-tauri/src/native_openbot.rs",
    what: /^\/health\/(ready|working)$/,
    rule: "third-party",
    why: "the owned RustFS and Computer processes' readiness checks, respectively",
  },
  {
    file: "desktop/src-tauri/src/native_computer_vm.rs",
    what: "/health/working",
    rule: "third-party",
    why: "waits for the managed guest's Computer service to be ready",
  },
  {
    file: "desktop/src-tauri/src/native_recorder.rs",
    what: /^\/api\/v2\/organizations\/default\/(recorder\/(me|learning|activity)|recorder-connections\/current)$/,
    rule: "hand-built-v2",
    why: "the Rust guest relay matches the published Recorder identity, Learning, activity and disconnect operations before forwarding",
  },
  {
    file: "desktop/src-tauri/src/native_recorder.rs",
    what: "/api/copilotkit/trajectory/",
    rule: "runtime",
    why: "matches the CopilotKit trajectory capture-pass route in the guest relay",
  },
  {
    file: "desktop/src-tauri/src/native_recorder.rs",
    what: "/api/intelligence/client/websocket",
    rule: "socket",
    why: "matches the exact OpenBot relay address for the managed Recorder's capture socket",
  },
  {
    file: "desktop/src-tauri/src/native_owned_front.rs",
    what: /^\/api\/install\/(codes|enter)$/,
    rule: "sign-in-protocol",
    why: "the native Desktop front requests a one-use entry code and serves the matching entry request",
  },
  {
    file: "desktop/src-tauri/src/native_owned_front.rs",
    what: /^\/api\/install\/?$/,
    rule: "transport",
    why: "the native front uses these selectors to refuse other installation requests",
  },
  {
    file: "desktop/src-tauri/src/native_owned_front.rs",
    what: /^(\/api\/?|\/\.well-known\/)$/,
    rule: "transport",
    why: "the native front uses these selectors to choose the protected upstream",
  },
  {
    file: "desktop/src-tauri/src/native_owned_front.rs",
    what: /^\/api\/plugins\/(oauth\/callback|arcade\/verify|composio\/(return|verify))$/,
    rule: "sign-in-protocol",
    why: "the native front lets the person's browser land back from an app account's sign-in on the server's own landings, as Regular's does",
  },
  {
    file: "desktop/src-tauri/src/native_owned_front.rs",
    what: "/api/copilotkit/trajectory/",
    rule: "runtime",
    why: "the native front matches the Recorder's CopilotKit trajectory capture pass before forwarding it",
  },
  {
    file: "desktop/src-tauri/src/native_owned_front.rs",
    what: "/api/v2/organizations/",
    rule: "hand-built-v2",
    why: "the native front matches the Recorder's published operations and the connect-code request by their organization's prefix before forwarding them",
  },
  {
    file: "desktop/src-tauri/src/main.rs",
    what: /^\/api\/?$/,
    rule: "transport",
    why: "entering the native OpenBot again keeps the window's page, but never an /api address; it calls nothing",
  },
  {
    file: "desktop/src-tauri/src/stack.rs",
    what: "/api/v2/organizations/default/bots",
    rule: "hand-built-v2",
    why: "the published listBots operation, from Rust, which tells whether a server on this machine is the one an install's token belongs to",
  },
  ...[
    "desktop/src-tauri/src/native_openbot.rs",
    "desktop/src-tauri/src/native_engine_config.rs",
  ].map(
    (file): Allowed => ({
      file,
      what: /^\/api\/(model-provider|agent-tools\/call)$/,
      rule: "machine-credential",
      why: "the model gateway and the tool callback the native engine is given, as Regular's Compose gives its harness",
    }),
  ),
  {
    file: "desktop/src-tauri/src/native_engine_relay.rs",
    what: /^\/api\/(model-provider\/|agent-tools\/call)$/,
    rule: "machine-credential",
    why: "the guest engine's relay passes only the model gateway and the tool callback on to the server",
  },
  {
    file: "scripts/start.sh",
    what: /^\/api\/install\/enter\?token=/,
    rule: "sign-in-protocol",
    why: "the start script prints the address a single-user OpenBot is opened at, with its install's token",
  },
  // Desktop connecting to an OpenBot that runs somewhere else.
  {
    file: "desktop/src-tauri/src/connected/sign_in.rs",
    what: "/api/auth/signed-out",
    rule: "sign-in-protocol",
    why: "the page OpenBot's backend serves to a browser coming back from ending its session, which Desktop's sign-out names as where to come back to",
  },
  {
    file: "desktop/src-tauri/src/connected/window.rs",
    what: "/api/auth/sign-out",
    rule: "sign-in-protocol",
    why: "Better Auth's own sign-out, which Desktop asks with the window's session cookie when the person signs out from the menu, not from the page",
  },
  {
    file: "desktop/src-tauri/src/connected/address.rs",
    what: "/api/v2/organizations/default/deployment",
    rule: "hand-built-v2",
    why: "whether the address a person typed is an OpenBot, asked from Rust before anybody signs in",
  },
  {
    file: "desktop/src-tauri/src/connected/address.rs",
    what: "/.well-known/oauth-authorization-server/api/auth",
    rule: "before-sign-in",
    why: "OAuth's discovery document, which names the sign-in's addresses",
  },
  {
    file: "desktop/src-tauri/src/connected/about.rs",
    what: "/health",
    rule: "before-sign-in",
    why: "whether the OpenBot the app is connected to answers, for Get Troubleshooting Logs…, asked with no credential",
  },
  {
    file: "desktop/src-tauri/src/connected/about.rs",
    what: /^\/api\/v2\/(people\/me\/organizations|organizations\/\{organization\}\/(people\/me|deployment))$/,
    rule: "hand-built-v2",
    why: "what the OpenBot the app is connected to says about itself for Get Troubleshooting Logs… (getPerson, getDeployment), from Rust, which has no generated client",
  },
  {
    file: "desktop/src-tauri/src/connected/sign_in.rs",
    what: "/api/copilotkit/info",
    rule: "runtime",
    why: "whether the OpenBot serves its runtime to an app's sign-in, asked once after signing in",
  },
  {
    file: "desktop/src-tauri/src/connected/relay.rs",
    what: /^\/(api\/?|\.well-known\/)$/,
    rule: "transport",
    why: "the relay that carries the window's requests to the OpenBot it is connected to: the starts of the paths it signs in, naming no address of its own",
  },
  {
    file: "desktop/src-tauri/src/connected/relay.rs",
    what: /^\/api\/v2\/(people\/me\/organizations|organizations\/\{organization\}\/people\/me)$/,
    rule: "hand-built-v2",
    why: "who pressed Reconnect on the move's last screen (getPerson, in the window's organization or the person's own), asked by the relay's entry so the press's mark names them, from Rust, which has no generated client",
  },
  // Path tables the server registers today's routes from.
  ...["shared/bot-browser.ts", "shared/openbot-browser.ts"].map(
    (file): Allowed => ({
      file,
      what: /^\/api\/(computers\/\{\}\/)?browser(\/|$)/,
      rule: "server-routes",
      why: "today's browser addresses, which the server registers from here and no client calls since the browsers moved onto the generated client",
    }),
  ),
  // Third parties.
  {
    file: "app/src/lib/voice/websocket.ts",
    what: "new WebSocket()",
    rule: "third-party",
    why: "the voice service's own socket, at the address the API hands out",
  },
  {
    file: "scripts/self-hosted-learning.ts",
    what: /^\/api\/(me|me\/accessible-orgs|organizations\/\{\}\/projects|learning\/projects\/\{\}\/containers|projects\/\{\}\/api-keys)$/,
    rule: "third-party",
    why: "Intelligence's own API, to set up Learning on a self-hosted Intelligence",
  },
  {
    file: "scripts/learning-container.ts",
    what: /^\/api\/(v1\/learning\/containers|learning\/projects\/\{\}\/containers)$/,
    rule: "third-party",
    why: "Intelligence's own API, to make a Learning container",
  },
  {
    file: "shared/aimock-recorded.ts",
    what: "fetch()",
    rule: "third-party",
    why: "a test's recorder passing each model request on to aimock (or the provider it records), never OpenBot's server",
  },
  {
    file: "scripts/downloads-images.ts",
    what: "fetch()",
    rule: "third-party",
    why: "image registries, never OpenBot's server",
  },
  {
    file: "scripts/fetch-retry.ts",
    what: "fetch()",
    rule: "third-party",
    why: "the one bounded retry CI scripts send their outside requests through (GitHub's API, release assets, model providers' lists), never OpenBot's server",
  },
  {
    file: "scripts/flaky-tests-watch.ts",
    what: "fetch()",
    rule: "third-party",
    why: "GitHub's API, for the notes CI's test jobs left on a run, never OpenBot's server",
  },
  {
    file: "scripts/model-compat.ts",
    what: /^(fetch\(\)|\/health|\/api\/agents\/openbot\/generate)$/,
    rule: "third-party",
    why: "model providers' listings and the harness images the model check starts on this machine, never OpenBot's server",
  },
  // Scripts that run and stop a server on this machine.
  {
    file: "scripts/update-local.ts",
    what: /^(\/health|\/release|fetch\(\))$/,
    rule: "before-sign-in",
    why: "whether an updated server answers, and which release it runs",
  },
  {
    file: "scripts/start.sh",
    what: "/health",
    rule: "before-sign-in",
    why: "whether the server and the Bot computer answer yet",
  },
  {
    file: "scripts/start.sh",
    what: "/api/copilotkit/info",
    rule: "runtime",
    why: "whether the port answers as OpenBot, and which Bots it runs",
  },
  {
    file: "scripts/stop.sh",
    what: "/api/copilotkit/info",
    rule: "runtime",
    why: "whether the port answers as OpenBot before stopping it",
  },
  {
    file: "scripts/start.sh",
    what: "/api/agent-tools/call",
    rule: "machine-credential",
    why: "the tool callback address start gives a Bot's harness",
  },
];

/**
 * Today's calls made by hand that are moving onto the API. Each change that moves one deletes its
 * entry here; the test then fails if the call is still made by hand.
 */
export const TEMPORARY: Temporary[] = [];
