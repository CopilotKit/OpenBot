import { LICENSE_CONTACT, WHEN_ENDED } from "@/lib/licence/words";

/** Who to write to once a license has ended, said the same everywhere OpenBot says it. */
export function ForANewKey() {
  return (
    <>
      Need more time, or want to buy? Email{" "}
      <a
        className="underline underline-offset-2"
        href={`mailto:${LICENSE_CONTACT}`}
      >
        {LICENSE_CONTACT}
      </a>{" "}
      for a new key.
    </>
  );
}

/**
 * What an ended license means, and who to write to for a new key. An evaluation names nobody: it is
 * the free license OpenBot Desktop runs on, and Desktop renews it.
 */
export function WhenEnded({ kind }: { kind: "trial" | "paid" | "evaluation" }) {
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
