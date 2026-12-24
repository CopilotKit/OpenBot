import { readToolName } from "@openbot/shared/tool-name";
import { Component, type ReactNode } from "react";
import { ArgumentsArrivingContext } from "@/components/gallery/streaming";
import { statusWash } from "@/components/ui/status-tint";
import { reportAppError } from "@/lib/error-reporting";

/**
 * A component that throws must not take the conversation with it.
 *
 * Browser-authored components render in the transcript from model-supplied arguments, sometimes
 * while a tool call is still streaming. A render failure is isolated to the component card.
 *
 * WHAT TAKES ITS PLACE IS THE CALL'S PLAIN LINE (`fallback`), as Claude, ChatGPT and Cursor do with
 * a tool result their interface can't draw: the call is still listed by its name, and its answer
 * still opens under it. Only when the plain line fails too does the failure line stand in, and it
 * names the call as the app does ("Slack · Find channels", `toolCallName`). It printed the id the
 * model was offered (`mcp__composio-slack__SLACK_FIND_CHANNELS`), which means nothing to a person.
 *
 * A FAILURE ON A FINISHED CALL IS TOLD TO OPENBOT (`reportAppError`), stack and all. It was only
 * written to the console of the person's window, so the one in OpenBot Desktop reported on 8
 * December 2026 left no trace anywhere it could be read.
 */
export class ToolRenderBoundary extends Component<
  {
    /** The call or card as a person reads it: `toolCallName` for a tool call. */
    name: string;
    children: ReactNode;
    /**
     * Changes when what the card draws from does: the call's arguments, and its result. A card that
     * failed gets another chance with new input, because half an argument list is often what it
     * choked on, and a call drawn while it ran is drawn again from its answer.
     */
    resetKey?: unknown;
    /** The call is complete: a failure now is about what it was given, and it stays until that changes. */
    final?: boolean;
    /** Drawn in place of a card that failed. Wrap each part in a boundary of its own. */
    fallback?: ReactNode;
  },
  { failed: boolean; failedFinal: boolean; key: unknown }
> {
  static contextType = ArgumentsArrivingContext;
  declare context: React.ContextType<typeof ArgumentsArrivingContext>;

  state = { failed: false, failedFinal: false, key: undefined as unknown };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  static getDerivedStateFromProps(
    props: { resetKey?: unknown },
    state: { failed: boolean; failedFinal: boolean; key: unknown },
  ) {
    if (props.resetKey === state.key) return null;
    /*
     * NEW INPUT, ANOTHER TRY, finished or not. A failure on a finished call stayed for good, and a
     * finished call's arguments never change, so a card that threw once while its call ran was the
     * failure line for the rest of the conversation even after its answer came.
     */
    if (state.failed && props.resetKey !== undefined) {
      return { key: props.resetKey, failed: false, failedFinal: false };
    }
    return { key: props.resetKey };
  }

  componentDidCatch(error: unknown) {
    const final = Boolean(this.props.final);
    this.setState({ failedFinal: final });
    // Kept out of the conversation, and kept for whoever fixes it.
    console.error(
      "[gallery] a component failed to render",
      this.props.name,
      error,
    );
    // Half an argument list is expected to fail, and gets another chance: only a failure with no next
    // chunk to wait for is told.
    if (final || this.props.resetKey === undefined)
      reportAppError("error_boundary", error);
  }

  render() {
    /*
     * Failed on arguments that are still arriving: nothing, until the next chunk retries it. Shown,
     * the error box flashed between chunks for the whole stream of a card that then drew fine.
     */
    if (
      this.state.failed &&
      !this.state.failedFinal &&
      !this.props.final &&
      this.props.resetKey !== undefined &&
      this.context
    ) {
      return null;
    }
    if (this.state.failed) {
      if (this.props.fallback !== undefined) return this.props.fallback;
      return (
        <p
          className={`my-2 rounded-lg border border-destructive/30 px-3 py-2 text-sm text-destructive ${statusWash.destructive}`}
        >
          Couldn't show <span className="font-medium">{this.props.name}</span>.
          The rest of the conversation is fine.
        </p>
      );
    }
    return this.props.children;
  }
}

/**
 * A tool call as the app names it, for a line that can't draw it: "Slack · Find channels", the app
 * and then the action, or the action alone ("Search the web"). From `readToolName`, the name every
 * step and line in the transcript reads, so a call is never called two things.
 */
export function toolCallName(name: string): string {
  const { label, detail } = readToolName(name);
  return detail ? `${detail} · ${label}` : label;
}

/**
 * What a card draws from, as one value: its arguments, and its result once it has one. The boundary
 * tries again whenever this changes (`resetKey`).
 */
export function toolCallInput(
  args: string,
  result: string | undefined,
): string {
  return result === undefined ? args : `${args}\u0000${result}`;
}

/**
 * Whether a tool call can no longer change: it has a result, or its arguments are complete.
 *
 * NOT JUST THE RESULT. A decision has none until the person answers it, and the run stays busy for
 * the whole wait, so a decision that threw on its complete arguments was taken for one still
 * streaming and drew nothing; the turn hung invisibly until somebody pressed Stop. Streamed
 * arguments are a JSON object whose closing brace comes last, so they parse only once the last of
 * them has arrived.
 */
export function toolCallFinal(
  args: string,
  result: string | undefined,
): boolean {
  if (result !== undefined) return true;
  try {
    JSON.parse(args);
    return true;
  } catch {
    return false;
  }
}
