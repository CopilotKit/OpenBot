import {
  IconBrandGithub,
  IconFolder,
  IconGitBranch,
  IconGitPullRequest,
  IconInfoCircle,
} from "@/components/icons";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { CardLabel, CardRows } from "./admin-card-parts";
import { BotCardFrame } from "./bot-card-frame";
import { GitHubLink, plural, SaveDetails, ShaLink } from "./github-code-parts";
import {
  checkoutResultOf,
  savePlanOf,
  saveResultOf,
} from "./github-code-results";
import type { SettingsApprovalBody, SettingsToolCardProps } from "./registry";

/**
 * `get_code_from_github` and `save_code_to_github`, drawn: a Bot getting a repository or a pull
 * request onto its computer through the person's GitHub connection, and saving the commits it made
 * there back to a branch on GitHub, which asks first every time.
 *
 * Each card is the repository as GitHub names it (its mark and `owner/repo`, linked), then what came
 * of the call: for a checkout, the folder, the branches and the pull request it brought; for a save,
 * the branch, the commits, the pull request it opened or retargeted and the files it changed, with a
 * warning in the app's destructive alert when it replaced the branch's history. The approval card
 * shows the same from the plan before anything is saved. Live and after a reload, from the call's
 * arguments and its answer alone.
 *
 * WHAT THE LEADERS SHOW (2026-12-09). Claude Code on the web ends a push with the branch and a
 * button to open a pull request; Codex's cloud tasks end on the diff, the files with their lines
 * added and removed, and Create PR; GitHub's own pull request page names the branch, the commits by
 * title and short hash, and the target branch. So: the branch and the commits by GitHub's names, the
 * pull request as #number and title, and the files with +N −M and the diff, each opening GitHub.
 */

const text = (value: unknown): string =>
  typeof value === "string" ? value.trim() : "";

/** `owner/repo`, linked to the repository on GitHub. */
function RepositoryHeading({ name, url }: { name: string; url: string }) {
  return (
    <GitHubLink href={url} label={`${name} on GitHub`}>
      {name}
    </GitHubLink>
  );
}

