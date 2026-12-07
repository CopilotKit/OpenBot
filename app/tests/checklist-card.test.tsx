import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { COMPONENT_GUIDANCE } from "@openbot/shared/bot-prompt";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import { ChecklistCard, GALLERY } from "@/components/gallery/cards";
import { settleReactWork } from "./settle-react-work";

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

/*
 * A Bot answered "list three fixes" with a checklist, every item ticked, and every item drawn struck
 * through: the answer read as crossed out.
 */
const FIXES = {
  title: "Three fixes",
  items: [
    { text: "Raise the connection pool to 20", done: true },
    { text: "Cache the pricing lookup", done: true },
    { text: "Retry the webhook with backoff", done: false },
  ],
};

test("a finished item reads as done, never as crossed out", () => {
  const view = render(<ChecklistCard {...FIXES} />);
  expect(view.container.querySelector(".line-through")).toBeNull();
  for (const item of FIXES.items) {
    const row = view.getByText(item.text).closest("li");
    expect(row?.textContent).toContain(item.done ? "Done" : "To do");
  }
  // No "2 of 3" beside the title: the ticks are the count, and each item says Done or To do.
  expect(view.queryByText("2 of 3")).toBeNull();
});

test("the model is told a checklist is for work to tick off, not for presenting information", () => {
  const checklist = GALLERY.find((entry) => entry.name === "showChecklist");
  const description = checklist?.description.toLowerCase() ?? "";
  expect(description).toContain("tasks");
  expect(description).toMatch(/not .*(information|findings|recommendations)/);
  // The guidance every Bot reads sends no kind of answer to a checklist: what a checklist is for is
  // said on the checklist's own tool, above, and the guidance says only when a component helps.
  const guidance = COMPONENT_GUIDANCE.replace(/\s+/g, " ");
  expect(guidance).not.toMatch(/checklist/i);
});
