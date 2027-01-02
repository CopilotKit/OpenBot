import { RESEARCH_ROLES } from "@openbot/shared/research";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { IconChevronRight, IconPlugOff, IconWorld } from "@/components/icons";
import { PageRows } from "@/components/layout/page-shell";
import { PluginLogo } from "@/components/plugins/plugin-logo";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { SearchInput } from "@/components/ui/search-input";
import { Separator } from "@/components/ui/separator";
import { appsQueryOptions } from "@/lib/apps/queries";
import { useAppsOpen } from "@/lib/enterprise/apps-open";
import { loadFailure } from "@/lib/load-failure";
import { toolInWords, toolMatches, toolName } from "@/lib/plugins/tool-words";
import { declares, undeclaredElsewhere } from "@/lib/skills/form";

/**
 * Which tools this skill says it needs.
 *
 * WHY IT MATTERS THAT THIS EXISTS AT ALL. Selection is over skills: before a run the deployment asks
 * its own model which skills the message needs, and the Bot is built with those skills' tools plus
 * every granted tool no skill claims. A deployment where no skill declares anything has nothing to
 * select on, so every Bot is offered its whole catalogue, which is the case the narrowing was built
 * to fix.
 *
 * A DECLARATION IS NOT A GRANT, and this is the one thing the screen has to get across. Anybody
 * signed in may write a skill; adding an MCP server is an administrator's decision. Naming a tool
 * here does not make it callable: the offer is intersected with what the Bot was granted. Said in the
 * section's description, because the failure it prevents is somebody ticking boxes expecting access.
 *
 * ONE ROW PER APP, AND A DIALOG FOR ITS TOOLS. The picker used to be a wrap of buttons per app, one
 * per tool, named in snake case with a pencil glyph on writes. At a dozen tools it read as noise,
 * and which ones were on did not survive a glance. A set of choices is a summary, a chevron and a
 * dialog in the layout skill's vocabulary, which is what each app's row is now.
 *
 * PART OF THE FORM, unlike granting. What a skill needs is the author's draft until they press save,
 * so the dialog changes the form's value and nothing else.
 */

/** One group of choices: an app, web research, or refs no connector here offers. */
type ToolGroup = {
  key: string;
  title: string;
  media: ReactNode;
  tools: {
    ref: string;
    title: string;
    /** The vendor's own name, which is what its documentation calls it. */
    name?: string;
    /** What it does in one sentence, or null where the vendor's says nothing a person can read. */
    description: string | null;
    writes: boolean;
    /** Whether the dialog's search finds it. */
    matches: (typed: string) => boolean;
  }[];
  /** Refs no connector here offers: shown so they can be removed, never offered for adding. */
  unavailable?: boolean;
};

/** An app's key as words, `acme-wiki` → "Acme wiki", for an app no longer here to name it. */
export function toolTitle(name: string): string {
  const words = name.replace(/[_-]+/g, " ").trim();
  return words ? words[0]?.toUpperCase() + words.slice(1) : name;
}

/** A ref no connector here offers, `acme-crm/find_contact`, by its tool: "Find contact". */
function elsewhereName(ref: string): string {
  const split = ref.indexOf("/");
  return split === -1
    ? toolTitle(ref)
    : toolName(ref.slice(0, split), ref.slice(split + 1));
}

/** The app a ref no connector here offers names, `acme-crm/find_contact`, as "Acme crm". */
function elsewhereApp(ref: string): string {
  const split = ref.indexOf("/");
  return toolTitle(split === -1 ? ref : ref.slice(0, split));
}

/** Whether a dialog's tools are enough to want a search over them. */
const SEARCH_FROM = 8;

function summary(held: number, total: number, unavailable?: boolean): string {
  if (unavailable) return held === 1 ? "1 tool" : `${held} tools`;
  if (held === 0) return "None";
  if (held === total) return total === 1 ? "1 tool" : `All ${total} tools`;
  return `${held} of ${total} tools`;
}

