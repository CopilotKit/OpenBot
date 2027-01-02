import { MadeList } from "@/components/chief-of-staff/made-tab";
import { PageShell, WHOLE_ROWS } from "@/components/layout/page-shell";
import { BACK_TO_CHECKS } from "./parts";

/**
 * Checks across Bots → Made: the artifacts the Bots your checks cover made for you, newest first,
 * each opening where it lives. Today's Chief of Staff's Made tab, kept in the new design as a page of
 * Checks across Bots, where the rest of what the Chief of Staff held is. Read from the same list
 * (`listChiefOfStaffMade`), which makes nothing on the server: before any checks are set up it is
 * empty.
 */
export function MadePage() {
  return (
    <PageShell
      backButton={BACK_TO_CHECKS}
      className={WHOLE_ROWS}
      description="Artifacts the Bots your checks cover made for you, newest first."
      title="Made"
    >
      <MadeList />
    </PageShell>
  );
}
