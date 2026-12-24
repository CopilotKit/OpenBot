import { describe, expect, test } from "bun:test";
import type { AssistantImport, ReconnectApp } from "@/lib/api/generated/model";
import {
  appsToReconnect,
  cameFrom,
  connectedWhere,
  importedApps,
} from "@/lib/moves/imported-apps";
import { stillToReconnect } from "@/lib/moves/moved-apps";

/**
 * The rules behind the apps an import from another assistant (ChatGPT, Claude, Grok Bot) left to
 * connect again, on the same list as a move's: which imports count, an app listed twice is one
 * app, and what the list and its notices say about where the apps were connected.
 */

const gmail: ReconnectApp = {
  appId: "composio-gmail",
  appName: "Gmail",
  importedFrom: "ChatGPT",
};
const notion: ReconnectApp = {
  appId: "notion",
  appName: "Notion",
  importedFrom: "ChatGPT",
};
const linear: ReconnectApp = { appId: "composio-linear", appName: "Linear" };

function assistantImport(
  id: string,
  status: AssistantImport["status"],
  reconnect: ReconnectApp[],
  sourceName = "ChatGPT",
): AssistantImport {
  return {
    id,
    status,
    source: "chatgpt",
    sourceName,
    reconnect,
  } as AssistantImport;
}

describe("the apps imports from other assistants listed", () => {
  test("only finished imports count, and an app two imports listed is one app, the newest's", () => {
    const apps = importedApps([
      assistantImport("newest", "imported", [
        { ...gmail, importedFrom: "Claude" },
      ]),
      assistantImport("running", "importing", [linear]),
      assistantImport("broken", "failed", [linear]),
      assistantImport("older", "imported", [gmail, notion]),
    ]);
    expect(apps.map((app) => [app.appId, app.importedFrom])).toEqual([
      ["composio-gmail", "Claude"],
      ["notion", "ChatGPT"],
    ]);
  });

  test("an app that doesn't say where it came from takes its import's source", () => {
    const [app] = importedApps([
      assistantImport("grok", "imported", [linear], "Grok Bot"),
    ]);
    expect(app?.importedFrom).toBe("Grok Bot");
    expect(cameFrom(app ?? linear)).toBe("From Grok Bot");
  });

  test("a move's app and an import's are one list, an app both listed once, as the move's", () => {
    const moved: ReconnectApp = {
      appId: "notion",
      appName: "Notion",
      accountLabel: "sam@example.com",
    };
    expect(appsToReconnect([moved], [gmail, notion])).toEqual([moved, gmail]);
  });
});

describe("what the list says about where its apps were connected", () => {
  test("a move's apps, one assistant's, or several places", () => {
    expect(connectedWhere([{}, {}])).toBe("in OpenBot on your computer");
    expect(connectedWhere([gmail, notion])).toBe("in ChatGPT");
    expect(connectedWhere([gmail, {}])).toBe("where you worked before");
    expect(connectedWhere([gmail, { ...notion, importedFrom: "Claude" }])).toBe(
      "where you worked before",
    );
    expect(cameFrom({})).toBeNull();
  });

  test("the count names the move only where a move listed every app", () => {
    expect(stillToReconnect(2, [{}, {}])).toBe(
      "2 connectors from your move still need reconnecting",
    );
    expect(stillToReconnect(1)).toBe(
      "1 connector from your move still needs reconnecting",
    );
    expect(stillToReconnect(2, [gmail, {}])).toBe(
      "2 connectors still need reconnecting",
    );
    expect(stillToReconnect(1, [gmail])).toBe(
      "1 connector still needs reconnecting",
    );
  });
});
