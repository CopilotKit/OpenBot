import type { ReactNode } from "react";
import { IconSparkles } from "@/components/icons";
import { SHARING_CHOICES } from "@/components/settings/learning-sharing";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { skillTitle } from "@/lib/learning/display";
import { CardRows } from "./admin-card-parts";
import type { SettingsToolCardProps } from "./registry";
import { WHO_APPROVES } from "./review-learned-skills-card";
import { SettingsReadCard } from "./settings-read-card";
import {
  counted,
  dayOf,
  isObject,
  Labelled,
  SwitchLook,
  screenLinkOf,
  text,
} from "./skills-card-parts";

/**
 * `get_learned_skills`: what Automatic learning has for the person, as Skills and the learning
 * review show it. The skills OpenBot proposed and waiting for review, the skills learned from their
 * own recordings with who else's Bots may use each, and for an admin the requests to share one with
 * every Bot. Then the switches and choices Learning keeps, each drawn as its row on the screen.
 */

type Proposal = {
  id: string;
  title: string;
  description: string;
  operation: string;
  person: string | null;
};

type Learned = {
  name: string;
  description: string;
  open: boolean;
  sharing: string;
};

type Request = {
  id: string;
  person: string;
  skillName: string;
  requestedAt: string;
};

const list = <T,>(
  value: unknown,
  read: (one: Record<string, unknown>) => T | null,
) =>
  (Array.isArray(value) ? value : []).flatMap((one) => {
    if (!isObject(one)) return [];
    const read_ = read(one);
    return read_ ? [read_] : [];
  });

const proposalOf = (one: Record<string, unknown>): Proposal | null =>
  text(one.title)
    ? {
        id: text(one.id) || text(one.title),
        title: text(one.title),
        description: text(one.description),
        operation: text(one.operation),
        person: text(one.person) || null,
      }
    : null;

const learnedOf = (one: Record<string, unknown>): Learned | null =>
  text(one.name)
    ? {
        name: text(one.name),
        description: text(one.description),
        open: one.open === true,
        sharing: text(one.sharing),
      }
    : null;

const requestOf = (one: Record<string, unknown>): Request | null =>
  text(one.skillName)
    ? {
        id: text(one.id) || text(one.skillName),
        person: text(one.person),
        skillName: text(one.skillName),
        requestedAt: text(one.requestedAt),
      }
    : null;

const flag = (value: unknown): boolean | null =>
  typeof value === "boolean" ? value : null;

/** What a proposal would do to Skills, in the review's words. */
function operationLabel(proposal: Proposal): string {
  const title = skillTitle(proposal.title, proposal.description);
  if (proposal.operation === "update") return `Update to ${title}`;
  if (proposal.operation === "remove") return `Remove ${title}`;
  return "New skill";
}

/** Rows drawn in each list; the rest are counted. */
const SHOWN = 5;

/** A list of rows, with a last line for the ones not drawn. */
function Rows<T>({
  items,
  row,
  noun,
}: {
  items: readonly T[];
  row: (item: T) => { key: string; node: ReactNode };
  noun: [string, string];
}) {
  const shown = items.slice(0, SHOWN);
  const more = items.length - shown.length;
  return (
    <CardRows>
      {shown.map((item, index) => {
        const { key, node } = row(item);
        return (
          <div key={key}>
            {index > 0 ? <Separator /> : null}
            {node}
          </div>
        );
      })}
      {more > 0 ? (
        <>
          <Separator />
          <p className="px-3 py-2.5 text-muted-foreground text-xs">
            And {more} more {more === 1 ? noun[0] : noun[1]}.
          </p>
        </>
      ) : null}
    </CardRows>
  );
}

/** One setting as its row on the screen: its name, what it is set to, and its switch. */
function SettingRow({
  title,
  description,
  on,
}: {
  title: string;
  description?: string;
  on?: boolean;
}) {
  return (
    <Item data-setting={title} size="sm">
      <ItemContent className="min-w-0">
        <ItemTitle className="line-clamp-2 w-auto">{title}</ItemTitle>
        {description ? (
          <ItemDescription className="line-clamp-none">
            {description}
          </ItemDescription>
        ) : null}
      </ItemContent>
      {on === undefined ? null : (
        <ItemActions>
          <SwitchLook on={on} />
        </ItemActions>
      )}
    </Item>
  );
}

/** Where a learned skill reaches, as Your skills says it under its name. */
function reachOf(skill: Learned, mode: string | null): string {
  if (skill.sharing === "requested") return "Asked to share";
  if (mode === "open" || (mode === "choose" && skill.open))
    return "Every Bot may use it";
  return "Only your Bots use it";
}