export function SkillTools({
  selected,
  onChange,
}: {
  selected: string[];
  onChange: (refs: string[]) => void;
}) {
  const plugins = useQuery(appsQueryOptions());
  // Apps open: anybody adds an app, so an app not added yet is not an admin's to add.
  const appsOpen = useAppsOpen() === true;
  const [open, setOpen] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  /*
   * Ticked when the skill declares this tool under any connector's name: a shipped skill naming
   * `google-drive/search_files` loads Composio's `GOOGLEDRIVE_FIND_FILE` (`declares`), so that row
   * is what it uses here, and unticking it removes the declaration that covers it.
   */
  const held = { has: (ref: string) => declares(selected, ref) };

  const toggle = (ref: string, on: boolean) => {
    /*
     * Rebuilt rather than mutated, so the array handed to the form is a new one. React Form compares
     * by reference; mutating in place leaves the field looking unchanged and Save disabled.
     */
    const others = selected.filter((each) => !declares([each], ref));
    onChange(on ? [...others, ref] : others);
  };

  if (plugins.isPending) return null;
  if (!plugins.data) {
    return (
      <p className="mt-4 text-destructive text-sm" role="alert">
        {loadFailure(
          plugins.error,
          "Couldn't load the tools. Try again in a moment.",
        )}
      </p>
    );
  }

  /* Only apps that offer something: a heading with nothing under it reads as a failed draw. */
  const servers = plugins.data.filter((server) => server.tools.length > 0);
  /*
   * Declared, and offered by nothing connected here. Shown rather than dropped: a package ships
   * skills declaring tools for apps nobody has added yet, and leaving them out would state part of
   * the declaration as if it were all of it.
   */
  const elsewhere = undeclaredElsewhere(
    selected,
    servers.flatMap((server) => server.tools.map((tool) => tool.ref)),
  );

  const groups: ToolGroup[] = [
    ...servers.map((server) => ({
      key: server.id,
      title: server.title,
      media: (
        <PluginLogo appId={server.id} logo={server.logo} name={server.title} />
      ),
      /*
       * In words and what each does in one sentence (`toolInWords`), as every list of an app's tools
       * says them. FOUND IN DOGFOODING (9 Dec 2026): a GitHub of hundreds of actions listed
       * "GITHUB ACTIONS DOWNLOAD STEP LOGS FOR WORKFLOW RUN JOB" over the vendor's first sentence.
       */
      tools: server.tools.map((tool) => {
        const { label, summary } = toolInWords(server.id, tool);
        return {
          ref: tool.ref,
          title: label,
          name: tool.name,
          description: summary,
          writes: tool.effect === "write",
          matches: (typed: string) => toolMatches(server.id, tool, typed),
        };
      }),
    })),
    {
      key: "research",
      title: "Web research",
      media: <IconWorld />,
      tools: RESEARCH_ROLES.map((role) => ({
        ref: role.ref,
        title: role.label,
        description: "Uses whichever research connector the Bot can use.",
        writes: false,
        matches: (typed: string) =>
          role.label.toLowerCase().includes(typed.toLowerCase()),
      })),
    },
    ...(elsewhere.length > 0
      ? [
          {
            key: "elsewhere",
            title: "Not available here",
            media: <IconPlugOff />,
            unavailable: true,
            tools: elsewhere.map((ref) => ({
              ref,
              // Named from the ref, as the skill's own page names it: "Find contact", from Acme crm.
              title: elsewhereName(ref),
              description: `${elsewhereApp(ref)}: no connector here offers this.`,
              writes: false,
              matches: (typed: string) =>
                ref.toLowerCase().includes(typed.toLowerCase()),
            })),
          },
        ]
      : []),
  ];
  const current = groups.find((group) => group.key === open);
  const typed = search.trim();
  const shown = current
    ? typed
      ? current.tools.filter((tool) => tool.matches(typed))
      : current.tools
    : [];

  return (
    <>
      <PageRows>
        {groups.map((group, index) => {
          const count = group.tools.filter((tool) => held.has(tool.ref)).length;
          return (
            <div key={group.key}>
              {/* A real button with no children: children passed to `render` replace the row's own. */}
              <Item
                render={
                  <button
                    onClick={() => {
                      setSearch("");
                      setOpen(group.key);
                    }}
                    type="button"
                  />
                }
                size="sm"
              >
                <ItemContent>
                  <ItemTitle>{group.title}</ItemTitle>
                  <ItemDescription>
                    {group.unavailable
                      ? "This skill asks for these, but no connector here offers them."
                      : count > 0
                        ? group.tools
                            .filter((tool) => held.has(tool.ref))
                            .map((tool) => tool.title)
                            .join(", ")
                        : group.tools.length === 1
                          ? "1 tool"
                          : `${group.tools.length} tools`}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <span className="text-muted-foreground text-xs">
                    {summary(count, group.tools.length, group.unavailable)}
                  </span>
                  <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
                </ItemActions>
              </Item>
              {index !== groups.length - 1 && <Separator />}
            </div>
          );
        })}
      </PageRows>

      <Dialog
        onOpenChange={(next) => {
          if (!next) setOpen(null);
        }}
        open={current !== undefined}
      >
        {current ? (
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{current.title}</DialogTitle>
              <DialogDescription>
                {current.unavailable
                  ? appsOpen
                    ? "These do nothing until the connector is added. Untick one to remove it from the skill."
                    : "These do nothing until an admin adds the connector. Untick one to remove it from the skill."
                  : "Using this skill loads the tools you tick for that reply."}
              </DialogDescription>
            </DialogHeader>
            {/*
             * An app can offer hundreds of tools: past a handful, a search over what each says and
             * its stored name (`toolMatches`), above the list rather than inside its scroll.
             */}
            {current.tools.length >= SEARCH_FROM ? (
              <SearchInput
                aria-label={`Search ${current.title} tools`}
                className="mt-4"
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search tools"
                value={search}
              />
            ) : null}
            <DialogBody className="mt-4 overflow-y-auto">
              {shown.length === 0 ? (
                <p className="text-muted-foreground text-sm">
                  {`No tool matches "${search.trim()}".`}
                </p>
              ) : null}
              <div className="flex flex-col gap-px">
                {shown.map((tool) => (
                  <Item
                    key={tool.ref}
                    size="sm"
                    title={tool.name}
                    variant="muted"
                  >
                    <ItemContent>
                      <ItemTitle>{tool.title}</ItemTitle>
                      {tool.description ? (
                        <ItemDescription>{tool.description}</ItemDescription>
                      ) : null}
                    </ItemContent>
                    <ItemActions>
                      {/*
                       * Writes are marked: "this one changes something at the vendor" is the part
                       * worth seeing before ticking it.
                       */}
                      {tool.writes ? (
                        <span className="text-warning text-xs">
                          changes things
                        </span>
                      ) : null}
                      <Checkbox
                        aria-label={`Use ${tool.title}`}
                        checked={held.has(tool.ref)}
                        onCheckedChange={(checked) =>
                          toggle(tool.ref, checked === true)
                        }
                      />
                    </ItemActions>
                  </Item>
                ))}
              </div>
            </DialogBody>
            <DialogFooter className="mt-4 justify-between">
              {current.unavailable ? (
                <span />
              ) : (
                <Button
                  onClick={() => {
                    // The tools the search shows, so it never ticks what nobody could see.
                    const refs = shown.map((tool) => tool.ref);
                    const all = refs.every((ref) => held.has(ref));
                    onChange(
                      all
                        ? selected.filter(
                            (ref) => !refs.some((one) => declares([ref], one)),
                          )
                        : [
                            ...selected,
                            ...refs.filter((ref) => !held.has(ref)),
                          ],
                    );
                  }}
                  size="sm"
                  type="button"
                  variant="ghost"
                >
                  {shown.every((tool) => held.has(tool.ref))
                    ? "Clear all"
                    : "Select all"}
                </Button>
              )}
              <Button onClick={() => setOpen(null)} size="sm" type="button">
                Done
              </Button>
            </DialogFooter>
          </DialogContent>
        ) : null}
      </Dialog>
    </>
  );
}
