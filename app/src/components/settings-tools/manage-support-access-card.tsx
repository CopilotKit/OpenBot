import { IconLifebuoy } from "@/components/icons";
import { Badge } from "@/components/ui/badge";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import {
  DURATION_MS,
  durationWords,
  endedWords,
  isSupportDuration,
  SUPPORT_ACCESS_TITLE,
  SUPPORT_CAN,
  whenWords,
} from "@/lib/support-access/words";
import {
  AdminChangeCard,
  BeforeAfter,
  CardLabel,
  CardRows,
} from "./admin-card-parts";
import type { SettingsToolCardProps } from "./registry";
import { openScreen, ScreenLink } from "./screen-link";
import type { SettingsChange } from "./settings-change-card";
import { SettingsReadCard } from "./settings-read-card";

/**
 * `manage_support_access`: Admin, Support access in the conversation. Reading it draws what the
 * screen draws (off, or on until when and by whom, and the last few times it was on with who from
 * support came in); turning it on or off is a before and after, then where it stands now, with the
 * one sentence on what support can and can't do. Drawn from the tool's structured output alone, so it
 * is the same live and after a reload.
 *
 * Stacked for the chat column: one group of rows under another, full width.
 */

export const SUPPORT_ACCESS_PATH = "/admin/support-access";

type Person = { id?: string; name: string };

type Entry = {
  id: string;
  staffName: string;
  staffEmail: string;
  enteredAt: string;
  endedAt?: string;
  endReason?: string;
};

type Grant = {
  id: string;
  turnedOnBy: Person;
  turnedOnAt: string;
  duration: string;
  expiresAt: string;
  endedAt?: string;
  endedBy?: Person;
  endReason?: string;
  entries: Entry[];
};

type Access = { on: boolean; current?: Grant; recent: Grant[] };

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value : undefined;

function personOf(value: unknown): Person | undefined {
  if (!isObject(value)) return undefined;
  const name = text(value.name);
  return name ? { name } : undefined;
}

function entryOf(value: unknown): Entry | undefined {
  if (!isObject(value)) return undefined;
  const id = text(value.id);
  const staffName = text(value.staffName);
  const enteredAt = text(value.enteredAt);
  if (!id || !staffName || !enteredAt) return undefined;
  const endedAt = text(value.endedAt);
  const endReason = text(value.endReason);
  return {
    id,
    staffName,
    staffEmail: text(value.staffEmail) ?? "",
    enteredAt,
    ...(endedAt ? { endedAt } : {}),
    ...(endReason ? { endReason } : {}),
  };
}

function grantOf(value: unknown): Grant | undefined {
  if (!isObject(value)) return undefined;
  const id = text(value.id);
  const turnedOnBy = personOf(value.turnedOnBy);
  const turnedOnAt = text(value.turnedOnAt);
  const expiresAt = text(value.expiresAt);
  if (!id || !turnedOnBy || !turnedOnAt || !expiresAt) return undefined;
  const endedAt = text(value.endedAt);
  const endedBy = personOf(value.endedBy);
  const endReason = text(value.endReason);
  return {
    id,
    turnedOnBy,
    turnedOnAt,
    duration: text(value.duration) ?? "",
    expiresAt,
    entries: Array.isArray(value.entries)
      ? value.entries.flatMap((one) => entryOf(one) ?? [])
      : [],
    ...(endedAt ? { endedAt } : {}),
    ...(endedBy ? { endedBy } : {}),
    ...(endReason ? { endReason } : {}),
  };
}

/** Support access as the tool answered it. A state this app doesn't know reads as off, as the API says. */
export function accessOf(value: unknown): Access | undefined {
  if (!isObject(value) || typeof value.state !== "string") return undefined;
  const current = grantOf(value.current);
  return {
    on: value.state === "on" && current !== undefined,
    ...(current ? { current } : {}),
    recent: Array.isArray(value.recent)
      ? value.recent.flatMap((one) => grantOf(one) ?? [])
      : [],
  };
}

/** Support access in a word or two, as the screen's switch row would read it. */
function accessWords(access: Access | undefined): string {
  return access?.on && access.current
    ? `On until ${whenWords(access.current.expiresAt)}`
    : "Off";
}

function actionOf(
  output: Record<string, unknown> | null,
  args: Record<string, unknown>,
) {
  const said = text(output?.action) ?? text(args.action);
  return said === "turn_on" || said === "turn_off" ? said : "read";
}

/** The length a call asked for: the API's default when it named none. */
function askedDuration(args: Record<string, unknown>) {
  return isSupportDuration(args.duration) ? args.duration : "24h";
}

function askedTitle(
  action: "turn_on" | "turn_off",
  args: Record<string, unknown>,
) {
  return action === "turn_on"
    ? `Turn on support access for ${durationWords(askedDuration(args))}`
    : "Turn off support access";
}

