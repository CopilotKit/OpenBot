import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import { ExternalLink } from "./ExternalLink";
import type { Shortfall } from "./localEvalCli";
import { resourcesShortSaid } from "./localReadiness";
import { AppTooOld, appTooOld } from "./UpdateOpenBot";

/**
 * A failure, in both registers, wherever one happens.
 *
 * ONE IMPLEMENTATION, because there is one rule and every screen owes it: the sentence is the
 * headline and the real output lives behind a disclosure. A second copy is how one screen ends up
 * showing an engine dump as its title, and how another ends up rendering `[object Object]` because
 * it stringified a failure that was never a string.
 */
export type Problem = {
  said: string;
  detail?: string | null;
  connection?: "model" | "intelligence" | "installation" | null;
  database_reset?: string | null;
  /** Every volume a confirmed fresh-install reset removes, the database included. */
  leftover_reset?: string[] | null;
  /** Stopped containers that still hold those volumes, removed first by the same reset. */
  leftover_containers?: string[] | null;
  /** Only a Windows restart fixes this: the window offers one instead of Try again. */
  restart_windows?: boolean | null;
  /**
   * The selected installation's database keeps crashing, so its update didn't move: the card
   * offers Repair (`repair_database`), which backs the data up and rebuilds the database from it.
   */
  repair_database?: boolean | null;
  /** With `repair_database`: the crashes point at the container engine running out of memory. */
  out_of_memory?: boolean | null;
  /**
   * Which thing went wrong while connecting to an OpenBot that runs elsewhere. The window reads it
   * only to choose what to offer next (`ConnectToOpenBot`); the sentence is still `said`.
   */
  kind?: string | null;
  /**
   * What this computer is short of, for an update it did not start (`upgrade::Ran::Short`): said
   * with the figures, as the back end's own shortfall is (`resourcesShortSaid`).
   */
  shortfall?: Shortfall | null;
  /** A plain line above the raw output, when that output shows the disk ran out. */
  cause?: string | null;
};

/** The sentence a failure is shown with: its shortfall's figures when it has one. */
export function problemSaid(problem: Problem): string {
  return problem.shortfall
    ? resourcesShortSaid(problem.shortfall)
    : problem.said;
}

/** Anything thrown, as a problem. A bare string keeps working and reads as it always did. */
export function asProblem(thrown: unknown): Problem {
  if (thrown && typeof thrown === "object" && "said" in thrown) {
    return thrown as Problem;
  }
  return { said: String(thrown) };
}

export function SetupHelp() {
  // Whitelabel builds can choose their own support page. Never prefill it with error data.
  const url =
    import.meta.env.VITE_OPENBOT_SUPPORT_URL?.trim() ||
    "https://github.com/CopilotKit/OpenBot/issues/new/choose";
  return (
    <ExternalLink className="setup-help" href={url}>
      Get setup help
    </ExternalLink>
  );
}

/** What failed, as the troubleshooting logs say it: the sentence, then what lay beneath. */
export function failureText(problem: Problem): string {
  return problem.detail ? `${problem.said}\n${problem.detail}` : problem.said;
}

/**
 * Put text on the clipboard that is still being gathered. WebKit, the Mac's window, refuses a
 * clipboard write that comes after an await, because the click that allowed it is over. A
 * `ClipboardItem` handed a promise is written within the click and filled when the text arrives.
 *
 * Logs that couldn't be gathered are the copy's failure, said by its caller: never a rejection left
 * with nothing to catch it, as when the clipboard refused before it read them.
 */
async function copyWhenReady(text: Promise<string>): Promise<void> {
  if (typeof ClipboardItem !== "undefined" && navigator.clipboard.write) {
    const blob = text.then((said) => new Blob([said], { type: "text/plain" }));
    // Said by `await text` below, or by the write that read it.
    blob.catch(() => {});
    await navigator.clipboard.write([
      new ClipboardItem({ "text/plain": blob }),
    ]);
    await text;
    return;
  }
  await navigator.clipboard.writeText(await text);
}

/**
 * Get troubleshooting logs, beside every failure and in the Status window: one block of text with
 * the version, the system, what failed, the container engine's details and the end of both logs,
 * redacted on the native side. Copy puts it on the clipboard; Save to a file writes it to the log
 * folder and shows it in Finder or Explorer. The person is told to paste it into their own AI
 * assistant, which is how the first person to hit a full Docker disk found out, and that keys,
 * passwords and their email are already taken out.
 */
export function TroubleshootingLogs({
  problem = null,
}: {
  problem?: Problem | null;
}) {
  const [busy, setBusy] = useState<"copy" | "save" | null>(null);
  const [copied, setCopied] = useState(false);
  const [said, setSaid] = useState<{ text: string; failed: boolean } | null>(
    null,
  );
  const failure = problem ? failureText(problem) : null;
  return (
    <div className="troubleshooting">
      <p>
        Paste these logs into the AI assistant you use, such as Claude or
        ChatGPT, and ask what went wrong. OpenBot takes out keys, passwords and
        your email address first.
      </p>
      <div className="row">
        <button
          type="button"
          className="quiet"
          disabled={busy !== null}
          onClick={async () => {
            setSaid(null);
            setBusy("copy");
            try {
              await copyWhenReady(
                invoke<string>("troubleshooting_logs", { failure }),
              );
              setCopied(true);
              setTimeout(() => setCopied(false), 2000);
            } catch {
              setSaid({
                text: "Couldn't copy the logs. Try Save to a file.",
                failed: true,
              });
            } finally {
              setBusy(null);
            }
          }}
        >
          {busy === "copy"
            ? "Gathering logs…"
            : copied
              ? "Copied"
              : "Copy logs"}
        </button>
        <button
          type="button"
          className="quiet"
          disabled={busy !== null}
          onClick={async () => {
            setSaid(null);
            setBusy("save");
            try {
              await invoke("save_troubleshooting_logs", { failure });
              setSaid({ text: "Saved in the log folder.", failed: false });
            } catch {
              setSaid({
                text: "Couldn't save the logs. Try Copy logs.",
                failed: true,
              });
            } finally {
              setBusy(null);
            }
          }}
        >
          {busy === "save" ? "Gathering logs…" : "Save to a file"}
        </button>
      </div>
      {said && (
        <p className={said.failed ? "caution failed" : "caution"}>
          {said.text}
        </p>
      )}
    </div>
  );
}

