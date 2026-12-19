import { motion, useReducedMotion } from "motion/react";
import { useState } from "react";
import { IconPhoto, IconX } from "@/components/icons";

import { Progress, ProgressValue } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { useUploadPercent } from "@/lib/channels/upload-progress";
import { kindLabel } from "@/lib/computers/sent-file";
import { EASE_OUT, ENTRANCE_SECONDS } from "@/lib/motion";
import { FileTypeIcon } from "../file-icon";
import { Collapse } from "./collapse";

/**
 * WHAT IS ON THE COMPOSER, DRAWN AS ITS OWN ROW ACROSS THE TOP.
 *
 * `PromptArea` will draw this strip itself, given `images` and `files`, and it did until this
 * existed. Three things were wrong with that, and all three come from the same fact: the strip is
 * inside the editor's column, and on the compact composer that column is the MIDDLE of a row whose
 * first child is the attach button.
 *
 * So the strip started 42px in from the composer's left edge, hanging off nothing, instead of
 * lining up with the frame the way every reference composer draws it. Its thumbnails are a
 * hardcoded `h-16 w-16` with no prop to say otherwise. And its padding is a hardcoded `pb-2`,
 * which this file previously reached in and overrode by class name.
 *
 * Each of those could be forced from outside with a selector into somebody else's DOM, and for a
 * while one of them was. Three of them stacked is a component we have forked in CSS without saying
 * so, and it breaks silently on the next `prompt-area` release. Fifty lines of our own markup is
 * the cheaper of the two.
 *
 * Both composer branches use this, so there is one strip in the app rather than a compact one and
 * a full-size one that drift.
 */

/**
 * `url` is empty while the upload is in flight — the SDK has no bytes to point at yet — which is
 * why `loading` is not merely cosmetic here: an `<img src="">` re-requests the whole page in some
 * browsers, and React says so in the console.
 */
export type StagedImage = {
  id: string;
  url: string;
  alt?: string;
  loading: boolean;
  /** What the tile says the file is if the picture cannot be drawn. See {@link StagedPicture}. */
  name?: string;
  /** The type the server found in the bytes, once it has them. */
  mimeType?: string;
  size?: number;
  /** The file being uploaded, whose progress the tile shows while it is sent in parts. */
  uploadingFile?: File;
};

export type StagedFile = {
  id: string;
  name: string;
  size?: number;
  /** The type the server found in the bytes, or the browser's claim until it has; draws the icon. */
  mimeType?: string;
  loading: boolean;
  /**
   * The model reads at most MAX_EXTRACTED_CHARACTERS of a text file, while
   * the pick ceiling is the server's limit for files. A file over the first may be read
   * truncated — warned on the tile, never refused.
   */
  mayTruncate?: boolean;
  /** The file being uploaded, whose progress the tile shows while it is sent in parts. */
  uploadingFile?: File;
  /** A long paste (`pasted-text.ts`): pressing the tile puts its words back in the message box. */
  pasted?: boolean;
};

