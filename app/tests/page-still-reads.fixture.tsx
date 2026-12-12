import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { queryClient } from "@/query-client";

/**
 * One card drawn from one read, with the app's own query client and its retry rule, for
 * page-still-reads.test.tsx: while the read is out the card says so; answered, it shows the answer;
 * failed, it is replaced by another element, as the app-access card falls back to the Connect card.
 */
function Probe() {
  const read = useQuery({
    queryKey: ["still-probe"],
    queryFn: async ({ signal }) => {
      const answer = await fetch("/api/probe", { signal });
      if (!answer.ok) throw new Error(`probe ${answer.status}`);
      return (await answer.json()) as { said: string };
    },
  });
  if (read.isError)
    return (
      <section data-probe="failed">
        <h2>Probe</h2>
        <p>It couldn't be read.</p>
      </section>
    );
  return (
    <div data-probe={read.isPending ? "pending" : "answered"}>
      <h2>Probe</h2>
      {read.data ? <p>{read.data.said}</p> : null}
    </div>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("no #root");
createRoot(root).render(
  <QueryClientProvider client={queryClient}>
    <Probe />
  </QueryClientProvider>,
);