export function ManageSupportAccessCard({
  args,
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const action = actionOf(output, args);
  const access = accessOf(output?.supportAccess);
  if (action === "read")
    return (
      <SettingsReadCard
        caption={accessWords(access)}
        icon={IconLifebuoy}
        link={{
          to: SUPPORT_ACCESS_PATH,
          label: openScreen(SUPPORT_ACCESS_TITLE),
        }}
        state={state}
        title={SUPPORT_ACCESS_TITLE}
        {...(reason ? { reason } : {})}
      >
        {access ? <AccessBody access={access} /> : null}
      </SettingsReadCard>
    );
  const before = accessOf(output?.before);
  return (
    <AdminChangeCard
      caption={`Admin · ${SUPPORT_ACCESS_TITLE}`}
      footer={
        state === "done" && access ? (
          <div className="space-y-3">
            <div>
              <CardLabel>What changed</CardLabel>
              <AccessChange
                after={accessWords(access)}
                before={
                  before
                    ? accessWords(before)
                    : action === "turn_on"
                      ? "Off"
                      : "On"
                }
              />
            </div>
            <AccessBody access={access} history={false} />
            <ScreenLink
              label={openScreen(SUPPORT_ACCESS_TITLE)}
              to={SUPPORT_ACCESS_PATH}
            />
          </div>
        ) : null
      }
      icon={IconLifebuoy}
      message={reason}
      state={state}
      title={askedTitle(action, args)}
    />
  );
}

/** One row: Support access, from what it was to what it is. */
function AccessChange({ before, after }: { before: string; after: string }) {
  return (
    <CardRows>
      <Item size="sm">
        <ItemContent className="min-w-0 gap-1">
          <ItemTitle className="w-auto">{SUPPORT_ACCESS_TITLE}</ItemTitle>
          <div className="text-xs" data-testid="before-after">
            <BeforeAfter
              line={{ label: SUPPORT_ACCESS_TITLE, before, after }}
            />
          </div>
        </ItemContent>
      </Item>
    </CardRows>
  );
}

/** Where support access stands, and the last few times it was on, as the screen lists them. */
function AccessBody({
  access,
  history = true,
}: {
  access: Access;
  history?: boolean;
}) {
  const grants = [
    ...(access.on && access.current ? [access.current] : []),
    ...access.recent,
  ].slice(0, 3);
  return (
    <div className="space-y-3">
      <div>
        <CardLabel>Where it stands</CardLabel>
        <CardRows>
          <Item data-support-access={access.on ? "on" : "off"} size="sm">
            <ItemContent className="min-w-0">
              <ItemTitle className="w-auto">{accessWords(access)}</ItemTitle>
              <ItemDescription className="line-clamp-none">
                {access.on && access.current
                  ? `Turned on by ${access.current.turnedOnBy.name}. It turns off by itself then.`
                  : "Support can't enter your organization."}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <Badge variant={access.on ? "warning" : "muted"}>
                {access.on ? "On" : "Off"}
              </Badge>
            </ItemActions>
          </Item>
        </CardRows>
        <p className="mt-2 text-muted-foreground text-xs">{SUPPORT_CAN}</p>
      </div>
      {history && grants.length > 0 ? (
        <div>
          <CardLabel>History</CardLabel>
          <CardRows>
            {grants.map((grant, index) => (
              <div key={grant.id}>
                <GrantRow grant={grant} />
                {index !== grants.length - 1 ? <Separator /> : null}
              </div>
            ))}
          </CardRows>
        </div>
      ) : null}
    </div>
  );
}

/** One time support access was on: when, by whom, how it ended, who from support came in. */
function GrantRow({ grant }: { grant: Grant }) {
  const live = !grant.endedAt;
  const length = durationWords(grant.duration);
  const came = grant.entries.map((entry) => entry.staffName);
  return (
    <Item data-support-grant={grant.id} size="sm">
      <ItemContent className="min-w-0">
        <ItemTitle className="w-auto">
          {length ? `${length} from` : "From"} {whenWords(grant.turnedOnAt)}
        </ItemTitle>
        <ItemDescription className="line-clamp-none">
          {came.length === 0
            ? "Nobody from support came in."
            : `${came.join(", ")} came in.`}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        {live ? (
          <Badge variant="warning">On</Badge>
        ) : (
          <Badge variant="muted">{endedWords(grant.endReason)}</Badge>
        )}
      </ItemActions>
    </Item>
  );
}

/**
 * What the approval card shows while turning support access on waits: the change, from off to on
 * until when, and what support can and can't do. The server's own sentence leads when it sent one.
 */
export function ManageSupportAccessApproval({
  change,
  args,
}: {
  change: SettingsChange;
  args: Record<string, unknown>;
}) {
  const before = accessOf(change.before);
  const duration = askedDuration(args);
  const until = whenWords(
    new Date(Date.now() + DURATION_MS[duration]).toISOString(),
  );
  return (
    <div className="space-y-3">
      <p className="font-medium text-sm [overflow-wrap:anywhere]">
        {change.summary ||
          `Turn on support access for ${durationWords(duration)}`}
      </p>
      <div>
        <CardLabel>What it would change</CardLabel>
        <AccessChange
          after={`On until about ${until}`}
          before={accessWords(before)}
        />
      </div>
      <p className="text-muted-foreground text-xs">{SUPPORT_CAN}</p>
    </div>
  );
}
