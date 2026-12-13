import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeRow } from "@/components/settings/theme-row";
import { ThemeProvider } from "@/components/theme-provider";
import { setLanguage } from "@/i18n";
import { settleReactWork } from "./settle-react-work";

/**
 * THE APPEARANCE SETTING SPEAKS THE LANGUAGE THE SCREEN IS IN, AND SAYS WHAT IT SAID BEFORE.
 *
 * Settings' first row is the one screen that reads its words from a catalog so far
 * (`src/i18n/locales/`), and it is the whole structure's proof on a real screen: the row draws
 * the same English words, with the same accessible name and the same three choices, so a person
 * sees no change; and when the language changes, the row already on the screen is drawn again in
 * that language without the screen being opened again.
 *
 * Both halves matter. English unchanged is the price of the pattern, and a language drawn without a
 * reload is the whole point of the setting that will pick one.
 */

beforeAll(() => GlobalRegistrator.register());
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});
afterEach(() => {
  cleanup();
  // Every other test in the suite reads English, and this one changed a fact for the whole page.
  act(() => setLanguage("en"));
});

function draw() {
  const user = userEvent.setup({ document });
  const view = render(
    <ThemeProvider>
      <ThemeRow />
    </ThemeProvider>,
  );
  return { user, view };
}

test("the Appearance setting says exactly the English words it said before it had a catalog", async () => {
  const { view } = draw();

  expect(view.getByText("Theme")).toBeTruthy();
  expect(
    view.getByText("System matches your device's light or dark setting."),
  ).toBeTruthy();
  // The trigger's name is what a screen reader reads and what the browser test finds it by.
  expect(view.getByRole("combobox", { name: "Theme" }).textContent).toBe(
    "System",
  );
});

test("a choice picked in the menu is the choice the row shows", async () => {
  const { user, view } = draw();

  const trigger = view.getByRole("combobox", { name: "Theme" });
  await user.click(trigger);
  await user.click(await view.findByRole("option", { name: "Dark" }));

  // The setting's own rule, through the words it now reads from the catalog.
  await waitFor(() => expect(trigger.textContent).toBe("Dark"));
  expect(window.localStorage.getItem("openbot-theme-choice")).toBe("dark");
});

test("the language changes under the row already on the screen, without opening it again", async () => {
  const { view } = draw();
  expect(view.getByRole("combobox", { name: "Theme" })).toBeTruthy();

  act(() => setLanguage("zh"));

  const trigger = await view.findByRole("combobox", { name: "主题" });
  expect(trigger.textContent).toBe("跟随系统");
  expect(view.queryByRole("combobox", { name: "Theme" })).toBeNull();
  expect(
    view.getByText("跟随系统时，用浅色还是深色由这台设备的设置决定。"),
  ).toBeTruthy();

  // The choices were menus drawn from the same keys, so they are in the same language.
  await userEvent.setup({ document }).click(trigger);
  const menu = await view.findByRole("listbox");
  expect(
    within(menu)
      .getAllByRole("option")
      .map((option) => option.textContent),
  ).toEqual(["跟随系统", "浅色", "深色"]);
});
