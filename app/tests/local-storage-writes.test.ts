import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  linesOf,
  type Offence,
  offenceList,
} from "../../tests/support/offences";

// It runs git to list the sources, then reads each one (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/**
 * NOTHING IN THE APP WRITES BROWSER STORAGE ON A TIMER, OR ON EVERY CHANGE TO THE APP'S DATA.
 *
 * FOUND LIVE (16 Dec 2026, OpenBot Desktop 1.2.23 on OpenBot Cloud): WebKit's
 * `localstorage.sqlite3-wal` grew to 12.75 GB overnight. The person's kept lists were written through
 * TanStack Query's `persistQueryClientSubscribe`, which saves on every change to any read in the
 * cache, so about once a second all day; and WebKit never checkpoints a `localStorage` value over 1 KB
 * that is overwritten while the page is open (WebKit bug 322337, lib/kept-reads-store.ts). Safari is
 * WebKit too. Claude Desktop's cache, rewritten whole on every change, wrote 68 GB in four idle hours
 * (github.com/anthropics/claude-code/issues/58799).
 *
 * So, read from the source:
 * - none of TanStack's save-on-every-change persisters is used; lib/persisted-reads.ts saves a kept
 *   list only when its answer changed (kept-reads-writes-browser.test.tsx holds it, in Chromium and
 *   WebKit);
 * - every place that writes `localStorage` or `sessionStorage` is listed below with what makes it
 *   write. A new one fails here until it is listed: written on a person's own action, or once, and
 *   small. Anything large, or written as the app runs, goes to IndexedDB, written when it changes.
 */
const ROOT = join(import.meta.dir, "..", "..");

/** TanStack Query's persisters that save on every cache change, or that save whole to Web Storage. */
const SAVE_ON_EVERY_CHANGE =
  /import\s*\{[^}]*\b(persistQueryClientSubscribe|persistQueryClient|PersistQueryClientProvider|createSyncStoragePersister)\b[^}]*\}/;

/**
 * Every file that writes Web Storage, how many `.setItem(` calls it has, and what makes them write.
 * Counted, so a new call in a listed file fails too.
 */
