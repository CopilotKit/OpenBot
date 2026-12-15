import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import { PersonAvatar } from "@/components/organizations/person-avatar";
import { ProviderTile } from "@/components/settings/ai-connection-chooser";
import { providerById } from "@/lib/ai-connection/providers";
import { perceivedText } from "./perceived-text";

/**
 * A face or a mark beside a name is never read as part of the name.
 *
 * A person's initials were read out ahead of their name ("ML Mara Lind") in every list of people,
 * and a test that read a card's raw text failed now and then on "OOpenAI": the provider's letter,
 * drawn where its logo goes, shows on one render and not on the next (CI, 15 Dec 2026). The name
 * beside each says who or what it is; the decoration is hidden from screen readers, and tests read
 * what a person reads.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

test("a person's initials beside their name are not part of the row's name", () => {
  const view = render(
    <button type="button">
      <PersonAvatar
        person={{ name: "Mara Lind", email: "mara@example.test", image: null }}
      />
      Mara Lind
    </button>,
  );
  expect(view.getByRole("button", { name: "Mara Lind" })).toBeTruthy();
});

test("a person with no name or picture has a mark that isn't read either", () => {
  const view = render(
    <button type="button">
      <PersonAvatar person={{ name: null, email: "", image: null }} />
      Someone
    </button>,
  );
  expect(view.getByRole("button", { name: "Someone" })).toBeTruthy();
});

test("a provider's letter beside its name reads as the name alone, drawn or still loading", () => {
  const provider = providerById("anthropic");
  const drawn = render(
    <ul>
      <li>
        <ProviderTile provider={provider} />
        Anthropic
      </li>
    </ul>,
  );
  const row = drawn.getByRole("listitem");
  expect(perceivedText(row)).toBe("Anthropic");
  cleanup();
  // The placeholder a lazily loaded mark shows first: the same name, read the same.
  const loading = render(
    <ul>
      <li>
        <span aria-hidden="true" />
        Anthropic
      </li>
    </ul>,
  );
  expect(perceivedText(loading.getByRole("listitem"))).toBe("Anthropic");
});
