import type { ReactNode } from "react";
import {
  LICENSE_CONTACT,
  WHEN_ENDED,
  WHEN_ENDED_UNTIL_THEN,
} from "@/lib/licence/words";

/** A sentence with the address to write to about the license, where it names it, as a link. */
export function WithContactLink({ children }: { children: ReactNode }) {
  const at =
    typeof children === "string" ? children.indexOf(LICENSE_CONTACT) : -1;
  if (typeof children !== "string" || at < 0) return children;
  return (
    <>
      {children.slice(0, at)}
      <a
        className="underline underline-offset-2"
        href={`mailto:${LICENSE_CONTACT}`}
      >
        {LICENSE_CONTACT}
      </a>
      {children.slice(at + LICENSE_CONTACT.length)}
    </>
  );
}

/** Who to write to once a license has ended, said the same everywhere OpenBot says it. */
export function ForANewKey() {
  return (
    <WithContactLink>
      {`Need more time, or want to buy? Email ${LICENSE_CONTACT} for a new key.`}
    </WithContactLink>
  );
}

/** Whether what the server says to do is to add a card, and not to write to somebody for a new key. */
export const asksForCard = (help: string | null | undefined): help is string =>
  Boolean(help) && !help?.includes(LICENSE_CONTACT);

/**
 * What an ended license means, and what to do: to add a card where the server says so (`help`), or who to
 * write to for a new key. An evaluation says neither: it is the free license OpenBot Desktop runs on, and Desktop
 * renews it.
 */
export function WhenEnded({
  kind,
  help,
}: {
  kind: "trial" | "paid" | "evaluation";
  help?: string | null;
}) {
  if (kind !== "evaluation" && asksForCard(help))
    return `${help} ${WHEN_ENDED_UNTIL_THEN}`;
  return (
    <>
      {WHEN_ENDED}
      {kind === "evaluation" ? null : (
        <>
          {" "}
          <ForANewKey />
        </>
      )}
    </>
  );
}