const WRITERS: Record<string, { calls: number; when: string }> = {
  "app/src/artifacts-host/host-page.tsx": {
    calls: 1,
    when: "once per artifact page opened (sessionStorage)",
  },
  "app/src/components/browser/teach-steps.tsx": {
    calls: 1,
    when: "once, a flag",
  },
  "app/src/components/channels/composer/queue-store.ts": {
    calls: 1,
    when: "a person queues or sends a message (sessionStorage)",
  },
  "app/src/components/channels/composer/kept-first-message.ts": {
    calls: 1,
    when: "a person's send fails and its words go back in the box: what went back, under the message's id, until the next page decides on it (localStorage, or the tab's sessionStorage in a browser without Web Locks)",
  },
  "app/src/components/channels/composer/saved-draft.ts": {
    calls: 4,
    when: "as the person types, picks a model or a Bot, or sends: their own draft, and a sent message kept until the server has it (localStorage, or the tab's sessionStorage in a browser without Web Locks)",
  },
  "app/src/components/chief-of-staff/time-zone-notice.tsx": {
    calls: 1,
    when: "a person dismisses a notice",
  },
  "app/src/components/delivery/reaching-you.tsx": {
    calls: 1,
    when: "a person asks for a text (sessionStorage)",
  },
  "app/src/components/edition/business-link.tsx": {
    calls: 1,
    when: "a person dismisses a link (sessionStorage)",
  },
  "app/src/components/layout/detail-panel.tsx": {
    calls: 1,
    when: "a person drags a pane's width",
  },
  "app/src/components/layout/licence-banner.tsx": {
    calls: 1,
    when: "a person dismisses a banner (sessionStorage)",
  },
  "app/src/lib/licence/today.ts": {
    calls: 1,
    when: "a person dismisses a banner, or asks for more time",
  },
  "app/src/components/layout/desktop-download-banner.tsx": {
    calls: 1,
    when: "a person dismisses a banner",
  },
  "app/src/components/layout/new-version-banner.tsx": {
    calls: 1,
    when: "a person dismisses a banner",
  },
  "app/src/components/layout/sidebar-shell.tsx": {
    calls: 2,
    when: "a person opens, shuts or drags the sidebar",
  },
  "app/src/components/notifications/notify-prompt.tsx": {
    calls: 1,
    when: "once, when the prompt is answered",
  },
  "app/src/components/theme-provider.tsx": {
    calls: 1,
    when: "a person picks a theme",
  },
  "app/src/lib/account-deletion/being-deleted.ts": {
    calls: 1,
    when: "once, as an account is deleted",
  },
  "app/src/lib/artifacts/comments/draft.ts": {
    calls: 1,
    when: "as the person types a comment, their own draft",
  },
  "app/src/lib/auth/hosted.ts": {
    calls: 1,
    when: "once, as OpenBot Cloud sends a visitor with an ad click too long to carry to sign in (sessionStorage)",
  },
  "app/src/lib/auth/kept-typing.ts": {
    calls: 1,
    when: "once, as a sign-in renews over unsent words",
  },
  "app/src/lib/auth/renewal.ts": { calls: 2, when: "once per sign-in renewal" },
  "app/src/lib/auth/return-address.ts": {
    calls: 1,
    when: "once, before a trip to sign in (sessionStorage)",
  },
  "app/src/lib/auth/was-signed-in.ts": { calls: 1, when: "once, at sign-in" },
  "app/src/lib/bot-browser/dev-tools-height.ts": {
    calls: 1,
    when: "a person drags the dev tools' height",
  },
  "app/src/lib/bots/panel.ts": {
    calls: 1,
    when: "a person opens or closes a Bot in the sidebar",
  },
  "app/src/lib/chunk-recovery.ts": {
    calls: 1,
    when: "once, when a new release's code fails to load",
  },
  "app/src/lib/computers/activity.ts": {
    calls: 1,
    when: "a person wipes a computer",
  },
  "app/src/lib/computers/handoff.ts": {
    calls: 1,
    when: "a person hands over a computer (sessionStorage)",
  },
  "app/src/lib/connections/connect-press.ts": {
    calls: 1,
    when: "a person presses Connect for the shared account, which opens a new tab: a one-time note for that tab",
  },
  "app/src/lib/copilot/bot-thread.ts": {
    calls: 1,
    when: "a person sends the first message of a Bot's conversation: its thread's id",
  },
  "app/src/lib/copilot/carry-on-group.ts": {
    calls: 1,
    when: "a person presses Continue",
  },
  "app/src/lib/copilot/check-in-offer-tool.tsx": {
    calls: 1,
    when: "a person declines an offer",
  },
  "app/src/lib/copilot/kept-transcripts.ts": {
    calls: 2,
    when: "a recent conversation's content changed, at rest (left, or a turn over), to IndexedDB (kept-reads-store.ts): its entry and the index",
  },
  "app/src/lib/copilot/stopped-dismissed.ts": {
    calls: 1,
    when: "a person dismisses a notice",
  },
  "app/src/lib/deployment/remembered-design.ts": {
    calls: 1,
    when: "the server's answer on the new design differs from the one kept for the person in the organization, or they work in another organization than last time: a few bytes",
  },
  "app/src/lib/hidden-allowances.ts": {
    calls: 1,
    when: "a person hides an allowance",
  },
  "app/src/lib/history-trail.ts": {
    calls: 2,
    when: "on navigation, a short trail (sessionStorage)",
  },
  "app/src/lib/home-field.ts": {
    calls: 2,
    when: "once, an intro flag (sessionStorage)",
  },
  "app/src/lib/models/picker-mode.ts": {
    calls: 2,
    when: "a person switches the model picker's mode",
  },
  "app/src/lib/moves/use-moved-apps.ts": {
    calls: 1,
    when: "a person moves an app (sessionStorage)",
  },
  "app/src/lib/notices.ts": { calls: 1, when: "a person reads their notices" },
  "app/src/lib/onboarding/attempt.ts": {
    calls: 1,
    when: "an onboarding step is shown or reported, with the attempt's last-seen time (sessionStorage)",
  },
  "app/src/lib/organizations/invitation-link.ts": {
    calls: 1,
    when: "once, an invitation opened (sessionStorage)",
  },
  "app/src/lib/organizations/seat.ts": {
    calls: 1,
    when: "a person drafts a seat (sessionStorage)",
  },
  "app/src/lib/persisted-reads.ts": {
    calls: 1,
    when: "a kept list's answer changed, to IndexedDB (kept-reads-store.ts)",
  },
  "app/src/lib/plan/card-needed.ts": {
    calls: 1,
    when: "once per announcement",
  },
  "app/src/lib/plan/heads-up.ts": { calls: 1, when: "once per heads-up" },
  "app/src/lib/planning/work-panels.ts": {
    calls: 1,
    when: "once per press that shows or hides the work panels",
  },
  "app/src/lib/plugins/connect-return.ts": {
    calls: 1,
    when: "once, before connecting an app (sessionStorage)",
  },
  "app/src/lib/plugins/consent-handoff.ts": {
    calls: 1,
    when: "once per consent hand-off",
  },
  "app/src/lib/requests/dock-memory.ts": {
    calls: 1,
    when: "once each time the decision dock's selected request changes",
  },
  "app/src/lib/sections.tsx": {
    calls: 1,
    when: "a conversation opens and its path differs from the last one saved for this account and organization (sessionStorage)",
  },
  "app/src/lib/settings/conversation-view.ts": {
    calls: 1,
    when: "a person picks a conversation view",
  },
  "app/src/lib/sidebar-layout/device.ts": {
    calls: 1,
    when: "a person shows or hides Bot names, folds a section or picks a list's filter in the new design",
  },
  "app/src/lib/support-access/session-memory.ts": {
    calls: 1,
    when: "a tab enters, sees live or leaves a support session, only when that changes",
  },
  "app/src/lib/voice/outbox.ts": {
    calls: 1,
    when: "once, as a voice call ends",
  },
  "app/src/lib/web-push/browser.ts": {
    calls: 1,
    when: "once, this browser's id",
  },
  "app/src/lib/what-if/handover.ts": {
    calls: 1,
    when: "once per what-if hand-over (sessionStorage)",
  },
  "app/src/skins/openduet/menu-sheet.tsx": {
    calls: 1,
    when: "a person opens or shuts a menu",
  },
  "app/src/skins/openduet/tasks-screen.tsx": {
    calls: 1,
    when: "a person picks a tasks view",
  },
  "app/src/skins/openfuse/chosen-bot.ts": {
    calls: 1,
    when: "a person picks a Bot",
  },
  "app/src/skins/store.ts": { calls: 1, when: "a skin is chosen" },
  "desktop/src/thisComputer.ts": {
    calls: 1,
    when: "a person chooses this computer",
  },
};

