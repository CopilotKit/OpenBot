import type { render } from "@testing-library/react";
import { waitFor, within } from "@testing-library/react";
import type userEvent from "@testing-library/user-event";

type View = Pick<ReturnType<typeof render>, "findByRole" | "getAllByRole">;
type User = ReturnType<typeof userEvent.setup>;

/**
 * The organization row: the organization being worked in, under "Current organization", which
 * opens the switcher. Named by the organization alone, so it is found by its slot.
 */
export const ORGANIZATION_ROW = Symbol("organization row");

/** The organization row in the open account menu `menu`. */
export function organizationRow(menu: HTMLElement): HTMLElement {
  const row = menu.querySelector<HTMLElement>(
    '[data-slot="organization-switcher"]',
  );
  if (!row) throw new Error("the account menu has no organization row");
  return row;
}

/**
 * Open a submenu of the account menu, which must be open already as `menu`: Help, or the
 * organization row (`ORGANIZATION_ROW`). Returns the submenu's own menu.
 */
export async function openAccountSubmenu(
  view: View,
  user: User,
  menu: HTMLElement,
  name: string | RegExp | typeof ORGANIZATION_ROW,
): Promise<HTMLElement> {
  await user.click(
    name === ORGANIZATION_ROW
      ? organizationRow(menu)
      : within(menu).getByRole("menuitem", { name }),
  );
  return waitFor(() => {
    const submenu = view.getAllByRole("menu").find((one) => one !== menu);
    if (!submenu) throw new Error(`${String(name)} didn't open`);
    return submenu;
  });
}

/**
 * Choose an item in a submenu. By keyboard: happy-dom lays nothing out, so a pointer moving from
 * the submenu's row onto one of its items reads as leaving it, and the submenu closes before the
 * click lands. In a browser a click works (account-menu-submenus.test.tsx).
 */
export async function chooseInSubmenu(user: User, item: HTMLElement) {
  item.focus();
  await user.keyboard("{Enter}");
}
