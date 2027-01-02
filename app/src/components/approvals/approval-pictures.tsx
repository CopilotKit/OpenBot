import { type ReactNode, useState } from "react";
import { AttachmentLightbox } from "@/components/channels/attachment-view";
import { FileTypeIcon } from "@/components/channels/file-icon";
import { type ApprovalRequest, approvalPictureAddress } from "@/lib/approvals";
import { fileSize, kindLabel } from "@/lib/computers/sent-file";

/** A request as much as its pictures need: which one it is, whether it still waits, what it sends. */
export type Pictured = Pick<ApprovalRequest, "id" | "status"> & {
  action: Pick<ApprovalRequest["action"], "pictures">;
};

type Picture = NonNullable<Pictured["action"]["pictures"]>[number];

/**
 * How the screenshots are laid out: one under another, each large enough to read, on a card in the
 * conversation or a row in the Inbox; or, in the decision dock's narrow, short box above the message
 * box, a row of thumbnails, each full size when pressed as the card's are.
 */
export type PicturesLayout = "stack" | "row";

/**
 * The screenshots an action would send, above what else it shows: every surface that answers an
 * approval (the conversation's card, the decision dock, the Inbox) draws them through this, so none
 * of them leaves the pictures out. Nothing is added when it sends none.
 */
export function WithApprovalPictures({
  request,
  layout = "stack",
  children,
}: {
  request: Pictured;
  layout?: PicturesLayout;
  children: ReactNode;
}) {
  if (!request.action.pictures?.length) return children;
  return (
    <div className="space-y-2">
      <ApprovalPictures layout={layout} request={request} />
      {children}
    </div>
  );
}

const SAID = {
  gone: "OpenBot didn't keep this screenshot.",
  failed: "Couldn't load this screenshot. Try again in a moment.",
};

/**
 * The screenshots an action would send, on its approval card: each one large enough to read before
 * anybody says yes, and full size when pressed.
 *
 * The request holds them only while it waits, so once it is answered each is its name and a line
 * saying it wasn't kept, never a broken picture. That is read from the request itself, so the card
 * says the same after a reload.
 */
export function ApprovalPictures({
  request,
  layout = "stack",
}: {
  request: Pictured;
  layout?: PicturesLayout;
}) {
  const pictures = request.action.pictures ?? [];
  if (pictures.length === 0) return null;
  const waiting = request.status === "pending";
  const row = layout === "row";
  return (
    <ul
      aria-label={waiting ? "Screenshots it would send" : "Screenshots"}
      className={
        row
          ? // One row, however many: it scrolls sideways inside the dock rather than growing it.
            "flex min-w-0 gap-2 overflow-x-auto"
          : // No wider than the card (decision-card.tsx), under which it stands once the card is answered.
            "max-w-2xl space-y-2"
      }
      data-layout={layout}
      data-slot="approval-pictures"
    >
      {pictures.map((picture) => (
        <li className={row ? "shrink-0" : undefined} key={picture.id}>
          {waiting ? (
            <HeldPicture approvalId={request.id} picture={picture} row={row} />
          ) : row ? (
            <PictureTile picture={picture} said={SAID.gone} />
          ) : (
            <PictureLine picture={picture} said={SAID.gone} />
          )}
        </li>
      ))}
    </ul>
  );
}

function HeldPicture({
  approvalId,
  picture,
  row,
}: {
  approvalId: string;
  picture: Picture;
  row: boolean;
}) {
  const [failed, setFailed] = useState(false);
  const address = approvalPictureAddress(approvalId, picture.id);
  if (failed)
    return row ? (
      <PictureTile picture={picture} said={SAID.failed} />
    ) : (
      <PictureLine picture={picture} said={SAID.failed} />
    );
  if (row)
    return (
      // A thumbnail, named as the card's picture is: pressed, the same full-size view opens.
      <figure
        className="overflow-hidden rounded-lg border border-border bg-muted/40"
        title={`${picture.name} · ${fileSize(picture.sizeBytes)}`}
      >
        <AttachmentLightbox
          filename={picture.name}
          rounded="rounded-none"
          url={address}
        >
          <img
            alt={picture.name}
            // A fixed box from the first paint: the dock's height never moves as it loads.
            className="block h-16 w-24 bg-muted object-cover object-top"
            decoding="async"
            height={picture.height}
            onError={() => setFailed(true)}
            src={address}
            width={picture.width}
          />
        </AttachmentLightbox>
      </figure>
    );
  return (
    <figure className="overflow-hidden rounded-lg border border-border bg-muted/40">
      <AttachmentLightbox
        filename={picture.name}
        rounded="w-full rounded-none"
        url={address}
      >
        <img
          alt={picture.name}
          // Its own shape from the first paint, so the answers under it don't move as it loads.
          className="h-auto max-h-64 w-full bg-muted object-contain"
          decoding="async"
          height={picture.height}
          onError={() => setFailed(true)}
          src={address}
          width={picture.width}
        />
      </AttachmentLightbox>
      <figcaption className="flex min-w-0 gap-1.5 border-border border-t px-2.5 py-1.5 text-muted-foreground text-xs">
        <span className="min-w-0 truncate" title={picture.name}>
          {picture.name}
        </span>
        <span className="shrink-0">· {fileSize(picture.sizeBytes)}</span>
      </figcaption>
    </figure>
  );
}

/** A picture that isn't drawn, in a row of thumbnails: its kind's icon in the thumbnail's place, named with why. */
function PictureTile({ picture, said }: { picture: Picture; said: string }) {
  return (
    <div
      className="grid h-16 w-24 place-items-center rounded-lg border border-border bg-muted/40 text-muted-foreground"
      title={`${picture.name}. ${said}`}
    >
      <FileTypeIcon className="size-5" mimeType={picture.mimeType} />
      <span className="sr-only">
        {picture.name}. {said}
      </span>
    </div>
  );
}

/** A picture that isn't drawn: its name and why. */
function PictureLine({ picture, said }: { picture: Picture; said: string }) {
  return (
    <div className="flex items-center gap-3 rounded-lg border border-border bg-muted/40 px-2.5 py-2">
      <span className="grid size-8 shrink-0 place-items-center rounded-md border border-border bg-background text-muted-foreground">
        <FileTypeIcon className="size-4" mimeType={picture.mimeType} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium text-sm">
          {picture.name}
        </span>
        <span className="block text-muted-foreground text-xs">
          {kindLabel(picture.mimeType, picture.name)}. {said}
        </span>
      </span>
    </div>
  );
}

/**
 * The rows of what an action sends without the ones that only name its pictures: the card draws the
 * picture, and "Attachment ID screenshot-1f0c…" under it is the Bot's handle for it.
 */
export function withoutPictureNames<Line extends { value: string }>(
  lines: readonly Line[],
  pictures: readonly Pick<Picture, "id">[] | undefined,
): Line[] {
  if (!pictures?.length) return [...lines];
  return lines.filter((line) => {
    let left = line.value;
    for (const { id } of pictures) left = left.replaceAll(id, "");
    return left === line.value || /[\p{L}\p{N}]/u.test(left);
  });
}
