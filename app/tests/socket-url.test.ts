import { afterEach, describe, expect, test } from "bun:test";
import { configureEmbed, resetEmbedForTests } from "../src/lib/embed/config";
import { apiSocketPath, socketUrl } from "../src/lib/socket-url";

const at = (protocol: string, hostname: string, host: string) => ({
  protocol,
  hostname,
  host,
});

describe("where a socket is opened", () => {
  afterEach(resetEmbedForTests);

  test("embedded, opens at the configured API host, ignoring the page and any announced port", () => {
    configureEmbed({
      apiBaseUrl: "https://openbot.example.com",
      getAssertion: async () => "",
    });
    expect(
      socketUrl(
        "/api/v2/organizations/o/conversation-events",
        at("http:", "localhost", "localhost:3010"),
        "3001",
      ),
    ).toBe(
      "wss://openbot.example.com/api/v2/organizations/o/conversation-events",
    );
  });

  test("goes to the server's port rather than the page's, so no proxy carries it", () => {
    expect(
      socketUrl(
        "/api/channels/events",
        at("http:", "localhost", "localhost:3010"),
        "3001",
      ),
    ).toBe("ws://localhost:3001/api/channels/events");
  });

  test("keeps the host the person actually used, and changes only the port", () => {
    expect(
      socketUrl(
        "/api/channels/events",
        at("http:", "192.168.1.10", "192.168.1.10:3010"),
        "3001",
      ),
    ).toBe("ws://192.168.1.10:3001/api/channels/events");
  });

  test("stays on the page's own origin when no server port is announced", () => {
    expect(
      socketUrl(
        "/api/channels/events",
        at("https:", "openbot.example", "openbot.example"),
        "",
      ),
    ).toBe("wss://openbot.example/api/channels/events");
  });

  test("behind an ingress that only exposes 443, stays on 443, never the container port", () => {
    // The case that must not break, and the one a baked server port broke: production serves the
    // app and answers the upgrade same-origin, behind an ingress that terminates TLS on 443 and
    // never exposes the container's port. No Vite runtime announces a port there, so the socket
    // stays on the origin the browser loaded rather than being sent to a port nothing routes.
    expect(
      socketUrl(
        "/api/computers/a/stream",
        at("https:", "openbot.example", "openbot.example"),
        "",
      ),
    ).toBe("wss://openbot.example/api/computers/a/stream");
  });

  test("follows the page's scheme, so an https page never opens an insecure socket", () => {
    expect(
      socketUrl(
        "/api/computers/a/stream",
        at("https:", "openbot.example", "openbot.example:8443"),
        "3001",
      ),
    ).toBe("wss://openbot.example:3001/api/computers/a/stream");
  });
});

test("the API's sockets sit under the organization's address, as its REST resources do", () => {
  expect(apiSocketPath("/conversation-events")).toBe(
    "/api/v2/organizations/default/conversation-events",
  );
  expect(apiSocketPath("/computers/notes-bot/screen")).toBe(
    "/api/v2/organizations/default/computers/notes-bot/screen",
  );
});
