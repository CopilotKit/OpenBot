import { invoke } from "@tauri-apps/api/core";
import { type ReactNode, useEffect, useState } from "react";
import { asProblem, InlineFailure, type Problem } from "./Problem";
import { StatusLine } from "./SetupProgress";

/**
 * The way back to the OpenBot installed before, on the screens that say this one can't go on. The
 * shell says whether there is one (`scv1_can_go_back`: on this computer, and its removal not
 * begun), puts it back as it was, and installs its app over this one (`scv1_use_earlier`), which
 * then restarts into it. `children` are the screen's own buttons, in the same row; with no way
 * back, or on a failure it doesn't help with (`helps`), they are all there is.
 */
export function EarlierVersion({
  children,
  disabled = false,
  helps = true,
}: {
  children?: ReactNode;
  disabled?: boolean;
  helps?: boolean;
}) {
  const [offered, setOffered] = useState(false);
  const [going, setGoing] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  useEffect(() => {
    let alive = true;
    invoke<boolean>("scv1_can_go_back").then(
      (can) => {
        if (alive) setOffered(can === true);
      },
      (error) => console.warn("scv1_can_go_back", error),
    );
    return () => {
      alive = false;
    };
  }, []);

  async function use() {
    setGoing(true);
    setProblem(null);
    try {
      // Returns only as the app closes: it restarts into the earlier version.
      await invoke("scv1_use_earlier");
    } catch (error) {
      setProblem(asProblem(error));
      setGoing(false);
    }
  }

  if (going) return <StatusLine>Getting the earlier version…</StatusLine>;
  if (!offered || !helps)
    return children ? <div className="row">{children}</div> : null;
  return (
    <>
      {problem && <InlineFailure problem={problem} />}
      <p>
        Your earlier OpenBot is still on this computer. You can go back to it
        and update later.
      </p>
      <div className="row">
        {children}
        <button
          type="button"
          className="quiet"
          disabled={disabled}
          onClick={() => void use()}
        >
          Use the earlier version
        </button>
      </div>
    </>
  );
}
