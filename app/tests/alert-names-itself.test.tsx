import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, cleanup, render } from "@testing-library/react";
import { useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { settleReactWork } from "./settle-react-work";

/**
 * The rule the Alert primitive keeps: an alert is named by its title, and only by it. With no title
 * it has no name (never a name pointing at nothing), a name the caller gives wins, and a title that
 * comes or goes takes the name with it. The screens' own notices are proved on the Computer page
 * (computer-retention-notice.test.tsx).
 */

beforeAll(() => {
  GlobalRegistrator.register();
});

afterEach(() => {
  cleanup();
});

afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

test("an alert with a title is named by it", () => {
  const view = render(
    <Alert>
      <AlertTitle>Pipeline Bot isn't available to you</AlertTitle>
      <AlertDescription>
        Ask Ana Ruiz to share it with you again.
      </AlertDescription>
    </Alert>,
  );
  expect(
    view.getByRole("alert", { name: "Pipeline Bot isn't available to you" }),
  ).toBeTruthy();
});

test("an alert without a title has no name, and points at nothing", () => {
  const view = render(
    <Alert>
      <AlertDescription>Saved.</AlertDescription>
    </Alert>,
  );
  expect(view.getByRole("alert").getAttribute("aria-labelledby")).toBeNull();
});

test("a name the caller gives wins over the title", () => {
  const view = render(
    <Alert aria-label="Update">
      <AlertTitle>A new OpenBot is ready</AlertTitle>
    </Alert>,
  );
  const alert = view.getByRole("alert", { name: "Update" });
  expect(alert.getAttribute("aria-labelledby")).toBeNull();
});

test("a title with an id of its own names the alert by that id", () => {
  const view = render(
    <Alert role="status">
      <AlertTitle id="own-title">Proactivity is off</AlertTitle>
    </Alert>,
  );
  const status = view.getByRole("status", { name: "Proactivity is off" });
  expect(status.getAttribute("aria-labelledby")).toBe("own-title");
});

function Toggled() {
  const [titled, setTitled] = useState(true);
  return (
    <>
      <button onClick={() => setTitled((now) => !now)} type="button">
        Toggle
      </button>
      <Alert>
        {titled ? <AlertTitle>Connection lost</AlertTitle> : null}
        <AlertDescription>Trying again.</AlertDescription>
      </Alert>
    </>
  );
}

test("a title that goes takes the name with it", async () => {
  const view = render(<Toggled />);
  expect(view.getByRole("alert", { name: "Connection lost" })).toBeTruthy();
  await act(async () => {
    view.getByRole("button", { name: "Toggle" }).click();
  });
  expect(view.queryByText("Connection lost")).toBeNull();
  expect(view.getByRole("alert").getAttribute("aria-labelledby")).toBeNull();
});
