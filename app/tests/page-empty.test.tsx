import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import { IconKey } from "@/components/icons";
import { PageEmpty } from "@/components/layout/page-parts";
import { settleReactWork } from "./settle-react-work";

/*
 * An empty list is a card the shape of the row that will be there, as the design draws it: the
 * row's card with its fill left out, its icon on the row's tile, its button at the row's end, and
 * no pattern behind it. How it measures in a real browser is empty-card-browser.test.tsx's.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function renderEmpty(withAction = false) {
  return render(
    <PageEmpty
      action={withAction ? <button type="button">Add key</button> : undefined}
      icon={IconKey}
      title="No keys yet"
    >
      Keys and tokens for your models and apps are kept here.
    </PageEmpty>,
  );
}

const card = (view: ReturnType<typeof render>) => {
  const element = view.container.querySelector("[data-page-empty]");
  if (!element) throw new Error("no empty card");
  return element;
};

test("renders its title and description", () => {
  const view = renderEmpty();
  expect(view.getByText("No keys yet")).not.toBeNull();
  expect(
    view.getByText("Keys and tokens for your models and apps are kept here."),
  ).not.toBeNull();
});

test("is a row's card with no fill and no pattern", () => {
  const view = renderEmpty();
  const element = card(view);
  expect(element.getAttribute("data-slot")).toBe("item");
  expect(element.getAttribute("data-variant")).toBe("card");
  const classes = element.className.split(/\s+/);
  expect(classes).toContain("bg-transparent");
  expect(classes).not.toContain("bg-card");
  expect(view.container.querySelector(".empty-pattern")).toBeNull();
});

test("carries its icon on the row's tile and its words in the row's slots", () => {
  const element = card(renderEmpty());
  expect(
    element.querySelector("[data-slot=item-media][data-variant=icon] svg"),
  ).not.toBeNull();
  expect(element.querySelector("[data-slot=item-title]")?.textContent).toBe(
    "No keys yet",
  );
  expect(
    element.querySelector("[data-slot=item-description]")?.textContent,
  ).toBe("Keys and tokens for your models and apps are kept here.");
});

test("puts its button at the row's end, after its words", () => {
  const element = card(renderEmpty(true));
  const parts = [...element.children].map((child) =>
    child.getAttribute("data-slot"),
  );
  expect(parts).toEqual(["item-media", "item-content", "item-actions"]);
  expect(
    element.querySelector("[data-slot=item-actions] button")?.textContent,
  ).toBe("Add key");
});