export function SaveCodeCard({
  args,
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const saved = state === "done" ? saveResultOf(output) : undefined;
  const branch = text(args.branch);
  const replacing = args.replaceHistory === true;
  return (
    <BotCardFrame
      bot={null}
      caption={
        saved
          ? `${plural(saved.commitCount, "commit", "commits")} saved to ${saved.branch}`
          : state === "running"
            ? branch
              ? `Saving to ${branch}`
              : "Saving code to GitHub"
            : undefined
      }
      fallbackTitle="Save code to GitHub"
      {...(saved
        ? {
            heading: (
              <RepositoryHeading
                name={saved.repository}
                url={saved.repositoryUrl}
              />
            ),
          }
        : {})}
      icon={IconBrandGithub}
      {...(reason ? { reason } : {})}
      state={state === "done" && !saved ? "failed" : state}
      stateWords={{
        running: replacing ? "Replacing" : "Saving",
        done: "Saved",
        refused: "Not saved",
      }}
    >
      {saved ? (
        <SaveDetails made save={saved} showRepository={false} />
      ) : state === "done" ? (
        <p className="text-sm" role="alert">
          This didn't work. Ask your Bot to try again.
        </p>
      ) : null}
    </BotCardFrame>
  );
}

/**
 * The approval card's body while `save_code_to_github` waits: the whole plan, read from the preview
 * (`change.after`, a `SavePlan`). When it replaces the branch's history, that leads, in the app's
 * destructive alert, with how many commits on GitHub leave the branch and what they were called.
 *
 * The server's sentence ("Save 3 commits to … and change pull request #214's target …") is drawn
 * only when there is no plan to draw: every part of it is a row below, and the card's title and
 * caption already say where it saves and that it replaces history, so it read three times (found
 * looking at the card, 9 Dec 2026). Slack and the phone still show it.
 */
export const SaveCodeApproval: SettingsApprovalBody = ({ change }) => {
  const plan = savePlanOf(change.after, change);
  if (!plan)
    return change.summary ? (
      <p className="text-sm [overflow-wrap:anywhere]">{change.summary}</p>
    ) : null;
  return <SaveDetails made={false} save={plan} showRepository />;
};

/** What to call a checkout before it answers: the pull request or the repository asked for. */
function askedCheckout(args: Record<string, unknown>): string {
  const repository = text(args.repository);
  const pr =
    typeof args.pullRequest === "number" && args.pullRequest > 0
      ? args.pullRequest
      : undefined;
  if (pr) return `Getting pull request #${pr}`;
  return repository ? "Getting code from GitHub" : "Getting code";
}

export function GetCodeCard({
  args,
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const got = state === "done" ? checkoutResultOf(output) : undefined;
  const asked = text(args.repository);
  return (
    <BotCardFrame
      bot={null}
      caption={
        got
          ? "On the Bot's computer"
          : state === "running"
            ? askedCheckout(args)
            : undefined
      }
      fallbackTitle={asked || "Get code from GitHub"}
      {...(got
        ? { heading: <RepositoryHeading name={got.repository} url={got.url} /> }
        : {})}
      icon={IconBrandGithub}
      {...(reason ? { reason } : {})}
      state={state === "done" && !got ? "failed" : state}
      stateWords={{
        running: "Getting",
        done: "Ready",
        refused: "Not done",
      }}
    >
      {got ? (
        <div className="flex flex-col gap-3" data-get-code="done">
          <CardRows>
            <Item data-folder={got.folder} size="sm">
              <ItemMedia variant="icon">
                <IconFolder />
              </ItemMedia>
              <ItemContent className="min-w-0">
                <ItemTitle className="w-auto min-w-0 font-mono text-xs">
                  <span className="truncate">{got.folder}</span>
                </ItemTitle>
                {got.checkedOut ? (
                  <ItemDescription className="line-clamp-none break-words">
                    On branch {got.checkedOut}
                  </ItemDescription>
                ) : null}
              </ItemContent>
            </Item>
            {got.pullRequest ? (
              <>
                <Separator />
                <Item data-pull-request={got.pullRequest.number} size="sm">
                  <ItemMedia variant="icon">
                    <IconGitPullRequest />
                  </ItemMedia>
                  <ItemContent className="min-w-0">
                    <ItemTitle className="line-clamp-2 w-auto break-words">
                      {got.pullRequest.url ? (
                        <GitHubLink href={got.pullRequest.url}>
                          #{got.pullRequest.number} {got.pullRequest.title}
                        </GitHubLink>
                      ) : (
                        `#${got.pullRequest.number} ${got.pullRequest.title}`
                      )}
                    </ItemTitle>
                    <ItemDescription className="line-clamp-none break-words">
                      {plural(got.pullRequest.commits, "commit", "commits")}
                      {got.pullRequest.head && got.pullRequest.base
                        ? `, ${got.pullRequest.head} into ${got.pullRequest.base}`
                        : ""}
                    </ItemDescription>
                  </ItemContent>
                </Item>
              </>
            ) : null}
          </CardRows>
          {got.branches.length > 0 ? (
            <div data-section="Branches">
              <CardLabel>
                Branches
                <span className="ml-1.5 font-normal tabular-nums">
                  {got.branches.length}
                </span>
              </CardLabel>
              <CardRows>
                {got.branches.map((branch, index) => (
                  <div data-branch={branch.name} key={branch.name}>
                    {index > 0 ? <Separator /> : null}
                    <Item size="sm">
                      <ItemMedia variant="icon">
                        <IconGitBranch />
                      </ItemMedia>
                      <ItemContent className="min-w-0">
                        <ItemTitle className="line-clamp-none w-auto min-w-0 font-mono text-xs [overflow-wrap:anywhere]">
                          {branch.url ? (
                            <GitHubLink href={branch.url}>
                              {branch.name}
                            </GitHubLink>
                          ) : (
                            <span>{branch.name}</span>
                          )}
                        </ItemTitle>
                      </ItemContent>
                      {branch.commit ? (
                        <ItemActions>
                          <ShaLink
                            sha={branch.commit}
                            url={`${got.url}/commit/${branch.commit}`}
                          />
                        </ItemActions>
                      ) : null}
                    </Item>
                  </div>
                ))}
              </CardRows>
            </div>
          ) : null}
          {got.verified ? null : (
            <p
              className="flex items-start gap-1.5 text-muted-foreground text-xs"
              data-unverified
            >
              <IconInfoCircle aria-hidden className="mt-px size-3.5 shrink-0" />
              <span>
                GitHub listed only part of this repository's files, so not every
                file could be checked against GitHub.
              </span>
            </p>
          )}
        </div>
      ) : state === "done" ? (
        <p className="text-sm" role="alert">
          This didn't work. Ask your Bot to try again.
        </p>
      ) : null}
    </BotCardFrame>
  );
}
