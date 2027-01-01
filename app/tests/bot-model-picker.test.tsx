import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Toaster, toast } from "@/components/ui/toast";
import { PICKER_MODE_STORAGE_KEY } from "@/lib/models/picker-mode";
import type { ConversationModel, ModelCatalogue } from "@/lib/models/queries";
import {
  useConversationModel,
  usePickerCatalogue,
} from "@/lib/models/run-model";
import { queryClient } from "@/query-client";
import {
  catalogueBody,
  catalogueView,
  modelChoiceConversation,
  problemResponse,
} from "./models-api";
import { mockModuleForThisFile } from "./module-mock";
import { settleReactWork } from "./settle-react-work";
import { vendoredMarkFor } from "./vendored-marks";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

await mockModuleForThisFile("@/lib/marks", () => ({
  markFor: vendoredMarkFor,
}));
// After the stub: a static import is hoisted and would load the real marks module first.
const { ModelPicker } = await import(
  "@/components/channels/composer/model-picker"
);

/*
 * BOT ADMIN IN A CONVERSATION'S MODEL PICKER. Where a conversation's Bot allows only some models, the
 * server lists only those for that conversation (getModelCatalogue with `conversation`), and refuses
 * a save of any other with BOT_MODEL_NOT_ALLOWED. The picker shows only what the server returns for
 * its conversation, and a refused save says the server's reason and reads the list again, so the
 * model drops out of the picker. As Claude Code's `availableModels` hides a model from /model and
 * rejects a switch to it (https://code.claude.com/docs/en/model-config).
 *
 * `fetch` is a fake of the two routes that behaves as the server does: the organization's list
 * without `conversation`, the Bot's list with it, and the refusal for a model off the Bot's list.
 */

const CONVERSATION = "conversation-deal-desk";
const REFUSAL =
  "Deal Desk doesn't allow that model. Pick another one, or ask one of its Bot admins to allow it.";

const everything: ModelCatalogue = {
  provider: "openai",
  source: "openai",
  exposure: "all",
  default: "gpt-5.5",
  choosable: true,
  models: [
    { id: "gpt-6.1-terra", label: "GPT-6.1 Terra", vendor: "openai" },
    { id: "gpt-6-sol", label: "GPT-6 Sol", vendor: "openai" },
    { id: "gpt-5.5", label: "GPT-5.5", vendor: "openai" },
    { id: "gpt-4o", label: "GPT-4o", vendor: "openai" },
  ],
};

const originalFetch = globalThis.fetch;
/** The models the conversation's Bot allows: a Bot admin changes it under an open tab. */
let botAllows = new Set(["gpt-5.5", "gpt-6-sol"]);
let saved: ConversationModel = { model: null, effort: null };
/** The `conversation` each catalogue read named, or null for the organization's list. */
let catalogueReads: (string | null)[] = [];

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  globalThis.fetch = Object.assign(
    async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost/");
      if (catalogueView(url) === "offered") {
        const conversation = url.searchParams.get("conversation");
        catalogueReads.push(conversation);
        return Response.json(
          catalogueBody(
            conversation === CONVERSATION
              ? {
                  ...everything,
                  models: everything.models.filter((one) =>
                    botAllows.has(one.id),
                  ),
                }
              : everything,
          ),
        );
      }
      const channelId = modelChoiceConversation(url.pathname);
      if (channelId !== CONVERSATION)
        return Response.json({ error: "not served" }, { status: 404 });
      if (init?.method === "PUT") {
        const pick = JSON.parse(String(init.body)) as ConversationModel;
        if (pick.model !== null && !botAllows.has(pick.model))
          return problemResponse(403, "BOT_MODEL_NOT_ALLOWED", REFUSAL);
        saved = { model: pick.model, effort: pick.effort };
      }
      return Response.json(saved);
    },
    { preconnect: originalFetch.preconnect },
  );
});
beforeEach(() => window.localStorage.setItem(PICKER_MODE_STORAGE_KEY, "all"));
afterEach(() => {
  cleanup();
  toast.close("conversation-model-save");
  queryClient.clear();
  botAllows = new Set(["gpt-5.5", "gpt-6-sol"]);
  saved = { model: null, effort: null };
  catalogueReads = [];
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

/** A conversation's composer picker, wired as `channel-chat.tsx` wires it. */
function Conversation() {
  const models = usePickerCatalogue({ conversationId: CONVERSATION });
  const run = useConversationModel(CONVERSATION, models.data);
  return (
    <ModelPicker
      catalogue={models.data}
      onChange={run.choose}
      saving={run.saving}
      value={run.value}
    />
  );
}

function renderConversation() {
  return render(
    <QueryClientProvider client={queryClient}>
      <Toaster>
        <Conversation />
      </Toaster>
    </QueryClientProvider>,
  );
}

test("a conversation's picker lists only what the server returns for that conversation", async () => {
  const view = renderConversation();
  const user = userEvent.setup({ document });
  await user.click(await view.findByRole("combobox", { name: /GPT-5\.5/ }));
  const popup = await view.findByRole("dialog");

  expect(within(popup).getByRole("option", { name: "GPT-6 Sol" })).toBeTruthy();
  // The default, tagged as the default.
  expect(
    within(popup).getByRole("option", { name: "GPT-5.5 Default" }),
  ).toBeTruthy();
  expect(
    within(popup).queryByRole("option", { name: /GPT-6\.1 Terra/ }),
  ).toBeNull();
  expect(within(popup).queryByRole("option", { name: /GPT-4o/ })).toBeNull();
  expect(within(popup).getAllByRole("option")).toHaveLength(2);
  // It asked for this conversation's list, never the organization's.
  expect(catalogueReads).toEqual([CONVERSATION]);
});

test("a save the Bot no longer allows says the server's reason, keeps the old pick, and drops the model from the picker", async () => {
  const view = renderConversation();
  const user = userEvent.setup({ document });
  await user.click(await view.findByRole("combobox", { name: /GPT-5\.5/ }));

  // A Bot admin takes Sol off the Bot's list while the picker is open.
  botAllows = new Set(["gpt-5.5"]);
  await user.click(
    within(await view.findByRole("dialog")).getByRole("option", {
      name: "GPT-6 Sol",
    }),
  );

  // The server's own sentence, naming the Bot and what to do next.
  expect(await view.findByText(REFUSAL)).toBeTruthy();
  expect(saved).toEqual({ model: null, effort: null });
  await view.findByRole("combobox", { name: /GPT-5\.5/ });
  // The list is read again for the conversation, and Sol is gone from it.
  await waitFor(() =>
    expect(catalogueReads).toEqual([CONVERSATION, CONVERSATION]),
  );
  await user.click(await view.findByRole("combobox", { name: /GPT-5\.5/ }));
  // The toast is a dialog too: look in the picker's list itself.
  expect(
    await view.findByRole("option", { name: "GPT-5.5 Default" }),
  ).toBeTruthy();
  expect(view.queryByRole("option", { name: /GPT-6 Sol/ })).toBeNull();
});
