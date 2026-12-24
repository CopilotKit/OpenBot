import { createFileRoute } from "@tanstack/react-router";
import { WindowSignedIn } from "@/components/desktop/window-signed-in";

/**
 * Where OpenBot Desktop brings its window once the person signed in in their own browser, with a
 * one-time code after `#`. Not behind sign-in: this is where the window gets its sign-in. See
 * `WindowSignedIn`.
 */
export const Route = createFileRoute("/desktop/signed-in")({
  component: WindowSignedIn,
});
