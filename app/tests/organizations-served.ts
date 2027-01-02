/**
 * THE PERSON'S ORGANIZATIONS, AS THE SERVER LISTS THEM, FOR EVERY FAKE SERVER IN THESE TESTS.
 *
 * The app reads which organization it works in from the server's list of the person's
 * organizations (`GET /api/v2/people/me/organizations`, `ownOrganizations` in
 * src/lib/organizations/queries.ts), and follows the one marked active. A fake that answers that list
 * with 404 is an OpenBot that keeps one organization, `default`; one that marks another active is a
 * switch made in another window. Either way the app moves the window and clears what it knew, and
 * every request after that goes to another organization than the one the test serves: the test then
 * passes or fails by accident (learning-offered.test.tsx did, 1 January 2027).
 *
 * So every fake answers the list here, the one place it is written: each organization the test
 * serves, the one the person works in marked active, as the server does (api/openapi.yaml,
 * `Organization.active`). And every request the fake is given is checked: one addressed to an
 * organization the fake doesn't serve fails the test (`notServed`, checked after each test by
 * app/tests/preload.ts, and from a real browser's page through the binding
 * app/tests/renderer-crash.ts gives every context). scripts/organizations-served.test.ts fails a
 * test file that writes the list by hand.
 *
 * Plain code with no test runner in it, so it runs in a happy-dom test, a fixture bundled into a
 * real browser's page, and a Playwright test's `page.route`.
 */

import type { Organization, OrganizationPage } from "@/lib/api/generated/model";
import { currentOrganizationId } from "@/lib/organizations/current";

/** The address of the person's organizations. */
export const MY_ORGANIZATIONS_PATH = "/api/v2/people/me/organizations";

/**
 * The one address under an organization every OpenBot answers at `default` to anybody: the
 * deployment's facts, which the app reads there as nobody while it doesn't know the organization,
 * and after a sign-out (`asNobody`, src/lib/deployment/queries.ts). The window moving to `default`
 * is still caught, by the organization it works in.
 */
const ANSWERED_TO_ANYBODY = "/api/v2/organizations/default/deployment";

/** One organization a fake serves: its id, and whatever else the test says of it. */
export type ServedOrganization = Pick<Organization, "id"> &
  Partial<Omit<Organization, "id" | "active">>;

export type OrganizationsServedOptions = {
  /** The server's verdict on whether the person may create another organization. False if unsaid. */
  canCreate?: boolean;
  /**
   * The organization the session works in, which the list marks active. Unsaid, it is the one the
   * window works in (`currentOrganizationId`) where the fake serves it, else the first listed: a
   * test that put the window in an organization serves it as the one worked in.
   */
  active?: () => string | undefined;
  /**
   * Organizations the fake answers for that the list doesn't name: one the person was removed from,
   * or another that refuses them. Requests to these are the test's own, not the window moving.
   */
  others?: readonly string[];
};

/** Every request addressed to an organization a fake doesn't serve, since the last check. */
const elsewhere: string[] = [];

/**
 * Where a page in a real browser reports such a request: a binding every browser context gets
 * (app/tests/renderer-crash.ts), which puts it in the test process's `elsewhere`.
 */
export const NOT_SERVED_BINDING = "__openbotOrganizationNotServed";

/** Note a request addressed to an organization the fake doesn't serve. */
export function noteNotServed(url: string): void {
  const binding: unknown = Reflect.get(globalThis, NOT_SERVED_BINDING);
  if (typeof binding === "function") {
    // In a real browser's page: to the test's process, which checks it after the test.
    void binding(url);
    return;
  }
  elsewhere.push(url);
}

/** Every request addressed to an organization a fake didn't serve since the last call, and forget them. */
export function takeNotServed(): string[] {
  return elsewhere.splice(0);
}

/** The organization a request's address names, if any. */
function addressedTo(pathname: string): string | undefined {
  return /^\/api\/v2\/organizations\/([^/]+)(?:\/|$)/.exec(pathname)?.[1];
}

/** A fake server's answer to the person's organizations, and its check of every other request. */
export class OrganizationsServed {
  private readonly listed: () => readonly ServedOrganization[];
  private readonly options: OrganizationsServedOptions;
  /** Every organization the list has named, so one the person has since left is still the fake's. */
  private readonly known = new Set<string>();

  constructor(
    organizations:
      | readonly ServedOrganization[]
      | (() => readonly ServedOrganization[]),
    options: OrganizationsServedOptions = {},
  ) {
    this.listed =
      typeof organizations === "function" ? organizations : () => organizations;
    this.options = options;
    // The list itself is read when asked for: a test's own state may not be there yet.
    for (const id of options.others ?? []) this.known.add(id);
  }

  /** The organizations listed now. */
  private current(): readonly ServedOrganization[] {
    const listed = this.listed();
    for (const one of listed) this.known.add(one.id);
    return listed;
  }

  /** The organization the session works in now. */
  activeId(): string | undefined {
    const listed = this.current();
    if (this.options.active) return this.options.active();
    const worksIn = currentOrganizationId();
    if (listed.some((one) => one.id === worksIn)) return worksIn;
    return listed[0]?.id;
  }

  /** The server's answer to `GET /api/v2/people/me/organizations`. */
  page(): OrganizationPage {
    const active = this.activeId();
    return {
      organizations: this.current().map((one) => ({
        slug: one.id,
        name: one.id,
        role: "owner",
        personal: false,
        ...one,
        active: one.id === active,
      })),
      canCreate: this.options.canCreate ?? false,
      nextCursor: null,
    };
  }

  /** Whether the fake answers for `id`. */
  serves(id: string): boolean {
    this.current();
    return this.known.has(id);
  }

  /**
   * Check a request the fake was given, and answer it when it is the person's organizations. Give it
   * every request, first, as `fetch` was given it. Two things fail the test after it
   * (app/tests/preload.ts): the window working in an organization the fake doesn't serve, where the
   * app runs beside the fake (a happy-dom test, a fixture in a page), and a request addressed to one.
   */
  answer(
    input: string | URL | { url: string; method?: string },
    init: { method?: string } = {},
  ): OrganizationPage | undefined {
    const url = typeof input === "object" && "url" in input ? input.url : input;
    const method = (
      init.method ??
      (typeof input === "object" && "method" in input ? input.method : "GET") ??
      "GET"
    ).toUpperCase();
    const address = new URL(String(url), "http://openbot.invalid");
    const asked = `${method} ${address.pathname}`;
    const id = addressedTo(address.pathname);
    // Only where the app's own `current` is this one: a page's app is another's in a Playwright test.
    const worksIn =
      typeof document === "undefined" ? undefined : currentOrganizationId();
    if (worksIn !== undefined && !this.serves(worksIn))
      noteNotServed(`${asked} (the window works in ${worksIn})`);
    else if (
      id !== undefined &&
      address.pathname !== ANSWERED_TO_ANYBODY &&
      !this.serves(decodeURIComponent(id))
    )
      noteNotServed(asked);
    if (address.pathname === MY_ORGANIZATIONS_PATH && method === "GET")
      return this.page();
    return undefined;
  }
}
