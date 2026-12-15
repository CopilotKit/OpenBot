import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { GroupPeopleButton } from "@/components/channels/group-people";
import { ME_PATH, meResponse } from "./accounts-api";
import {
  answerGroupRead,
  conversationPath,
  type GroupFixture,
  noContent,
  problem,
} from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/**
 * Who is in a group, from a button in its top bar: the people in it, taking someone out or leaving,
 * and adding someone by email. It used to float above the composer.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

let people: GroupFixture["people"] = [];
const requests: string[] = [];
/** What was searched for among the organization's members, in order. */
const searched: string[] = [];
const MEMBERS_PATH = "/api/v2/organizations/default/members";
const member = (id: string, email: string, name: string | null) => ({
  id,
  email,
  name,
  image: null,
  role: "member" as const,
  joinedAt: "2026-11-01T09:00:00.000Z",
  removable: true,
  assignableRoles: [],
});
/** The organization's members: who can be added to a group. */
const ORGANIZATION = [
  member("me", "me@example.test", null),
  member("u2", "alex@example.test", "Alex"),
  member("u3", "sam@example.test", "Sam"),
];
/** A write, or a read of the group, kept waiting until the test lets it go. */
type Hold = { promise: Promise<void>; release: () => void };
function hold(): Hold {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}
const server: {
  writes: Hold | null;
  reads: Hold | null;
  refuse: string | null;
} = { writes: null, reads: null, refuse: null };

function serving(initial: GroupFixture["people"]) {
  people = initial;
  requests.length = 0;
  searched.length = 0;
  server.writes = null;
  server.reads = null;
  server.refuse = null;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (method !== "GET") {
      requests.push(`${method} ${url} ${init?.body ?? ""}`);
      if (server.writes) await server.writes.promise;
      if (server.refuse) return problem(403, server.refuse);
      // Adding answers 201 with the person added; taking one out answers with nothing.
      if (
        method === "POST" &&
        url === conversationPath("group-1", "/members")
      ) {
        people = [
          ...people,
          {
            userId: "u3",
            email: "sam@example.test",
            name: "Sam",
            creator: false,
          },
        ];
        return Response.json({ personId: "u3" }, { status: 201 });
      }
      const removed = people.find(
        (person) =>
          url === conversationPath("group-1", `/members/${person.userId}`),
      );
      if (method === "DELETE" && removed) {
        people = people.filter((person) => person !== removed);
        return noContent();
      }
      return problem(404, "Not found.");
    }
    // The organization's members, searched as a name or address is typed to add somebody.
    const asked = new URL(url, "http://openbot.invalid");
    if (asked.pathname === MEMBERS_PATH) {
      searched.push(asked.searchParams.get("search") ?? "");
      const typed = (asked.searchParams.get("search") ?? "").toLowerCase();
      return Response.json({
        members: ORGANIZATION.filter(
          (one) =>
            one.email.includes(typed) ||
            one.name?.toLowerCase().includes(typed),
        ),
        nextCursor: null,
      });
    }
    if (url === ME_PATH) {
      return meResponse({
        user: { id: "me", role: "user", email: "me@example.test" },
      });
    }
    if (server.reads) await server.reads.promise;
    return (
      answerGroupRead(input, init, "group-1", {
        bots: [],
        people,
        messages: [],
      }) ?? problem(404, "Not found.")
    );
  }) as unknown as typeof fetch;
}

function draw() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <GroupPeopleButton channelId="group-1" />
    </QueryClientProvider>,
  );
}

const ME = {
  userId: "me",
  email: "me@example.test",
  name: null,
  creator: true,
};
const ALEX = {
  userId: "u2",
  email: "alex@example.test",
  name: "Alex",
  creator: false,
};

test("the top bar says how many people are in the group", async () => {
  serving([ME, ALEX]);
  const view = draw();
  expect(await view.findByRole("button", { name: "2 people" })).toBeTruthy();
});

test("the creator sees everyone and can take another person out", async () => {
  serving([ME, ALEX]);
  const view = draw();
  fireEvent.click(await view.findByRole("button", { name: "2 people" }));
  expect(await view.findByText("Alex")).toBeTruthy();
  expect(view.getByText("You")).toBeTruthy();
  fireEvent.click(
    view.getByRole("button", { name: "Remove alex@example.test" }),
  );
  await waitFor(() =>
    expect(requests).toContain(
      "DELETE /api/v2/organizations/default/conversations/group-1/members/u2 ",
    ),
  );
});