function sources(): string[] {
  const listed = Bun.spawnSync(
    ["git", "ls-files", "app/src", "desktop/src", "shared"],
    { cwd: ROOT },
  );
  return listed.stdout
    .toString()
    .split("\n")
    .filter(
      (file) =>
        /\.(ts|tsx)$/.test(file) &&
        !/\.test\.tsx?$/.test(file) &&
        !file.includes("/tests/") &&
        !file.startsWith("app/src/lib/api/generated/"),
    );
}

/** Every import of a persister that saves on every change, with its line. */
function persisters(texts: Record<string, string>): Offence[] {
  return Object.entries(texts).flatMap(([file, text]) =>
    linesOf(text, new RegExp(SAVE_ON_EVERY_CHANGE.source, "g")).map((line) => ({
      file,
      line,
      rule: "imports a persister that saves on every change to the app's data: save a kept list when its answer changes (lib/persisted-reads.ts)",
    })),
  );
}

/**
 * Every file whose Web Storage writes differ from WRITERS: one not listed, one with more or fewer
 * calls than listed (with the line of each call), and one listed that writes no more.
 */
function unlistedWrites(
  texts: Record<string, string>,
  writers: Record<string, { calls: number }> = WRITERS,
): Offence[] {
  const found: Offence[] = [];
  for (const [file, text] of Object.entries(texts)) {
    const lines = linesOf(text, /\.setItem\(/g);
    const listed = writers[file]?.calls ?? 0;
    // A listed file that writes none is named once, below.
    if (lines.length === listed || lines.length === 0) continue;
    const calls = `${lines.length} .setItem( call${lines.length === 1 ? "" : "s"} (line${lines.length === 1 ? "" : "s"} ${lines.join(", ")})`;
    found.push(
      listed === 0
        ? {
            file,
            rule: `writes Web Storage, ${calls}, and is not listed: list it in WRITERS with what makes it write`,
          }
        : {
            file,
            rule: `${calls}, ${listed} listed in WRITERS: list the new one with what makes it write, or bring the count down`,
          },
    );
  }
  for (const file of Object.keys(writers))
    if (!(file in texts) || !/\.setItem\(/.test(texts[file] ?? ""))
      found.push({
        file,
        rule: "is listed in WRITERS but writes no Web Storage: take it off the list",
      });
  return found;
}

/** Each source's text, by its path from the root. */
function texts(): Record<string, string> {
  return Object.fromEntries(
    sources()
      .filter((file) => file !== "shared/browser-storage.ts")
      .map((file) => [file, readFileSync(join(ROOT, file), "utf8")]),
  );
}

describe("browser storage is written only when something changes", () => {
  const read = texts();

  test("no persister that saves on every change to the app's data", () => {
    expect(offenceList(persisters(read))).toEqual([]);
  });

  test("every place that writes localStorage or sessionStorage is listed with what makes it write", () => {
    expect(offenceList(unlistedWrites(read))).toEqual([]);
  });

  test("it names every file that breaks either rule, with the line of each write, sorted", () => {
    const persister = `import { persistQueryClient } from "@tanstack/react-query-persist-client";\n`;
    expect(
      offenceList(
        persisters({ "app/src/z.ts": persister, "app/src/a.ts": persister }),
      ).map((offence) => offence.split(": ")[0]),
    ).toEqual(["app/src/a.ts:1", "app/src/z.ts:1"]);
    const writes = `const a = 1;\nlocalStorage.setItem("a", "1");\nsessionStorage.setItem("b", "2");\n`;
    expect(
      offenceList(
        unlistedWrites(
          {
            "app/src/z-unlisted.ts": writes,
            "app/src/a-more.ts": writes,
            "app/src/b-gone.ts": "const a = 1;\n",
          },
          {
            "app/src/a-more.ts": { calls: 1 },
            "app/src/b-gone.ts": { calls: 1 },
          },
        ),
      ).map((offence) => offence.split(" listed")[0]),
    ).toEqual([
      "app/src/a-more.ts: 2 .setItem( calls (lines 2, 3), 1",
      "app/src/b-gone.ts: is",
      "app/src/z-unlisted.ts: writes Web Storage, 2 .setItem( calls (lines 2, 3), and is not",
    ]);
  });
});