export function GetLearnedSkillsCard({
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const organization = output?.scope === "organization";
  const learning = isObject(output?.learning) ? output.learning : {};
  const proposals = list(output?.proposals, proposalOf);
  const skills = list(output?.skills, learnedOf);
  const requests = list(output?.sharingRequests, requestOf);
  const unavailable = text(output?.unavailable);
  const enabled = flag(learning.enabled);
  const autoApprove = flag(learning.autoApprove);
  const canReview = learning.canReview === true;
  const sharingAllowed = flag(learning.sharingAllowed);
  const whoApproves = WHO_APPROVES[text(learning.whoApproves)];
  const mode = text(learning.sharingMode) || null;
  const choice = SHARING_CHOICES.find((one) => one.mode === mode);
  const settings: { title: string; description?: string; on?: boolean }[] = [
    ...(enabled === null
      ? []
      : [
          {
            title: "Automatic learning",
            description: enabled
              ? "OpenBot learns from finished conversations and proposes skills."
              : "OpenBot doesn't learn from conversations.",
            on: enabled,
          },
        ]),
    ...(whoApproves
      ? [
          {
            title: "Who approves skills learned from people's recordings",
            description: whoApproves.title,
          },
        ]
      : []),
    ...(autoApprove === null
      ? []
      : [
          {
            title: "Approve new skills automatically",
            description:
              "New skills go to your Bots without waiting for your review.",
            on: autoApprove,
          },
        ]),
    ...(choice
      ? [
          {
            title: "Who else's Bots use your skills",
            description:
              sharingAllowed === false
                ? "Only my Bots. An admin hasn't turned on sharing skills with every Bot."
                : choice.title,
          },
        ]
      : []),
  ];
  const caption = [
    proposals.length > 0
      ? `${proposals.length} waiting for review`
      : "Nothing waiting for review",
    organization
      ? requests.length > 0
        ? counted(requests.length, "request to share", "requests to share")
        : null
      : counted(skills.length, "skill learned", "skills learned"),
  ]
    .filter(Boolean)
    .join(", ");
  const link = screenLinkOf(output?.screens) ?? {
    to: organization ? "/admin/learning" : "/skills",
    label: organization ? "Open Automatic learning" : "Open Skills",
  };
  return (
    <SettingsReadCard
      caption={
        unavailable ? "Learning can't be read right now." : `${caption}.`
      }
      icon={IconSparkles}
      link={link}
      state={state}
      title={organization ? "Automatic learning" : "Your learned skills"}
      {...(reason ? { reason } : {})}
    >
      {unavailable ? (
        <p className="text-muted-foreground text-sm" role="status">
          {unavailable}
        </p>
      ) : null}
      {proposals.length > 0 ? (
        <Labelled label="Proposed skills">
          {!organization && !canReview ? (
            <p className="mb-1.5 text-muted-foreground text-xs">
              An admin reviews these. You can read what Learning proposes here.
            </p>
          ) : null}
          <Rows
            items={proposals}
            noun={["proposed skill", "proposed skills"]}
            row={(proposal) => ({
              key: proposal.id,
              node: (
                <Item data-proposal={proposal.title} size="sm">
                  <ItemContent className="min-w-0">
                    <ItemTitle className="w-auto min-w-0">
                      <span className="truncate">
                        {skillTitle(proposal.title, proposal.description)}
                      </span>
                    </ItemTitle>
                    {proposal.description ? (
                      <ItemDescription>{proposal.description}</ItemDescription>
                    ) : null}
                    <p className="text-muted-foreground text-xs">
                      {[
                        operationLabel(proposal),
                        proposal.person
                          ? `Learned from ${proposal.person}'s recordings`
                          : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  </ItemContent>
                </Item>
              ),
            })}
          />
        </Labelled>
      ) : null}
      {!organization && skills.length > 0 ? (
        <Labelled label="Your skills">
          <Rows
            items={skills}
            noun={["skill", "skills"]}
            row={(skill) => ({
              key: skill.name,
              node: (
                <Item data-learned={skill.name} size="sm">
                  <ItemContent className="min-w-0">
                    <ItemTitle className="w-auto min-w-0">
                      <span className="truncate">
                        {skillTitle(skill.name, skill.description)}
                      </span>
                      <span className="shrink-0 font-normal text-muted-foreground text-xs">
                        Learned
                      </span>
                    </ItemTitle>
                    {skill.description ? (
                      <ItemDescription>{skill.description}</ItemDescription>
                    ) : null}
                    <p className="text-muted-foreground text-xs">
                      {reachOf(
                        skill,
                        sharingAllowed === false ? "closed" : mode,
                      )}
                    </p>
                  </ItemContent>
                </Item>
              ),
            })}
          />
        </Labelled>
      ) : null}
      {organization && requests.length > 0 ? (
        <Labelled label="Sharing requests">
          <Rows
            items={requests}
            noun={["request", "requests"]}
            row={(request) => {
              const day = request.requestedAt
                ? dayOf(request.requestedAt)
                : null;
              return {
                key: request.id,
                node: (
                  <Item data-request={request.skillName} size="sm">
                    <ItemContent className="min-w-0">
                      <ItemTitle className="w-auto min-w-0">
                        <span className="truncate">
                          {skillTitle(request.skillName)}
                        </span>
                      </ItemTitle>
                      <ItemDescription>
                        {[
                          request.person ? `Asked by ${request.person}` : null,
                          day,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </ItemDescription>
                    </ItemContent>
                  </Item>
                ),
              };
            }}
          />
        </Labelled>
      ) : null}
      {settings.length > 0 ? (
        <Labelled label="Settings">
          <Rows
            items={settings}
            noun={["setting", "settings"]}
            row={(setting) => ({
              key: setting.title,
              node: <SettingRow {...setting} />,
            })}
          />
        </Labelled>
      ) : null}
    </SettingsReadCard>
  );
}
