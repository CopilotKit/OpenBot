import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { NewCredentialPage } from "@/components/manage/new-credential-page";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { DEPLOYMENT_PATH, deploymentResponse } from "./admin-settings-api";
import {
  CREDENTIALS_PATH,
  credentialBody,
  credentialPage,
  MODEL_KEY_PATH,
  modelKeyBody,
} from "./models-api";

/**
 * The Vault's Add key form, as a page of its own for add-key-form-layout.test.tsx to bundle and load
 * in a browser. This page plays the server, to the API spec.
 *
 * - `/settings/vault/new` the personal edition's Add key.
 * - `/admin/credentials/new` the team edition's Add credential, in Admin.
 *
 * The Vault holds the Bots' OpenAI key and a connector key saved before the form lost the choice.
 * `?theme=dark` draws it dark.
 */
setCurrentOrganization("default");
const params = new URLSearchParams(location.search);
if (params.get("theme") === "dark") {
  document.documentElement.classList.remove("light");
  document.documentElement.classList.add("dark");
  document.documentElement.style.colorScheme = "dark";
}
const edition = location.pathname.startsWith("/admin") ? "team" : "personal";

/** What the page sent to the server, for the test to read. */
const writes: unknown[] = [];
(window as unknown as { addKeyWrites: unknown[] }).addKeyWrites = writes;

window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const at = new URL(String(input), location.origin).pathname;
  if (at === DEPLOYMENT_PATH) return deploymentResponse({ edition });
  if (at === MODEL_KEY_PATH)
    return Response.json(
      modelKeyBody({ provider: "openai", keyId: "openai-api-key" }),
    );
  if (at === CREDENTIALS_PATH && init?.method === "POST") {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    writes.push(body);
    return Response.json(
      credentialBody({
        id: "c3",
        kind: String(body.kind),
        provider: String(body.provider),
        keyId: "openai-api-key",
      }),
      { status: 201 },
    );
  }
  if (at === CREDENTIALS_PATH)
    return Response.json(
      credentialPage([
        credentialBody({
          id: "c1",
          kind: "model",
          provider: "openai",
          keyId: "openai-api-key",
        }),
        credentialBody({
          id: "c2",
          kind: "connector",
          provider: "github",
          keyId: "production",
        }),
      ]),
    );
  return Response.json({ error: "not served" }, { status: 404 });
}) as typeof fetch;

queryClient.setDefaultOptions({ queries: { retry: false } });

const frame = (child: React.ReactNode) => (
  <div className="min-h-svh bg-background text-foreground">{child}</div>
);
const root = createRootRoute({ component: Outlet });
const route = (at: string, component: () => React.ReactNode) =>
  createRoute({ getParentRoute: () => root, path: at, component });
const router = createRouter({
  routeTree: root.addChildren([
    route("/settings/vault/new", () => frame(<NewCredentialPage />)),
    route("/admin/credentials/new", () => frame(<NewCredentialPage />)),
    route("/settings/vault", () => frame(<p>The Vault</p>)),
    route("/admin/credentials", () => frame(<p>The Vault</p>)),
  ]),
  history: createBrowserHistory(),
});

const mount = document.getElementById("root");
if (mount)
  createRoot(mount).render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <RouterProvider router={router as never} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
