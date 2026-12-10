import { type ReactNode, useState } from "react";
import { DiffCounts, DiffFrame } from "@/components/channels/diff-view";
import { Badge, type Tone } from "@/components/gallery/frame";
import {
  IconAlertTriangle,
  IconArrowUpRight,
  IconBrandGithub,
  IconChevronDown,
  IconChevronUp,
  IconGitBranch,
  IconGitCommit,
  IconGitPullRequest,
} from "@/components/icons";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { cn } from "@/lib/utils";
import { CardLabel, CardRows } from "./admin-card-parts";
import {
  type ChangedFile,
  type SaveView,
  shortSha,
} from "./github-code-results";

/**
 * The parts the GitHub code cards are drawn from: links that open GitHub, the save's branch, its
 * commits, its pull request and its files, and the warning a save that replaces a branch's history
 * carries. Drawn the same on the approval card (from the plan) and on the result card (from what was
 * saved), so a person reads the card they approved again once it ran.
 *
 * Stacked for the chat column: every row is the app's `Item` in the admin cards' bordered group
 * (`CardRows`), each list folds after its first few, and the diff is the app's own diff card.
 *
 * Shaped as GitHub draws the same things, since that is where the person checks them: a branch by
 * its name, a commit by its title with its short hash, a pull request as #number and title, and the
 * files with their lines added and removed.
 */

export const plural = (count: number, one: string, many: string): string =>
  `${count} ${count === 1 ? one : many}`;

/** A link that opens GitHub in the person's browser, as every web link in a card does. */
export function GitHubLink({
  href,
  children,
  className,
  label,
}: {
  href: string;
  children: ReactNode;
  className?: string;
  /** Its name for a screen reader, where the words shown aren't enough. */
  label?: string;
}) {
  return (
    <a
      {...(label ? { "aria-label": label } : {})}
      className={cn(
        "min-w-0 rounded-md underline-offset-2 outline-none hover:underline focus-visible:underline focus-visible:ring-3 focus-visible:ring-ring",
        className,
      )}
      data-github-link
      href={href}
      rel="noopener noreferrer"
      target="_blank"
    >
      {children}
    </a>
  );
}

/** A commit's short hash, linked to the commit on GitHub where it is there. */
export function ShaLink({ sha, url }: { sha: string; url?: string }) {
  const short = (
    <span className="font-mono text-muted-foreground text-xs">
      {shortSha(sha)}
    </span>
  );
  return url ? (
    <GitHubLink
      className="[&>span]:hover:text-foreground"
      href={url}
      label={`Commit ${shortSha(sha)} on GitHub`}
    >
      {short}
    </GitHubLink>
  ) : (
    short
  );
}

/** "Open on GitHub ↗": the foot of a card, in the colour of every card's own link. */
export function OpenOnGitHub({ href, label }: { href: string; label: string }) {
  return (
    <a
      className="inline-flex items-center gap-0.5 self-start rounded-md font-medium text-primary text-xs underline-offset-2 outline-none hover:underline focus-visible:underline focus-visible:ring-3 focus-visible:ring-ring"
      data-github-link
      href={href}
      rel="noopener noreferrer"
      target="_blank"
    >
      {label}
      <IconArrowUpRight aria-hidden className="size-3.5" />
    </a>
  );
}