/** What Repair does, said on the card before the person chooses it. */
export const REPAIR_SAID =
  "Repair backs up your data to a file on this computer, rebuilds OpenBot's database from that backup, and starts OpenBot again. Your backup file stays in your OpenBot folder, and nothing is deleted.";

/**
 * A database that keeps crashing, on a screen of its own: the heading says so, one line under it
 * says what Repair does, and Repair is the one action. Memory, when the crashes point at it, is
 * read from the problem's marker (`out_of_memory`), never from its sentence.
 */
export const DATABASE_CRASHING_HEADING = "OpenBot's database keeps crashing";
export function databaseCrashingSaid(problem: Problem): string {
  const repair =
    "Repair backs up your data to a file, rebuilds the database from it, and keeps the backup.";
  return problem.out_of_memory
    ? // The setup screens' words for Docker or Podman (`tests/plain-setup-words.test.ts`).
      `The software OpenBot runs on doesn't have enough memory. ${repair}`
    : repair;
}

/**
 * Repair, for a database that keeps crashing (`repair_database` on the problem): the native side
 * stops OpenBot, backs the data up into a file of its own, rebuilds the database from it and
 * checks it again. Once repaired, `onRepaired` starts OpenBot again (the card's Retry, which
 * runs the update that was held back); without one, the card says to start it. `explained`:
 * whether it says what Repair does itself. A screen that says so under its heading passes false.
 */
export function RepairDatabase({
  onRepaired,
  explained = true,
}: {
  onRepaired?: () => void;
  explained?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<{
    text: string;
    failed: boolean;
  } | null>(null);
  const repaired = outcome !== null && !outcome.failed;
  return (
    <div className="repair-database">
      {!repaired && explained && <p>{REPAIR_SAID}</p>}
      {!repaired && (
        <div className="row">
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              setOutcome(null);
              setBusy(true);
              try {
                const said = await invoke<string>("repair_database");
                setOutcome({
                  text: onRepaired
                    ? said
                    : `${said} Choose Retry to start OpenBot again.`,
                  failed: false,
                });
                onRepaired?.();
              } catch (thrown) {
                setOutcome({ text: asProblem(thrown).said, failed: true });
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? "Repairing…" : "Repair database"}
          </button>
        </div>
      )}
      {outcome && (
        <p
          className={outcome.failed ? "caution failed" : "caution"}
          role={outcome.failed ? "alert" : "status"}
        >
          {outcome.text}
        </p>
      )}
    </div>
  );
}

/**
 * `onRetry`, where the screen has no other way to run what failed again: Try again, in the card.
 * The install behind the account step had none, and its failure sat there with nothing to press.
 *
 * An OpenBot that needs a newer version of this app is not a failure: wherever one shows, it says
 * "Update OpenBot" with this app's update (`AppTooOld`).
 */
export function Failure({
  problem,
  onRetry,
  retryLabel = "Try again",
}: {
  problem: Problem;
  onRetry?: () => void;
  /** What the button that runs `onRetry` says, when Try again isn't what it does. */
  retryLabel?: string;
}) {
  if (appTooOld(problem)) return <AppTooOld problem={problem} />;
  return (
    <div className="blocker" role="alert">
      <h2>That didn’t finish</h2>
      <p>{problemSaid(problem)}</p>
      {problem.cause && <p className="caution">{problem.cause}</p>}
      {problem.repair_database && <RepairDatabase onRepaired={onRetry} />}
      {onRetry && (
        <div className="row">
          <button
            type="button"
            className={problem.repair_database ? "quiet" : undefined}
            onClick={onRetry}
          >
            {retryLabel}
          </button>
        </div>
      )}
      {/* The real output, kept but not the headline. Whoever is debugging opens this; the person
          reading the sentence above never has to. */}
      {problem.detail && (
        <details className="detail-of">
          <summary>Technical details</summary>
          <pre>{problem.detail}</pre>
        </details>
      )}
      <TroubleshootingLogs problem={problem} />
      <SetupHelp />
    </div>
  );
}

/**
 * The same two registers where a whole panel would be too much.
 *
 * Used inside the provider rows, which are small and already have a heading. The sentence reads as
 * a caution and the output is still one click away, so a sign-in that fails inside a card is no
 * less diagnosable than one that fails on its own screen.
 */
export function InlineFailure({ problem }: { problem: Problem }) {
  return (
    <div className="inline-failure" role="alert">
      <p className="caution">{problemSaid(problem)}</p>
      {problem.cause && <p className="caution">{problem.cause}</p>}
      {problem.detail && (
        <details className="detail-of">
          <summary>Technical details</summary>
          <pre>{problem.detail}</pre>
        </details>
      )}
      <SetupHelp />
    </div>
  );
}