export function AttachmentStrip({
  files,
  images,
  onEdit,
  onRemove,
}: {
  files: readonly StagedFile[];
  images: readonly StagedImage[];
  /** Put a pasted tile's words back in the message box, to edit them. */
  onEdit?: (id: string) => void;
  onRemove: (id: string) => void;
}) {
  const occupied = images.length > 0 || files.length > 0;

  return (
    /*
     * `items-start` rather than a stretch, so a wrapped second line of thumbnails sits under the
     * first rather than growing to match the tallest thing on its own line.
     *
     * The list stays mounted while empty, which is what gives `Collapse` something to measure: a
     * box with nothing in it cannot report the height it is meant to animate to.
     *
     * `aria-hidden` is the price of that, and it is not optional. Height 0 under `overflow-hidden`
     * is a VISUAL state and nothing more — it does not take an element out of the accessibility
     * tree the way `display: none` does. Left as it was, a composer carrying nothing still offered
     * a screen reader a labelled list to walk into and announce as "Attachments, list, 0 items".
     * Empty and unheard is the state we want; empty is only half of it.
     *
     * Hiding a subtree that contains something focusable is its own defect, and this cannot commit
     * it: `occupied` is false exactly when both lists are empty, so there is nothing inside to
     * reach when the attribute is on.
     */
    <Collapse open={occupied}>
      <ul
        aria-hidden={!occupied}
        aria-label="Attachments"
        className="flex flex-wrap items-start gap-2 pb-3"
      >
        {images.map((image) => (
          <StagedPicture
            image={image}
            key={image.id}
            onRemove={() => onRemove(image.id)}
          />
        ))}
        {files.map((file) => (
          /*
           * The same height as a thumbnail, so a message carrying one of each reads as one row of
           * attachments rather than as two things that happened to land next to each other.
           */
          <Staged className={FILE_TILE} key={file.id}>
            {/*
             * `shrink-0` because the tile's height is fixed and the text below it is not. A third
             * line, which is exactly what the truncation warning adds, takes the extra out of the
             * only child that can give: this icon. It renders visibly smaller on precisely the
             * tiles that carry the warning, which is the wrong moment to look broken.
             */}
            <FileTypeIcon
              className="size-5 shrink-0 text-muted-foreground"
              mimeType={file.mimeType}
            />
            <div className="min-w-0">
              <p className="truncate font-medium text-xs" title={file.name}>
                {file.name}
              </p>
              {file.loading ? (
                <UploadingLine file={file.uploadingFile} name={file.name} />
              ) : file.size === undefined ? null : (
                /*
                 * ON THE SIZE LINE, NOT UNDER IT, AND THAT IS A LAYOUT CONSTRAINT RATHER THAN A
                 * PREFERENCE. The tile's height is fixed so that a file and a thumbnail read as
                 * one row. A third line does not fit: with three lines the two in-flow children
                 * need 68px (a 20px icon and three 16px lines) inside a 62px box. Something
                 * has to give, and the only choices are the icon shrinking to 17px or the text
                 * spilling past the border. Folding the warning onto this line keeps two.
                 *
                 * `truncate` is the guarantee, not the wording: `formatBytes` is unbounded, so a
                 * large enough file would wrap this line and put the third one back. The short
                 * phrasing is what keeps it from ellipsizing at any realistic size; `title`
                 * carries the sentence that actually explains it.
                 */
                <p
                  className="truncate text-muted-foreground text-xs"
                  title={
                    file.mayTruncate === true
                      ? "The Bot reads only the first 120,000 characters of this file."
                      : undefined
                  }
                >
                  {formatBytes(file.size)}
                  {file.mayTruncate === true ? " · may be cut" : null}
                </p>
              )}
            </div>
            {/*
             * A PASTE'S TILE IS A BUTTON THAT PUTS IT BACK IN THE BOX, as ChatGPT's "Show in text
             * field" does. Over the whole tile, under Remove (which comes after it), so the tile is
             * the press and Remove still removes. Only once it is uploaded: before then there is
             * nothing settled to take back.
             */}
            {file.pasted && onEdit && !file.loading ? (
              <button
                aria-label={`Edit ${file.name} in the message box`}
                className="absolute inset-0 cursor-pointer rounded-md outline-none transition-colors hover:bg-foreground/5 focus-visible:ring-3 focus-visible:ring-ring/50"
                onClick={() => onEdit(file.id)}
                title="Edit in the message box"
                type="button"
              />
            ) : null}
            <RemoveButton name={file.name} onRemove={() => onRemove(file.id)} />
          </Staged>
        ))}
      </ul>
    </Collapse>
  );
}

/**
 * A file's tile while it uploads: "Uploading…", and for a file sent in parts how much has gone, as a
 * percentage and a thin bar under it, as the upload tiles of chat apps draw it.
 *
 * The bar is a progressbar named for the file, with its value, for a screen reader; never a live
 * region, so eight files going up don't speak over each other. A file sent in one request has no
 * progress to tell (`useUploadPercent` is nothing for it) and keeps the line as it was.
 *
 * Two lines and the bar still fit the tile's fixed height: a 20px icon, the name's 16px line, and
 * this one's 16px with 4px and the 4px bar under it, 60px of the 62px inside.
 */
function UploadingLine({ file, name }: { file?: File; name: string }) {
  const percent = useUploadPercent(file);
  if (percent === undefined)
    return <p className="text-muted-foreground text-xs">Uploading…</p>;
  return (
    <Progress
      aria-label={`Uploading ${name}`}
      className={`gap-1 ${TRACK_ON_MUTED}`}
      value={percent}
    >
      <span className="text-muted-foreground text-xs">Uploading…</span>
      <ProgressValue className="text-xs" />
    </Progress>
  );
}

/** A picture's placeholder while it is sent in parts: the same thin bar, along its foot. */
function PictureProgress({ file, name }: { file?: File; name: string }) {
  const percent = useUploadPercent(file);
  if (percent === undefined) return null;
  return (
    <Progress
      aria-label={`Uploading ${name}`}
      className={`absolute inset-x-2 bottom-2 ${TRACK_ON_MUTED}`}
      value={percent}
    />
  );
}

/**
 * The track drawn in the line color. The primitive's track is `muted`, which is the tile's own
 * fill here, so the part still to go would not show: a file waiting its turn would have no bar.
 */
const TRACK_ON_MUTED = "*:data-[slot=progress-track]:bg-border";

/** A file's tile: the height of a thumbnail, so a row of both reads as one row. */
const FILE_TILE =
  "flex h-20 w-40 flex-col justify-between rounded-md border border-border bg-muted p-2";