/** A list that shows its first few and folds the rest behind a button, with the count it hides. */
function FoldedList<Value>({
  items,
  shown,
  more,
  children,
}: {
  items: readonly Value[];
  shown: number;
  /** The button's words for what it hides: "3 more commits". */
  more: (hidden: number) => string;
  children: (item: Value, index: number) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  // One more row is never folded away: the button would take its place.
  const folds = items.length > shown + 1;
  const visible = folds && !open ? items.slice(0, shown) : items;
  return (
    <>
      {visible.map((item, index) => children(item, index))}
      {folds ? (
        <>
          <Separator />
          <Button
            aria-expanded={open}
            className="m-1.5 text-muted-foreground"
            onClick={() => setOpen((was) => !was)}
            size="xs"
            variant="ghost"
          >
            {open ? <IconChevronUp /> : <IconChevronDown />}
            {open ? "Show less" : `Show ${more(items.length - shown)}`}
          </Button>
        </>
      ) : null}
    </>
  );
}

/** A group's heading with how many are in it. */
function Labelled({
  label,
  count,
  children,
  section,
}: {
  label: string;
  count?: number;
  children: ReactNode;
  section: string;
}) {
  return (
    <div data-section={section}>
      <CardLabel>
        {label}
        {count !== undefined ? (
          <span className="ml-1.5 font-normal tabular-nums">{count}</span>
        ) : null}
      </CardLabel>
      {children}
    </div>
  );
}

/**
 * The warning a save that replaces a branch's history carries: how many commits on GitHub leave the
 * branch, and which. The app's destructive alert, since those commits are gone from the branch.
 */
export function ReplacedHistory({
  replaced,
  branch,
  made,
  repositoryUrl,
}: {
  replaced: NonNullable<SaveView["replaced"]>;
  branch: string;
  /** Once saved, it says what happened; while it waits, what would. */
  made: boolean;
  repositoryUrl: string;
}) {
  const left = plural(replaced.commits, "commit", "commits");
  const titles = replaced.titles.slice(0, 10);
  const unnamed = replaced.commits - titles.length;
  return (
    <Alert
      data-replaced-history={replaced.commits}
      // A note, not an alarm: it is read again on every reload of the conversation.
      role="note"
      variant="destructive"
    >
      <IconAlertTriangle aria-hidden />
      <AlertTitle>
        {made
          ? `Replaced history: ${left} left the branch`
          : `Replaces history: ${left} on GitHub will leave ${branch}`}
      </AlertTitle>
      <AlertDescription>
        <p>
          {made
            ? titles.length > 0
              ? "The branch now has the Bot's commits in place of these:"
              : "The branch now has the Bot's commits in their place."
            : titles.length > 0
              ? "Saving overwrites the branch with the Bot's commits. These will no longer be on it:"
              : "Saving overwrites the branch with the Bot's commits."}
        </p>
        {titles.length > 0 ? (
          <ul className="mt-1.5 flex list-disc flex-col gap-0.5 pl-4">
            {titles.map((title, index) => (
              // Titles repeat (two "Fix tests"): where each sits is what tells them apart.
              // biome-ignore lint/suspicious/noArrayIndexKey: the list never reorders.
              <li className="break-words" key={index}>
                {title}
              </li>
            ))}
            {unnamed > 0 ? (
              <li className="list-none text-muted-foreground">
                And {plural(unnamed, "more commit", "more commits")}.
              </li>
            ) : null}
          </ul>
        ) : null}
        {made && replaced.previousCommit ? (
          <p className="mt-1.5">
            It was at{" "}
            <GitHubLink
              className="font-mono"
              href={`${repositoryUrl}/commit/${replaced.previousCommit}`}
              label={`Commit ${shortSha(replaced.previousCommit)}, where the branch was, on GitHub`}
            >
              {shortSha(replaced.previousCommit)}
            </GitHubLink>
            .
          </p>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}

/**
 * A row's badge at a phone's width: on a line of its own under the row's words, lined up with them
 * (past the 32px mark and its 12px gap), so a branch name or a pull request's title keeps the row's
 * width instead of squeezing beside it. Beside them from a laptop's width up.
 */
const UNDER_AT_PHONE_WIDTH = "max-sm:basis-full max-sm:pl-11";

/** Where it saves: the repository (on the approval card, whose title doesn't name it) and the branch. */
function Destination({
  save,
  showRepository,
}: {
  save: SaveView;
  showRepository: boolean;
}) {
  const badge: { label: string; tone: Tone } | null = save.replaced
    ? { label: "History replaced", tone: "negative" }
    : save.isNew
      ? { label: "New branch", tone: "positive" }
      : null;
  return (
    <CardRows>
      {showRepository ? (
        <>
          <Item size="sm">
            <ItemMedia variant="icon">
              <IconBrandGithub />
            </ItemMedia>
            <ItemContent className="min-w-0">
              <ItemTitle className="w-auto min-w-0">
                <GitHubLink className="truncate" href={save.repositoryUrl}>
                  {save.repository}
                </GitHubLink>
              </ItemTitle>
            </ItemContent>
          </Item>
          <Separator />
        </>
      ) : null}
      <Item data-branch={save.branch} size="sm">
        <ItemMedia variant="icon">
          <IconGitBranch />
        </ItemMedia>
        <ItemContent className="min-w-0">
          {/* Never cut: at a phone's width beside its badge, "dana/route-plann…" hid which branch. */}
          <ItemTitle className="line-clamp-none w-auto min-w-0 font-mono text-xs [overflow-wrap:anywhere]">
            {save.branchUrl ? (
              <GitHubLink href={save.branchUrl}>{save.branch}</GitHubLink>
            ) : (
              <span>{save.branch}</span>
            )}
          </ItemTitle>
        </ItemContent>
        {badge ? (
          <ItemActions className={UNDER_AT_PHONE_WIDTH}>
            <Badge tone={badge.tone}>{badge.label}</Badge>
          </ItemActions>
        ) : null}
      </Item>
    </CardRows>
  );
}

/** Commits shown before the list folds. */
const COMMITS = 5;

function Commits({ save, made }: { save: SaveView; made: boolean }) {
  if (save.commits.length === 0) return null;
  const unlisted = save.commitCount - save.commits.length;
  return (
    <Labelled
      count={save.commitCount}
      label={made ? "Commits" : "Commits to save"}
      section="Commits"
    >
      <CardRows>
        <FoldedList
          items={save.commits}
          more={(hidden) => plural(hidden, "more commit", "more commits")}
          shown={COMMITS}
        >
          {(commit, index) => (
            <div data-commit={commit.sha ?? commit.local ?? ""} key={index}>
              {index > 0 ? <Separator /> : null}
              <Item size="sm">
                <ItemMedia variant="icon">
                  <IconGitCommit />
                </ItemMedia>
                <ItemContent className="min-w-0">
                  <ItemTitle className="line-clamp-2 w-auto break-words">
                    {commit.url ? (
                      <GitHubLink href={commit.url}>{commit.title}</GitHubLink>
                    ) : (
                      commit.title
                    )}
                  </ItemTitle>
                </ItemContent>
                {/*
                 * Only GitHub's own hash. A commit on the computer is written again on GitHub as a
                 * new commit, so its local hash never appears there and the saved card would show a
                 * different one (found in the end-to-end check, 9 Dec 2026).
                 */}
                {commit.sha ? (
                  <ItemActions>
                    <ShaLink
                      sha={commit.sha}
                      {...(commit.url ? { url: commit.url } : {})}
                    />
                  </ItemActions>
                ) : null}
              </Item>
            </div>
          )}
        </FoldedList>
        {unlisted > 0 ? (
          <>
            <Separator />
            <p className="px-3 py-2.5 text-muted-foreground text-xs">
              And {plural(unlisted, "more commit", "more commits")}.
            </p>
          </>
        ) : null}
      </CardRows>
    </Labelled>
  );
}

/** What happens, or happened, to the pull request, in GitHub's own words for it. */
function PullRequest({ save, made }: { save: SaveView; made: boolean }) {
  const pr = save.pullRequest;
  if (!pr) return null;
  const name = [pr.number ? `#${pr.number}` : "", pr.title ?? ""]
    .filter(Boolean)
    .join(" ");
  const opens = pr.action === "open" || pr.action === "opened";
  const retargets = pr.action === "change_base" || pr.action === "retargeted";
  const description = opens
    ? made
      ? `Opened, into ${pr.base}`
      : `A new pull request, into ${pr.base}`
    : retargets && pr.previousBase
      ? `${made ? "Target changed" : "Target changes"} from ${pr.previousBase} to ${pr.base}`
      : retargets
        ? `${made ? "Target changed" : "Target changes"} to ${pr.base}`
        : `Into ${pr.base}`;
  const badge: { label: string; tone: Tone } | null = !made
    ? null
    : pr.action === "opened"
      ? { label: "Opened", tone: "positive" }
      : pr.action === "retargeted"
        ? { label: "Target changed", tone: "caution" }
        : null;
  return (
    <Labelled label="Pull request" section="Pull request">
      <CardRows>
        <Item data-pull-request={pr.action} size="sm">
          <ItemMedia variant="icon">
            <IconGitPullRequest />
          </ItemMedia>
          <ItemContent className="min-w-0">
            <ItemTitle className="line-clamp-2 w-auto break-words">
              {pr.url ? (
                <GitHubLink href={pr.url}>{name || "Pull request"}</GitHubLink>
              ) : (
                name || "A new pull request"
              )}
            </ItemTitle>
            {/* Never cut: the target it moves to is what the person checks. */}
            <ItemDescription
              className="line-clamp-none break-words"
              data-pull-request-change
            >
              {description}
            </ItemDescription>
          </ItemContent>
          {badge ? (
            <ItemActions className={UNDER_AT_PHONE_WIDTH}>
              <Badge tone={badge.tone}>{badge.label}</Badge>
            </ItemActions>
          ) : null}
        </Item>
      </CardRows>
    </Labelled>
  );
}

/** What GitHub calls a file's change, where it isn't just changed. */
function statusOf(file: ChangedFile): string | null {
  if (file.status === "added") return "New";
  if (file.status === "deleted") return "Deleted";
  if (file.status === "renamed")
    return file.previousPath
      ? `Renamed from ${file.previousPath.split("/").at(-1)}`
      : "Renamed";
  return null;
}

/** Files shown before the list folds. */
const FILES = 6;

/**
 * The files it changes, each with its lines added and removed, then the change itself in the app's
 * diff card, folded after its first rows. A diff cut short says so: the list above is still whole.
 */
function Files({ save, made }: { save: SaveView; made: boolean }) {
  if (save.files.length === 0 && !save.diff) return null;
  const unlisted = save.fileCount - save.files.length;
  const diff = save.diff.replace(/…$/, "").replace(/\n$/, "");
  return (
    <Labelled count={save.fileCount} label="Files changed" section="Files">
      <div className="flex flex-col gap-2">
        {save.files.length > 0 ? (
          <CardRows>
            <div className="flex flex-col">
              <FoldedList
                items={save.files}
                more={(hidden) => plural(hidden, "more file", "more files")}
                shown={FILES}
              >
                {(file, index) => {
                  const status = statusOf(file);
                  return (
                    <div
                      className={cn(
                        "flex min-w-0 items-center gap-2 px-3 py-2 text-xs",
                        index > 0 && "border-border border-t",
                      )}
                      data-file={file.path}
                      data-file-status={file.status}
                      key={file.path}
                    >
                      <span
                        className="min-w-0 flex-1 truncate font-mono"
                        title={file.path}
                      >
                        {file.path}
                      </span>
                      {status ? (
                        <span className="shrink-0 text-muted-foreground">
                          {status}
                        </span>
                      ) : null}
                      {file.binary ? (
                        <span className="shrink-0 text-muted-foreground">
                          Binary
                        </span>
                      ) : (
                        <DiffCounts
                          added={file.additions}
                          removed={file.deletions}
                        />
                      )}
                    </div>
                  );
                }}
              </FoldedList>
              {unlisted > 0 ? (
                <p className="border-border border-t px-3 py-2 text-muted-foreground text-xs">
                  And {plural(unlisted, "more file", "more files")}.
                </p>
              ) : null}
            </div>
          </CardRows>
        ) : null}
        {diff ? (
          /*
           * Drawn as a diff in a Bot's reply is: one surface, its lines running to the frame's own
           * rounded edge (styles.css, `[data-reply-prose]`). In its padded frame, a long line ran
           * into the inner box's edge at a phone's width (found in the end-to-end check, 9 Dec 2026).
           */
          <div data-reply-prose="">
            <DiffFrame text={diff} />
          </div>
        ) : null}
        {save.diffTruncated ? (
          <p className="text-muted-foreground text-xs" data-diff-cut>
            {made
              ? "Only the start of the change shows here. All of it is on GitHub."
              : "Only the start of the change shows here. Every file it changes is listed above."}
          </p>
        ) : null}
        {made && save.diffTruncated ? (
          <OpenOnGitHub
            href={
              save.pullRequest?.url
                ? `${save.pullRequest.url}/files`
                : (save.branchUrl ?? save.repositoryUrl)
            }
            label="See the whole change on GitHub"
          />
        ) : null}
      </div>
    </Labelled>
  );
}

/**
 * Everything a save does, or did: the warning when it replaces history, where it goes, its commits,
 * its pull request and its files.
 */
export function SaveDetails({
  save,
  made,
  showRepository,
}: {
  save: SaveView;
  made: boolean;
  showRepository: boolean;
}) {
  return (
    <div
      className="flex flex-col gap-3"
      data-save-code={made ? "done" : "approval"}
    >
      {save.replaced ? (
        <ReplacedHistory
          branch={save.branch}
          made={made}
          replaced={save.replaced}
          repositoryUrl={save.repositoryUrl}
        />
      ) : null}
      <Labelled label={made ? "Branch" : "Saves to"} section="Branch">
        <Destination save={save} showRepository={showRepository} />
      </Labelled>
      <Commits made={made} save={save} />
      <PullRequest made={made} save={save} />
      <Files made={made} save={save} />
    </div>
  );
}
