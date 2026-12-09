import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { MemoryPromptSourceSteps } from "@/components/imports/sources/memory-prompt";
import { PageShell } from "@/components/layout/page-shell";
import {
  deploymentCapabilitiesQueryOptions,
  offersMemory,
} from "@/lib/deployment/queries";
import { loadFirstScreen } from "@/lib/route-data";

/**
 * Bring memory over from another assistant: copy the memory prompt into it, paste its answer back.
 * Reached from Memory. In every edition: where OpenBot keeps no memory (OpenBot Desktop), what it
 * brings goes into standing instructions, and the screen says so and leads back to Settings.
 */
export const Route = createFileRoute("/_authed/_app/memory_/import")({
  loader: ({ context }) =>
    loadFirstScreen(context.queryClient, [
      deploymentCapabilitiesQueryOptions(),
    ]),
  component: ImportMemoryPage,
});

function ImportMemoryPage() {
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  if (capabilities.isPending) return null;
  const keepsMemory = offersMemory(capabilities.data);
  return (
    <PageShell
      backButton={
        keepsMemory
          ? { label: "Memory", linkProps: { to: "/memory" } }
          : { label: "Settings", linkProps: { to: "/settings" } }
      }
      description="Ask ChatGPT, Claude, Gemini or Grok what it knows about you, and bring the answer here."
      learnMore="Your other assistant lists what it remembers about you and the instructions you gave it. Paste that answer here and every Bot of yours knows it too. Adding the same answer again adds nothing twice."
      title="Bring memory from another assistant"
    >
      <MemoryPromptSourceSteps />
    </PageShell>
  );
}