/**
 * One picture on the composer: its thumbnail, or, when the browser cannot draw it, the file's tile.
 *
 * A PICTURE THAT WILL NOT DRAW STILL SAYS WHAT IT IS. Pictures up to 100MB can be attached, and a
 * picture can fail to draw in one browser while it is fine on the server: a phone runs out of
 * memory for it, or its bytes are damaged past the part the server checks. The browser's own
 * answer is a broken-image glyph, which tells the person nothing. So the tile turns into the file
 * tile every other file on the composer has: the name, the kind and the size, still removable, and
 * still sent like any other file.
 */
function StagedPicture({
  image,
  onRemove,
}: {
  image: StagedImage;
  onRemove: () => void;
}) {
  // Remembered by address: the preview and the uploaded file are two addresses, and each gets its own try.
  const [failedUrl, setFailedUrl] = useState<string>();
  const name = image.name ?? image.alt ?? "Attachment";

  if (failedUrl === image.url && !image.loading && image.url !== "") {
    const kind = image.mimeType ? kindLabel(image.mimeType, name) : "Image";
    return (
      <Staged className={FILE_TILE}>
        <IconPhoto className="size-5 shrink-0 text-muted-foreground" />
        <div className="min-w-0">
          <p className="truncate font-medium text-xs" title={name}>
            {name}
          </p>
          <p className="truncate text-muted-foreground text-xs">
            {image.size === undefined
              ? kind
              : `${kind} · ${formatBytes(image.size)}`}
          </p>
        </div>
        <RemoveButton name={name} onRemove={onRemove} />
      </Staged>
    );
  }

  return (
    <Staged>
      {image.loading || image.url === "" ? (
        /*
         * The placeholder stands in for the picture, so it carries the picture's role and
         * the picture's name — otherwise the tile is a shape and nothing else, and the only
         * thing a screen reader finds in it is a button offering to remove something
         * unnamed. The file tile has said "Uploading…" in plain text since it was written.
         *
         * A name, not an announcement. `role="status"` would make each of these a live
         * region, and a paste of eight images would interrupt eight times to say so.
         */
        <>
          <Skeleton
            aria-label={`${image.alt ?? "Attachment"}, uploading`}
            className="size-20 rounded-md"
            role="img"
          />
          <PictureProgress file={image.uploadingFile} name={name} />
        </>
      ) : (
        <img
          alt={image.alt ?? "Attachment"}
          className="size-20 rounded-md border border-border object-cover"
          onError={() => setFailedUrl(image.url)}
          src={image.url}
        />
      )}
      <RemoveButton name={image.alt ?? "attachment"} onRemove={onRemove} />
    </Staged>
  );
}

/**
 * One tile, arriving.
 *
 * Entrance only. It leaves the instant it is removed, because that is what the person asked for and
 * because an element held on screen by an animation is an element a test cannot prove is gone — see
 * the note on the collapse above.
 *
 * `layout` is what keeps the removal from reading as a glitch anyway: the tiles to the right of the
 * one that went slide into its place over the same 200ms rather than jumping on a single frame. It
 * is also why `scale` is motion's own prop here, where the rest of this app writes full transform
 * strings for hardware acceleration — a layout animation composes its own transform, and a literal
 * `transform` in `animate` would be overwritten by it mid-flight.
 */
function Staged({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  const shouldReduceMotion = useReducedMotion();

  return (
    <motion.li
      animate={{ opacity: 1, scale: 1 }}
      className={className ? `relative ${className}` : "relative"}
      initial={{ opacity: 0, scale: shouldReduceMotion ? 1 : 0.95 }}
      layout={!shouldReduceMotion}
      transition={{ duration: ENTRANCE_SECONDS, ease: EASE_OUT }}
    >
      {children}
    </motion.li>
  );
}

/**
 * The label names the file, because a composer carrying four attachments otherwise offers a screen
 * reader four buttons all called "Remove".
 *
 * Inside the tile rather than hanging off its corner: the strip animates its own height inside an
 * `overflow-hidden` box, and anything outside the tile is clipped while that runs.
 */
function RemoveButton({
  name,
  onRemove,
}: {
  name: string;
  onRemove: () => void;
}) {
  return (
    <button
      aria-label={`Remove ${name}`}
      className="absolute top-1 right-1 grid size-5 place-items-center rounded-full border border-border bg-background text-muted-foreground shadow-xs outline-none transition-colors after:absolute after:-inset-1.5 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
      onClick={onRemove}
      type="button"
    >
      <IconX className="size-3" />
    </button>
  );
}

/**
 * Whole kilobytes below a megabyte and one decimal above it. A staged attachment is capped at the
 * server's limit (8MB by default, 100MB at the most any server takes today), so this never has to
 * reach gigabytes, and "0.1MB" for a 100KB text file tells the reader less than "98KB" does.
 */
function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)}KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}
