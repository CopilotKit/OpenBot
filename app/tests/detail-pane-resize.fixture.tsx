import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ARTIFACT_PANEL_WIDTH } from "@/components/artifacts/artifact-panel";
import { DetailPanel } from "@/components/layout/detail-panel";

/**
 * The panel beside a conversation, as a page of its own for detail-pane-resize-browser.test.tsx to bundle and load in a
 * browser: the real `DetailPanel`, on the Computer (360px, as the conversation opens it) or on an artifact
 * (`ARTIFACT_PANEL_WIDTH`), as `?panel=` says, open unless `?closed` is given. The conversation's Details button opens
 * and closes it, as the conversation's header buttons do. An artifact is a frame of its own page, as it is in the app,
 * so a drag over it is a drag over a frame.
 */
const query = new URLSearchParams(window.location.search);

function Page() {
  const [open, setOpen] = useState(!query.has("closed"));
  // The pane turns from one kind to the other in place, as the conversation's buttons turn it.
  const [artifact, setArtifact] = useState(query.get("panel") === "artifact");
  return (
    <div style={{ height: "100vh" }}>
      <DetailPanel
        open={open}
        onClose={() => setOpen(false)}
        title={artifact ? "Quarterly report" : "Computer"}
        detailWidth={artifact ? ARTIFACT_PANEL_WIDTH : 360}
        detail={
          artifact ? (
            <iframe
              title="Quarterly report"
              srcDoc="<p>Revenue grew.</p>"
              style={{ width: "100%", height: 600, border: 0 }}
            />
          ) : (
            <p>The Bot's screen</p>
          )
        }
      >
        <main data-testid="conversation">
          The conversation
          <button type="button" onClick={() => setOpen(!open)}>
            Details
          </button>
          <button type="button" onClick={() => setArtifact(!artifact)}>
            {artifact ? "Show the Computer" : "Show the artifact"}
          </button>
        </main>
      </DetailPanel>
    </div>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<Page />);
