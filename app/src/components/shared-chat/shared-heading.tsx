/**
 * A group's or shared conversation's name at the top of the page in the new design: the design's
 * `#pageHeading`, 15px at 610 on a 1.5 line (16px on 1.3 on a phone), as a Bot's main chat is
 * headed. Focusable, so arriving on the page can put a screen reader here.
 */
export function SharedHeading({ name }: { name: string }) {
  return (
    <h1
      className="ms-[2px] min-w-0 px-[7px] text-heading font-[610] focus:outline-none phone:text-heading-phone"
      data-slot="shared-heading"
      id="pageHeading"
      tabIndex={-1}
    >
      <span className="block truncate" title={name}>
        {name}
      </span>
    </h1>
  );
}
