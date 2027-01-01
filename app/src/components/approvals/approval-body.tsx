import { approvalItemOf, isAppToolAction } from "@openbot/shared/tool-name";
import {
  ActionDetails,
  CommandPreview,
  commandOf,
  ShareItem,
} from "@/components/approvals/action-details";
import { ShareText, shareOf } from "@/components/approvals/share-details";
import { commentApprovalBodyFor } from "@/components/artifacts/comments/comment-approval-body";
import { ProposedChange } from "@/components/settings-tools/change-tense";
import {
  SettingsChangeRows,
  settingsChangeOf,
} from "@/components/settings-tools/settings-change-card";
import { settingsApprovalBodyFor } from "@/components/settings-tools/settings-tool-card";
import type { ApprovalRequest } from "@/lib/approvals";

/** An approval's action, as much as its body reads: the classic inbox's and the requests API's alike. */
export type ApprovalBodyAction = {
  toolRef: string;
  scope: string;
  args?: unknown;
  target?: unknown;
  /** The screenshots it sends: an app's action leaves out the rows that only name them. */
  pictures?: ApprovalRequest["action"]["pictures"];
};

/**
 * What an approval shows under its question, wherever it is answered: the conversation's card and the
 * decision dock above the message box draw this one component, so a tool's own body (a settings
 * change's before and after, a finish's orbs, a comment a Bot would write) is never left out of one
 * of them, including a tool added later.
 *
 * A settings tool, or a comment a Bot would write, draws its own body; a settings change without one
 * draws the shared rows; a share shows who reads it and what it would send; a command shows the
 * command; an app's action shows what it is called with. Anything else has no body.
 */
export function ApprovalBody({ action }: { action: ApprovalBodyAction }) {
  // A change to OpenBot's settings shows its before, after and who it reaches while it waits.
  const change = settingsChangeOf(
    (action.target as { change?: unknown } | undefined)?.change,
  );
  const ownBody =
    settingsApprovalBodyFor(action.toolRef) ??
    commentApprovalBodyFor(action.toolRef);
  if (change && ownBody)
    return (
      // Waiting on the person: every part of the body words the change as one to come.
      <ProposedChange>
        <ownBody.Body
          args={(action.args as Record<string, unknown> | null) ?? {}}
          change={change}
          tool={ownBody.tool}
        />
      </ProposedChange>
    );
  if (change)
    return (
      <div className="flex flex-col gap-2">
        <p className="text-sm">{change.summary}</p>
        <SettingsChangeRows change={change} state="waiting" />
      </div>
    );
  const share = shareOf(action);
  if (share && (share.text || share.files.length))
    return (
      <div className="space-y-2">
        <ShareItem target={action.target} />
        <ShareText
          files={share.files}
          forBot={share.forBot}
          text={share.text}
        />
      </div>
    );
  const command = commandOf(action);
  if (command) return <CommandPreview command={command} />;
  if (isAppToolAction(action))
    return (
      <ActionDetails
        args={action.args}
        item={approvalItemOf(action.target)}
        pictures={action.pictures}
      />
    );
  return null;
}