test("adding someone finds them among the organization's members as they type, and lists them without reopening the dialog", async () => {
  serving([ME, ALEX]);
  const view = draw();
  fireEvent.click(await view.findByRole("button", { name: "2 people" }));
  const user = userEvent.setup({ document });
  await user.type(
    await view.findByRole("combobox", {
      name: "Add a person or a Bot",
    }),
    "a",
  );
  // Alex is in the group already, and says so; Sam is offered, and invited with Invite.
  const alex = await view.findByRole("option", { name: /Alex/ });
  expect(alex.getAttribute("aria-disabled")).toBe("true");
  expect(alex.textContent).toContain("In this group");
  await user.click(await view.findByRole("option", { name: /Sam/ }));
  await user.click(view.getByRole("button", { name: "Invite" }));
  await waitFor(() =>
    expect(requests).toContain(
      'POST /api/v2/organizations/default/conversations/group-1/members {"email":"sam@example.test"}',
    ),
  );
  expect(await view.findByText("Sam")).toBeTruthy();
  // Only the organization's own members were searched.
  expect(searched).toContain("a");
});

/** Open the dialog and choose Sam from the typeahead, with the server held as the test set it. */
async function chooseSam(view: ReturnType<typeof draw>) {
  fireEvent.click(await view.findByRole("button", { name: "2 people" }));
  const user = userEvent.setup({ document });
  await user.type(
    await view.findByRole("combobox", { name: "Name or email" }),
    "sam",
  );
  const sam = await view.findByRole("option", { name: /^Sam,/ });
  server.writes = hold();
  await user.click(sam);
}

test("someone added is listed from the press, said to be on the way until the server has added them", async () => {
  serving([ME, ALEX]);
  const view = draw();
  await chooseSam(view);
  // The server hasn't answered: Sam is listed, and the row says it is still being done.
  expect(await view.findByText("Sam")).toBeTruthy();
  expect(view.getByText("Adding…")).toBeTruthy();
  expect(requests).toHaveLength(1);
  // The server adds them; the group's read after it is still out, and Sam stays, added.
  server.reads = hold();
  server.writes?.release();
  await waitFor(() => expect(view.queryByText("Adding…")).toBeNull());
  expect(view.getByText("Sam")).toBeTruthy();
  server.reads.release();
});

test("someone the server refuses to add leaves the list again, and the dialog says why", async () => {
  serving([ME, ALEX]);
  const view = draw();
  await chooseSam(view);
  expect(await view.findByText("Sam")).toBeTruthy();
  server.refuse = "Sam can't be added to this group.";
  server.writes?.release();
  expect(
    (await view.findByRole("alert")).textContent?.includes(
      "Sam can't be added to this group.",
    ),
  ).toBe(true);
  expect(view.queryByText("Sam")).toBeNull();
  expect(view.getByText("Alex")).toBeTruthy();
});

test("someone taken out stays listed until the server has taken them out, and leaves without waiting for the group to be read again", async () => {
  serving([
    ME,
    ALEX,
    { ...ALEX, userId: "u3", email: "sam@example.test", name: "Sam" },
  ]);
  const view = draw();
  fireEvent.click(await view.findByRole("button", { name: "3 people" }));
  await view.findByText("Alex");
  server.writes = hold();
  fireEvent.click(
    view.getByRole("button", { name: "Remove alex@example.test" }),
  );
  // Still in the group until the server says so: listed, its button waiting, and only its own.
  await waitFor(() =>
    expect(
      (
        view.getByRole("button", {
          name: "Remove alex@example.test",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true),
  );
  expect(
    (
      view.getByRole("button", {
        name: "Remove sam@example.test",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(false);
  server.reads = hold();
  server.writes.release();
  await waitFor(() => expect(view.queryByText("Alex")).toBeNull());
  expect(view.getByText("Sam")).toBeTruthy();
  server.reads.release();
});

test("someone the server refuses to take out stays listed, and the dialog says why", async () => {
  serving([ME, ALEX]);
  const view = draw();
  fireEvent.click(await view.findByRole("button", { name: "2 people" }));
  await view.findByText("Alex");
  server.writes = hold();
  server.refuse = "Only the person who started this group can take people out.";
  fireEvent.click(
    view.getByRole("button", { name: "Remove alex@example.test" }),
  );
  server.writes.release();
  expect(
    (await view.findByRole("alert")).textContent?.includes(
      "Only the person who started this group can take people out.",
    ),
  ).toBe(true);
  expect(view.getByText("Alex")).toBeTruthy();
  expect(
    (
      view.getByRole("button", {
        name: "Remove alex@example.test",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(false);
});
