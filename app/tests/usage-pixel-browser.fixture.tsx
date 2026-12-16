import { QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { UsagePixel } from "@/components/auth/usage-pixel";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { countAppLoad, usagePixelDeps } from "@/lib/usage-pixel";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * The signed-in app's usage pixel, as a page of its own for usage-pixel-browser.test.ts to bundle
 * and load in a real browser: the real `<UsagePixel />`, which reads the real deployment answer
 * through the app's own client from the page's server (answered by the test, as each kind of
 * OpenBot answers it), and counts the load where that answer and the person allow it.
 *
 * `?pixel=<id>` names the pixel to count with, as the app's own will once CopilotKit's Scarf account
 * has made it (lib/usage-pixel/scarf.ts). `?desktop=on|off` puts the page in an OpenBot Desktop
 * window, whose Share usage data is on or off, through Tauri's own IPC object as Desktop injects it.
 *
 * Once the page has decided, `<body data-usage-pixel="settled">`.
 */
const params = new URLSearchParams(location.search);
const pixel = params.get("pixel");
if (pixel) usagePixelDeps.pixelId = pixel;

const desktop = params.get("desktop");
if (desktop === "on" || desktop === "off")
  (window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ =
    {
      transformCallback: () => 0,
      invoke: async (command: string) => {
        if (command === "plugin:openbot-desktop|usage_data")
          return { shared: desktop === "on", offByEnvironment: false };
        throw new Error(`Command ${command} not found`);
      },
    };

setCurrentOrganization("org_pixel");

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      {/* Twice, as a page drawn again would: still one count for the load. */}
      <UsagePixel />
      <UsagePixel />
    </QueryClientProvider>,
  );

// Settled once the deployment is read and the component's own count has run its course. The count is
// once per load, so this call hands back the component's own. It names no answer itself: had the
// component not begun, this would count nothing, and a test that wants a request would fail.
void (async () => {
  try {
    await queryClient.fetchQuery(deploymentCapabilitiesQueryOptions());
  } catch {
    // An answer not read: the component asks nothing.
  }
  await new Promise((resolve) => setTimeout(resolve, 50));
  await countAppLoad(undefined);
  document.body.dataset.usagePixel = "settled";
})();
