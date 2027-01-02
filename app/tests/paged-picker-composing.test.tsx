import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { PagedPicker } from "@/components/filters/paged-picker";
import { settleReactWork } from "./settle-react-work";

/**
 * The keys an input method uses to build a character do not drive the searchable filter list.
 *
 * Enter confirms the character being built and the arrows move through its candidates. Chromium
 * marks those keydowns `isComposing`, and WebKit sends the confirming Enter with the key code 229.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://openbot.invalid/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

test("a filter's search box leaves the keys of a composing character to the input method", async () => {
  const chosen: string[] = [];
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <PagedPicker
        label="Bots"
        noMatch={(typed) => `No Bot matches ${typed}`}
        nothingYet="No Bots yet"
        onChoose={(option) => chosen.push(option.value)}
        placeholder="Search Bots"
        queryFor={(search) => ({
          queryKey: ["bots", search] as const,
          queryFn: async () => ["research", "support"],
          initialPageParam: "",
          getNextPageParam: () => undefined,
        })}
        selected={[]}
        toOptions={(page: string[]) =>
          page.map((name) => ({ value: name, label: name }))
        }
      />
    </QueryClientProvider>,
  );

  const box = view.getByRole("combobox", { name: "Search Bots" });
  await view.findByRole("option", { name: "research" });
  const highlighted = () => box.getAttribute("aria-activedescendant");
  const first = highlighted();
  expect(first).toBeTruthy();

  // Both shapes of a composing press: Chromium's, then WebKit's. None is taken by the box, so
  // none has its default prevented.
  for (const init of [
    { isComposing: true },
    { keyCode: 229 },
  ] as KeyboardEventInit[]) {
    for (const key of ["ArrowDown", "Enter"]) {
      await act(async () => {
        expect(fireEvent.keyDown(box, { key, ...init })).toBe(true);
      });
    }
  }
  expect(chosen).toEqual([]);
  expect(highlighted()).toBe(first);

  // An ordinary Enter still chooses the highlighted entry.
  await act(async () => {
    fireEvent.keyDown(box, { key: "Enter", keyCode: 13 });
  });
  expect(chosen).toEqual(["research"]);
});
