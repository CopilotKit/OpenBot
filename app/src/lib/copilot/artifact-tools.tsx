import { useRenderTool } from "@copilotkit/react-core/v2";
import {
  ARTIFACT_TOOLS,
  type ArtifactToolName,
} from "@openbot/shared/artifacts/tools";
import { useContext } from "react";
import { z } from "zod";
import { InlineApproval } from "@/components/approvals/inline-approval";
import { ArtifactToolCard } from "@/components/artifacts/artifact-tool-cards";
import { ArgumentsArrivingContext } from "@/components/gallery/streaming";
import { artifactToolView } from "@/lib/artifacts/tool-view";

/*
 * How a Bot's artifact calls read in the conversation: a write or a read is the artifact's card,
 * pinned to the version the answer names, with what a page's build warned about; a rename is the old
 * name struck through beside the new one; a search is the artifacts it found; a history is the
 * versions; a share is who can open it now; an export is the file. A refusal is one sentence the
 * person understands, never the answer's JSON.
 *
 * RENDER ONLY. The server answers every artifact tool, for a Bot OpenBot runs and for one connected
 * over plain AG-UI alike, so nothing here registers a tool or decides anything. Registering a
 * renderer is also what keeps each call out of the folded "steps" line (`useDrawnTool`): an artifact
 * is the result of a turn, not one of its steps.
 *
 * Arguments are read leniently: while a call streams they arrive a piece at a time, and a connected
 * Bot's are its own. Only what a line names while it runs is read from them.
 */
const given = z
  .object({
    title: z.string().optional(),
    search: z.string().optional(),
    format: z.string().optional(),
  })
  .passthrough();

function ArtifactToolCall({
  name,
  parameters,
  result,
}: {
  name: ArtifactToolName;
  parameters: Record<string, unknown> | undefined;
  result: unknown;
}) {
  // Whether the call's turn is still running: a call left with no answer by a stopped turn was cut off.
  const arriving = useContext(ArgumentsArrivingContext);
  return (
    <ArtifactToolCard
      view={artifactToolView({ name, given: parameters, result, arriving })}
    />
  );
}

function DrawnArtifactTool({ name }: { name: ArtifactToolName }) {
  useRenderTool({
    name,
    parameters: given,
    render: ({ parameters, result, toolCallId }) => (
      /*
       * WHILE OPENBOT ASKS ABOUT IT, ITS CARD IS DRAWN HERE INSTEAD. A share waits for the person
       * (`openbot/artifact_share`), and an admin's rule may ask before any other call. Drawn as only
       * the line, it would shimmer with no way to answer it; the same card every other step draws
       * comes first, and the artifact's own card once it is decided.
       */
      <InlineApproval
        fallback={
          <ArtifactToolCall
            name={name}
            parameters={parameters as Record<string, unknown> | undefined}
            result={result}
          />
        }
        toolCallId={toolCallId}
      />
    ),
  });
  return null;
}

export function ArtifactTools() {
  return (
    <>
      {ARTIFACT_TOOLS.map((name) => (
        <DrawnArtifactTool key={name} name={name} />
      ))}
    </>
  );
}
