import { approvalBodyOf } from "@openbot/shared/approval-body";
import {
  ActionDetails,
  CommandPreview,
  ShareItem,
} from "@/components/approvals/action-details";
import {
  type Pictured,
  type PicturesLayout,
  WithApprovalPictures,
} from "@/components/approvals/approval-pictures";
import { ShareText, sentFilesOf } from "@/components/approvals/share-details";
import { commentApprovalBodyFor } from "@/components/artifacts/comments/comment-approval-body";
import { hasSettingsApprovalBody } from "@/components/settings-tools/carded-names";
import { ProposedChange } from "@/components/settings-tools/change-tense";
import { LazyOwnApprovalBody } from "@/components/settings-tools/lazy-cards";
import { SettingsChangeRows } from "@/components/settings-tools/settings-change-card";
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
 * change's before and after, a finish's orbs, a comment a Bot would write) and the screenshots it
 * would send are never left out of one of them, including a tool added later.
 *
 * The screenshots come first (`WithApprovalPictures`, which the Inbox draws too): one under another
 * on the card, a row of thumbnails in the dock (`pictures="row"`), each opening full size. The dock
 * drew the body without them, so a person allowed a screenshot to be sent that they were never shown.
 */
export function ApprovalBody({
  approval,
  pictures = "stack",
}: {
  approval: Pictured & { action: ApprovalBodyAction };
  pictures?: PicturesLayout;
}) {
  return (
    <WithApprovalPictures layout={pictures} request={approval}>
      <ToolBody action={approval.action} />
    </WithApprovalPictures>
  );
}

/**
 * A settings tool, or a comment a Bot would write, draws its own body; a settings change without one
 * draws the shared rows; a share shows what it would send; a command shows the command; an app's
 * action shows what it is called with. Anything else has no body here.
 *
 * Which of these an approval is, and every line each shows, is the one rule OpenBot Mobile's cards
 * read too (shared/approval-body.ts `approvalBodyOf`): the phone's share card left out the files a
 * share sends while this one drew them, because each app kept its own.
 */
function ToolBody({ action }: { action: ApprovalBodyAction }) {
  const body = approvalBodyOf(action);
  /*
   * A change to OpenBot's settings shows its before, after and who it reaches while it waits, under
   * a summary that never says the card's title again (`approvalChangeOf`): every tool's own body reads
   * this one change. A summary that said nothing else is empty, and its line isn't drawn.
   */
  const change = body.kind === "change" ? body.change : null;
  // A settings tool's own body loads with the cards (lazy-cards.tsx); its name says it has one.
  const settingsBody = hasSettingsApprovalBody(action.toolRef);
  const ownBody = settingsBody ? null : commentApprovalBodyFor(action.toolRef);
  const args = (action.args as Record<string, unknown> | null) ?? {};
  if (change && (settingsBody || ownBody))
    return (
      // Waiting on the person: every part of the body words the change as one to come.
      <ProposedChange>
        <div className="contents [&_p:empty]:hidden" data-slot="own-body">
          {ownBody ? (
            <ownBody.Body args={args} change={change} tool={ownBody.tool} />
          ) : (
            <LazyOwnApprovalBody
              args={args}
              change={change}
              toolRef={action.toolRef}
            />
          )}
        </div>
      </ProposedChange>
    );
  if (change)
    return (
      <div className="flex flex-col gap-2">
        {change.summary ? <p className="text-sm">{change.summary}</p> : null}
        <SettingsChangeRows change={change} state="waiting" />
      </div>
    );
  if (body.kind === "share")
    return (
      <div className="space-y-2">
        <ShareItem lines={body.item} />
        <ShareText
          files={sentFilesOf(body.files)}
          forBot={body.forBot}
          text={body.text}
        />
      </div>
    );
  if (body.kind === "command") return <CommandPreview command={body.command} />;
  if (body.kind === "action")
    return (
      <ActionDetails
        lines={body.lines}
        message={body.message}
        preview={body.preview}
      />
    );
  return null;
}
