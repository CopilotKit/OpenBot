import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import { PageIntro, PageSection } from "@/components/layout/page-parts";
import { settleReactWork } from "./settle-react-work";

/*
 * A page or section intro is one sentence; the longer explanation sits behind "Learn more"
 * (openbot-screen-layout, Words Under A Title). Closed, it stays in the page and is hidden until
 * found, so find-in-page still reaches it. A section's count is one number after its title.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

test("an intro with nothing more is the sentence alone", () => {
  const view = render(<PageIntro>Choose when every Bot asks.</PageIntro>);
  expect(view.container.textContent).toBe("Choose when every Bot asks.");
  expect(view.queryByRole("button", { name: "Learn more" })).toBeNull();
});

test("the longer explanation is behind Learn more, and hidden until found", () => {
  const view = render(
    <PageIntro learnMore="The strictest matching rule wins.">
      Rules for one Bot are on that Bot's page.
    </PageIntro>,
  );
  expect(view.getByRole("button", { name: "Learn more" })).toBeTruthy();
  const more = view.getByText("The strictest matching rule wins.");
  expect(more.getAttribute("hidden")).toBe("until-found");
});

test("a section's count follows its title, muted and in tabular figures", () => {
  const view = render(<PageSection count={3} title="Routines" />);
  const heading = view.getByRole("heading", { level: 2 });
  expect(heading.textContent).toBe("Routines3");
  const count = heading.querySelector("[data-slot=page-section-count]");
  expect(count?.getAttribute("class")?.split(/\s+/)).toEqual(
    expect.arrayContaining(["text-muted-foreground", "tabular-nums"]),
  );
});
