import { createRoot } from "react-dom/client";

/**
 * The app as `boot-screen.test.ts` serves it: React drawing into `#root`, as `main.tsx` does, and
 * nothing else. What the screen before the app reacts to is the first thing drawn there.
 */
const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <main data-app="" style={{ padding: "2rem" }}>
      OpenBot is up
    </main>,
  );
