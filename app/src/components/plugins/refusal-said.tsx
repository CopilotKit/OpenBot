import { restrictedByOf } from "@/lib/app-access/restriction";
import { type Failure, failureSaid } from "@/lib/load-failure";
import { yourAdmins } from "@/lib/organizations/admin-names";
import { useOrganizationAdmins } from "@/lib/organizations/queries";

/**
 * A refused step on an app, in the refusal's own words (`failureSaid`), and after them who the
 * admins are where the refusal says the step is an admin's (`restrictedBy` on its problem): "Your
 * admins are Priya Raman (priya@northwind.test) and Ines Duarte (ines@northwind.test)." The
 * refusal names the rule, so a member knows the step isn't theirs; this names who to go to.
 *
 * Read only for such a refusal, and only in the team edition (`useOrganizationAdmins`). An admin is
 * never refused for a step that is an admin's, so they are never told about themselves.
 */
export function RefusalSaid({
  error,
  own,
}: {
  error: Failure | null | undefined;
  /** The press's own sentence for OpenBot failing it, said in place of a 500's text. */
  own?: string;
}) {
  const admins = useOrganizationAdmins(restrictedByOf(error) !== undefined);
  const who = yourAdmins(admins);
  if (!error) return null;
  return (
    <>
      {failureSaid(error, own)}
      {who ? ` ${who}` : null}
    </>
  );
}
