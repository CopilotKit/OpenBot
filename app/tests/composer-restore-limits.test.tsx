import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render, waitFor } from "@testing-library/react";
import { Composer } from "@/components/channels/composer/composer";
import {
  forgetHeldFilesInMemory,
  savedDraftKey,
  writeSavedDraft,
} from "@/components/channels/composer/saved-draft";
import { authKeys } from "@/lib/auth/queries";
import {
  attachmentLimitsFrom,
  DEFAULT_ATTACHMENT_LIMITS,
} from "@/lib/channels/attachments";
import { deploymentKeys } from "@/lib/deployment/queries";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * A SAVED DRAFT'S UPLOADED FILE IS PUT BACK AGAINST THIS OPENBOT'S LIMITS, NOT THE DEFAULTS.
 *
 * A file on a saved draft was uploaded and stored before: the server took it. Put back while the
 * deployment's limits are still on their way, it was held to the defaults standing in for them, and
 * a 20MB PDF an object-store OpenBot had stored was refused by the SDK's own size check
 * (`File "x" exceeds the maximum size of 8 MB`) and dropped from the draft. No limit is asked of it
 * again (`putBackStoredFiles`).
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const MIB = 1024 * 1024;
const originalFetch = global.fetch;

beforeEach(() => {
  window.localStorage.clear();
  forgetHeldFilesInMemory();
  queryClient.setQueryData(authKeys.currentUser(), { id: "person-1" });
  // What this OpenBot says once asked: 100MB for every kind.
  queryClient.setQueryData(deploymentKeys.attachmentLimits(), {
    limits: attachmentLimitsFrom({
      imageBytes: 100 * MIB,
      documentBytes: 100 * MIB,
      fileBytes: 100 * MIB,
    }),
    readsWhole: false,
  });
  global.fetch = (async () =>
    new Response(null, { status: 204 })) as unknown as typeof fetch;
});

afterEach(() => {
  global.fetch = originalFetch;
  queryClient.removeQueries({ queryKey: authKeys.currentUser() });
  queryClient.removeQueries({ queryKey: deploymentKeys.attachmentLimits() });
});

/** A saved draft on the conversation `design` holding one stored 20MB PDF. */
function savedScan() {
  writeSavedDraft(savedDraftKey("conversation:design") as string, {
    segments: [{ type: "text", text: "the scan" }],
    uploadGroup: "group-1",
    staged: [
      {
        attachmentId: "stored-scan",
        url: "/api/attachments/stored-scan",
        mimeType: "application/pdf",
        filename: "scan.pdf",
        size: 20 * MIB,
        stagedAt: Date.now(),
      },
    ],
    heldFiles: 0,
    savedAt: Date.now(),
  });
}

test("a stored file over the default limits comes back on the strip while the limits load", async () => {
  savedScan();
  const view = render(
    <Composer
      channelId="design"
      compact
      draftKey="conversation:design"
      // The answer is still on its way: the defaults stand in for it.
      attachmentLimits={{
        limits: DEFAULT_ATTACHMENT_LIMITS,
        readsWhole: false,
        pending: true,
        refresh: () => {},
      }}
      onSubmit={async () => {}}
    />,
  );
  await waitFor(() =>
    expect(view.queryByLabelText("Remove scan.pdf")).not.toBeNull(),
  );
  await settleReactWork();
  expect(view.queryByLabelText("Remove scan.pdf")).not.toBeNull();
  expect(view.queryByText(/exceeds the maximum size/)).toBeNull();
});

/*
 * The server took the file, so no limit is asked of it again: not the defaults standing in for a
 * limits read that failed (`pending` over, the defaults kept), which the SDK's size check refused it
 * by, leaving its row staged and the draft without it.
 */
test("a stored file over the default limits comes back on the strip when the limits could not be read", async () => {
  savedScan();
  const view = render(
    <Composer
      channelId="design"
      compact
      draftKey="conversation:design"
      attachmentLimits={{
        limits: DEFAULT_ATTACHMENT_LIMITS,
        readsWhole: false,
        pending: false,
        refresh: () => {},
      }}
      onSubmit={async () => {}}
    />,
  );
  await waitFor(() =>
    expect(view.queryByLabelText("Remove scan.pdf")).not.toBeNull(),
  );
  await settleReactWork();
  expect(view.queryByLabelText("Remove scan.pdf")).not.toBeNull();
  expect(view.queryByText(/exceeds the maximum size/)).toBeNull();
});

/*
 * A PICTURE PUT BACK FROM A SAVED DRAFT HAS NO COPY ON THIS DEVICE TO BE DRAWN FROM, so its chip was
 * drawn from the server's address: the whole stored file downloaded for an 80px square, up to 100MB,
 * each time the draft came back. One over `LARGEST_PICTURE_DRAWN_INLINE` is its file's tile instead,
 * as in the conversation; a smaller one is still drawn.
 */
test("a stored picture too large to draw in place comes back as its file, never fetched", async () => {
  writeSavedDraft(savedDraftKey("conversation:design") as string, {
    segments: [{ type: "text", text: "the photos" }],
    uploadGroup: "group-1",
    staged: [
      {
        attachmentId: "stored-large",
        url: "/api/attachments/stored-large",
        mimeType: "image/png",
        filename: "large.png",
        size: 20 * MIB,
        stagedAt: Date.now(),
      },
      {
        attachmentId: "stored-small",
        url: "/api/attachments/stored-small",
        mimeType: "image/png",
        filename: "small.png",
        size: MIB,
        stagedAt: Date.now(),
      },
    ],
    heldFiles: 0,
    savedAt: Date.now(),
  });
  const view = render(
    <Composer
      channelId="design"
      compact
      draftKey="conversation:design"
      onSubmit={async () => {}}
    />,
  );
  await waitFor(() => {
    expect(view.queryByLabelText("Remove large.png")).not.toBeNull();
    expect(view.queryByLabelText("Remove small.png")).not.toBeNull();
  });
  await settleReactWork();
  const drawn = [...view.container.querySelectorAll("img")].map((image) =>
    image.getAttribute("src"),
  );
  expect(drawn.some((src) => src?.includes("stored-small"))).toBe(true);
  expect(drawn.some((src) => src?.includes("stored-large"))).toBe(false);
  expect(view.getByText("large.png")).toBeTruthy();
});
