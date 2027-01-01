import { Navigate, useSearch } from "@tanstack/react-router";
import { WHOLE_ROWS } from "@/components/layout/page-parts";
import { PageShell } from "@/components/layout/page-shell";
import { WorkButton } from "@/components/licence/work-button";
import { ProactivityOffNotice } from "./off-notice";
import {
  CHIEF_OF_STAFF_SENTENCE,
  SetUpNote,
  useChiefOfStaff,
} from "./page-frame";

/**
 * `/chief-of-staff`: the address every link to the Chief of Staff uses (the command menu, a toast's
 * Open, Back from its lists and settings). Its page is its conversation's own (`in-conversation.tsx`),
 * so once the Chief of Staff is known this goes there, in place. Until then, it offers Set up (a
 * press: opening this page makes nothing), says it is getting it ready, or that proactivity is off
 * and who turned it off. A link's `?ask=` goes on with it, into the conversation's box, unsent.
 */
export function ChiefOfStaffChatTab() {
  const page = useChiefOfStaff();
  const { ask } = useSearch({ strict: false });
  if (page.chiefOfStaff)
    return (
      <Navigate
        params={{ channelId: page.chiefOfStaff.conversationId }}
        replace
        search={ask ? { ask } : {}}
        to="/channel/$channelId"
      />
    );
  const setUp = page.setUp;
  return (
    <PageShell
      className={WHOLE_ROWS}
      description={CHIEF_OF_STAFF_SENTENCE}
      title="Chief of Staff"
    >
      <ProactivityOffNotice off={page.off} />
      <SetUpNote settingUp={page.settingUp} setUpError={page.setUpError} />
      {setUp && !page.settingUp ? (
        <div>
          <WorkButton data-set-up onClick={setUp} size="lg">
            Set up
          </WorkButton>
        </div>
      ) : null}
    </PageShell>
  );
}
