import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { artifactsHostSignIn } from "@/artifacts-host/boot";
import {
  ArtifactsHostPage,
  artifactsHostSilentSignInPath,
  openInDesktopAddress,
} from "@/artifacts-host/host-page";
import { queryClient } from "@/query-client";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { MY_ORGANIZATIONS_PATH } from "./organizations-served";
import { settleReactWork } from "./settle-react-work";

/**
 * An artifact's own address on the artifacts host, opened in a browser where nobody is signed in on
 * that host yet: what the person sees, and where it goes.
 *
 * OpenBot Desktop's (no sign-in): its link opened in Chrome showed the sharing wall and a Sign in
 * whose answer was raw JSON (Heidi, 1.2.12). Now it says the artifact is in OpenBot on this computer
 * and opens it there. A deployment with sign-in asks the app's address once, silently, whether the
 * person is signed in there, so their own artifact opens without a Sign in to press.
 *
 * The server is faked at the HTTP boundary, answering as each server answers a browser with no
 * session there (measured on a single-user server: 404 for the person's organizations, and the
 * install token's refusal for the rest).
 */

const ARTIFACT = "9ZcusAQXh1O5TAE11sM24w";
/** The mark the server writes into the viewer's page (server: artifacts/host/routes.ts). */
const VIEWER_MARK_FOR_TESTS =
  '<meta name="openbot:surface" content="artifact-viewer" />';
const INSTALL_REFUSAL = {
  error:
    "This OpenBot only answers its own app. Open it from the OpenBot app, or use an API key.",
};

let signedOutAnswer: () => Response = () =>
  HttpResponse.json(INSTALL_REFUSAL, { status: 403 });
const server = setupServer(
  http.get(`*${MY_ORGANIZATIONS_PATH}`, () =>
    HttpResponse.json({ error: "Not found" }, { status: 404 }),
  ),
  http.all("*/api/*", () => signedOutAnswer()),
);

beforeAll(() => {
  GlobalRegistrator.register({ url: `http://127.0.0.1:3011/${ARTIFACT}` });
  server.listen({ onUnhandledRequest: "error" });
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  window.sessionStorage.clear();
});
afterAll(async () => {
  server.close();
  await settleReactWork();
  GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);

function draw(signIn: "hand-off" | "none") {
  return render(
    <QueryClientProvider client={queryClient}>
      <ArtifactsHostPage
        artifactId={ARTIFACT}
        onVersionChange={() => {}}
        signIn={signIn}
        version={undefined}
      />
    </QueryClientProvider>,
  );
}

test("the viewer's mark says when nobody signs in on this host", () => {
  document.head.innerHTML = VIEWER_MARK_FOR_TESTS.replace(
    " />",
    ' data-sign-in="none" />',
  );
  expect(artifactsHostSignIn(document)).toBe("none");
  document.head.innerHTML = VIEWER_MARK_FOR_TESTS;
  expect(artifactsHostSignIn(document)).toBe("hand-off");
  document.head.innerHTML = "";
});

test("on OpenBot Desktop's host, a browser is told the artifact is in OpenBot and offered to open it there, with no Sign in", async () => {
  signedOutAnswer = () => HttpResponse.json(INSTALL_REFUSAL, { status: 403 });
  const replace = spyOn(window.location, "replace").mockImplementation(
    () => {},
  );
  try {
    const view = draw("none");
    await view.findByText(
      "This artifact is in OpenBot on this computer. Open it in OpenBot to see it.",
    );
    // The design system's Button drawn as a link: role button, and an address to open.
    const open = view.getByRole("button", { name: "Open in OpenBot" });
    expect(open.getAttribute("href")).toBe(
      `openbot://open?path=%2Fartifacts%2F${ARTIFACT}`,
    );
    expect(openInDesktopAddress(ARTIFACT, 3)).toBe(
      `openbot://open?path=%2Fartifacts%2F${ARTIFACT}%3Fversion%3D3`,
    );
    // Nothing that leads to a sign-in this OpenBot doesn't have, and no sharing wall's words.
    expect(view.queryByText("Sign in")).toBeNull();
    expect(view.queryByText(/hasn't been shared with you/)).toBeNull();
    expect(view.queryByText("Were you sent a code?")).toBeNull();
    expect(replace).not.toHaveBeenCalled();
    // The host's page is the new design's for everybody, signed in or not (OpenBot 1.5).
    expect(document.documentElement.hasAttribute("data-redesign")).toBe(true);
    view.unmount();
    expect(document.documentElement.hasAttribute("data-redesign")).toBe(false);
  } finally {
    replace.mockRestore();
  }
});

test("on a host with sign-in, the page asks the app's address once, silently, then offers Sign in", async () => {
  signedOutAnswer = () =>
    HttpResponse.json({ error: "Sign in to continue." }, { status: 401 });
  const replace = spyOn(window.location, "replace").mockImplementation(
    () => {},
  );
  try {
    const first = draw("hand-off");
    // Once the artifact is refused, its read retried once as every read is: not before.
    await waitFor(() => expect(replace).toHaveBeenCalled(), { timeout: 5000 });
    expect(replace.mock.calls.map(([to]) => String(to))).toEqual([
      artifactsHostSilentSignInPath(`/${ARTIFACT}`),
    ]);
    expect(artifactsHostSilentSignInPath(`/${ARTIFACT}`)).toBe(
      `/api/auth/artifacts-host/start?to=%2F${ARTIFACT}&prompt=none`,
    );
    // Nothing drawn while it goes: no wall flashes up first.
    expect(first.queryByRole("alert")).toBeNull();
    first.unmount();

    // Back from the app's address signed in as nobody: the wall and its Sign in, and no second trip.
    queryClient.clear();
    const back = draw("hand-off");
    await back.findByText(/hasn't been shared with you/, undefined, {
      timeout: 5000,
    });
    expect(back.getAllByText("Sign in").length).toBeGreaterThan(0);
    expect(replace).toHaveBeenCalledTimes(1);
  } finally {
    replace.mockRestore();
  }
});
