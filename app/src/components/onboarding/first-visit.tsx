import { useQuery } from "@tanstack/react-query";
import {
  createContext,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { BotOrb } from "@/components/agents/bot-orb";
import { OpenBotOrb } from "@/components/agents/openbot-orb";
import {
  type Icon,
  IconBrain,
  IconBuilding,
  IconChevronLeft,
  IconPlug,
  IconShieldCheck,
  IconUserCircle,
  IconX,
} from "@/components/icons";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { useListedBots } from "@/lib/chief-of-staff/coordinator";
import {
  deploymentCapabilitiesQueryOptions,
  useFrameDesign,
} from "@/lib/deployment/queries";
import { markRedesign } from "@/lib/deployment/redesign-root";
import { finishAttributes } from "@/lib/finish";
import { appConfig } from "@/lib/generated/application-config";
import type { ActivityRow } from "@/lib/onboarding/activity";
import { useOnboardingFacts } from "@/lib/onboarding/facts";
import { type StepId, termsProgress } from "@/lib/onboarding/steps";
import { useCurrentOrganizationInWords } from "@/lib/organizations/queries";
import { SignOutButton } from "./page-sign-out";
import { type SetupIdentity, useSetup } from "./setup-context";

const PRODUCT = appConfig.brand.productName;

/**
 * The places in the first visit's frame that a step fills from inside its own content: Back in the
 * header, the fine print and the step's buttons in the footer. Elements, once the frame has drawn
 * them; null outside the frame, where a step lays its buttons out as it always did.
 */
type Slots = {
  back: HTMLElement | null;
  fine: HTMLElement | null;
  actions: HTMLElement | null;
};

const FirstVisitSlots = createContext<Slots | null>(null);

/**
 * Whether the server has said which design this person gets (`redesign`), so onboarding draws one
 * look from its first frame and never swaps today's for the new one under the person. One that
 * can't be made yet (no organization) is today's design, as `useRedesign` reads it. A read that
 * failed is not known, never today's design (`useFrameDesign`): the page says OpenBot isn't
 * answering, and asks again.
 */
export function useDesignKnown(): boolean {
  return useFrameDesign() !== undefined;
}

/** Whether this is drawn inside the first visit's frame (the new design's onboarding). */
export function useInFirstVisit(): boolean {
  return useContext(FirstVisitSlots) !== null;
}

/**
 * THE FIRST VISIT, AS THE NEW DESIGN DRAWS IT: one card over the tinted page, the OpenBot side on
 * the left (its orb, its name and what the person has set up so far) and the step on the right,
 * with the step's place in setup and Back at the top and its buttons at the foot. On a phone the
 * card is the whole screen and the left side gives way to the orb above the first step's heading.
 *
 * Only the look: every step is the real one, behind the same gates (`routes/_authed/onboarding.tsx`
 * and the terms page), and no signed-in sidebar is drawn behind it.
 *
 * The design's close, "Close setup", is the X at the header's right wherever onboarding offers one
 * (`Setup.close`: it finishes setup and goes on); the terms have none, since they must be agreed to.
 * Sign out is at the card's foot, on the line of the step's buttons: under the OpenBot side, where
 * the person's own facts are and where the app keeps the account menu that has it, or at the left
 * of the footer on a phone. The design draws no Sign out in setup, as Claude's and ChatGPT's keep
 * theirs in the account menu at the foot of the sidebar.
 */
export function FirstVisitFrame({
  children,
  identity,
  termsFirst = false,
}: {
  children: ReactNode;
  /** What the step is typing in now, over what is saved (About you's name and organization). */
  identity?: SetupIdentity;
  /**
   * The terms page, before a new person's setup (OpenBot Cloud): the first of setup's dashes, of
   * the steps onboarding will have after it (`TermsSteps`).
   */
  termsFirst?: boolean;
}) {
  const setup = useSetup();
  const [back, setBack] = useState<HTMLElement | null>(null);
  const [fine, setFine] = useState<HTMLElement | null>(null);
  const [actions, setActions] = useState<HTMLElement | null>(null);
  const bots = useBots();
  // The card wears the first listed Bot's finish: the light at the foot of the OpenBot side.
  const lead = bots[0];
  const progress = setup?.progress;
  return (
    <FirstVisitSlots.Provider value={{ back, fine, actions }}>
      <Behind bots={bots} />
      <div aria-hidden className="fv-backdrop" data-first-visit-backdrop="" />
      <section
        aria-labelledby="first-visit-heading"
        className="fv-card"
        data-first-visit=""
        {...(lead ? finishAttributes(lead.avatarSeed, lead.finish) : {})}
      >
        <aside aria-hidden className="fv-preview" data-first-visit-preview="">
          <OpenBotOrb className="fv-logo" size={62} />
          <strong>{PRODUCT}</strong>
          {setup ? (
            <Summary
              identity={{ ...setup.identity, ...identity }}
              rows={setup.rows}
              step={setup.step}
            />
          ) : null}
        </aside>
        <div className="fv-shell">
          <header className="fv-header">
            <span className="fv-back" ref={setBack} />
            {progress ? (
              <Steps progress={progress} />
            ) : termsFirst ? (
              <TermsSteps />
            ) : (
              <span className="fv-steps" />
            )}
            {setup?.close ? (
              <button
                aria-label="Close setup"
                className="fv-header-button"
                data-first-visit-close=""
                disabled={setup.closing}
                onClick={setup.close}
                type="button"
              >
                <IconX aria-hidden className="fv-icon" />
              </button>
            ) : (
              // The close's place, kept where there is none (the terms), so the header never moves.
              <span aria-hidden className="fv-close-place" />
            )}
          </header>
          <div className="fv-body" data-first-visit-body="">
            {children}
            {setup?.closeError ? (
              <p className="fv-error" role="alert">
                {setup.closeError}
              </p>
            ) : null}
          </div>
          <footer className="fv-footer">
            <span className="fv-fine-place" ref={setFine} />
            <span className="fv-actions" ref={setActions} />
            {/* After the step's buttons, so the keyboard reaches them first. */}
            <SignOutButton className="fv-sign-out" />
          </footer>
        </div>
      </section>
    </FirstVisitSlots.Provider>
  );
}

/**
 * SETUP'S DASHES, AS THE DESIGN DRAWS THEM (its `obSteps`): one 3px dash per step, 5 apart across
 * 114, in the rule's colour, each reached step (the one on screen and those before it) in ink.
 * Read as one progress bar, at the step on screen of how many.
 */
function Steps({
  progress,
}: {
  progress: { position: number; total: number };
}) {
  return (
    <div
      aria-label="Setup progress"
      aria-valuemax={progress.total}
      aria-valuemin={1}
      aria-valuenow={progress.position}
      aria-valuetext={`Step ${progress.position} of ${progress.total}`}
      className="fv-steps"
      data-first-visit-steps=""
      role="progressbar"
    >
      {Array.from({ length: progress.total }, (_, i) => i + 1).map(
        (position) => (
          <i
            data-current={position === progress.position ? "" : undefined}
            data-reached={position <= progress.position ? "" : undefined}
            key={position}
          />
        ),
      )}
    </div>
  );
}

/**
 * The terms page's dashes: the first, of the steps this person's onboarding will have after it
 * (`termsProgress`), so the count never changes when setup goes on. Decided from every answer, as
 * onboarding decides them (`useOnboardingFacts`); until then the dashes' place is kept, empty.
 */
function TermsSteps() {
  const { facts } = useOnboardingFacts();
  if (!facts) return <span className="fv-steps" />;
  return <Steps progress={termsProgress(facts)} />;
}

/**
 * WHAT THE CARD SITS OVER: a still picture of the app's frame, as the design shows the card over the
 * app blurred under its tint (`#firstVisit::backdrop`). Never the app itself: a gate draws no
 * signed-in rails, no links and nothing of the person's work (HANDOFF, "Sign-in, first run & deep
 * links"). Only the frame's shape in its own colours, the rail, the list and the page, with the
 * person's Bots as the orbs on the rail: the same Bots the card already shows, with no names. The
 * tint's blur over it leaves colour and shape, never words. No Bots, no orbs.
 */
function Behind({ bots }: { bots: ReturnType<typeof useBots> }) {
  return (
    <div aria-hidden className="fv-behind" data-first-visit-behind="" inert>
      <div className="fv-behind-rail">
        {bots.slice(0, 8).map((bot) => (
          <BotOrb
            finish={bot.finish}
            key={bot.id}
            name=""
            seed={bot.avatarSeed}
            size={28}
          />
        ))}
      </div>
      <div className="fv-behind-list" />
      <div className="fv-behind-page" />
    </div>
  );
}

/** The person's Bots in their own order, as the server lists them; none while it hasn't. */
/**
 * The Bots the card shows: those the new design lists (`useListedBots`), never the coordinator, and
 * none until it is known which Bot that is.
 */
function useBots() {
  const listed = useQuery(agentListQueryOptions());
  return useListedBots(listed.data) ?? [];
}

/**
 * Which of setup's facts each step has reached, in the design's order: the name and organization
 * from About you on, the AI from Your AI, the apps, then how approvals and notifications are set.
 */
const REACHED: Record<StepId, number> = {
  welcome: 0,
  about: 2,
  ai: 3,
  apps: 4,
  preferences: 5,
  business: 5,
  task: 5,
};

/**
 * WHAT IS SET UP SO FAR, UNDER THE OPENBOT NAME: the person's name and organization, their AI,
 * their apps and their approvals, each from what the server says (`useSetupActivity`), never a
 * sample. A fact comes in with the step that sets it and stays for the steps after it; one with
 * nothing to say yet keeps the design's word for it.
 */
function Summary({
  identity,
  rows,
  step,
}: {
  identity: SetupIdentity;
  rows: readonly ActivityRow[];
  step: StepId;
}) {
  const reached = REACHED[step];
  if (!reached) return null;
  const named = (prefix: string) =>
    rows
      .filter((row) => row.id.startsWith(prefix) && row.sidebarName)
      .map((row) => row.sidebarName)
      .join(", ");
  const preferences = rows
    .filter((row) => row.id.startsWith("preference:"))
    .map((row) => row.label);
  const facts: [Icon, string, number][] = [
    [IconUserCircle, identity.name?.trim() || "Your name", 1],
    ...(identity.organization
      ? [[IconBuilding, identity.organization, 2] as [Icon, string, number]]
      : []),
    [IconBrain, named("ai:") || "Your AI", 3],
    [IconPlug, named("app:") || "Connected apps", 4],
    ...preferences.map(
      (label) => [IconShieldCheck, label, 5] as [Icon, string, number],
    ),
  ];
  return (
    <div className="fv-summary" data-first-visit-summary="">
      {facts
        .filter(([, , at]) => at <= reached)
        .map(([Mark, line]) => (
          <div key={line}>
            <Mark aria-hidden className="fv-icon" />
            <span>{line}</span>
          </div>
        ))}
    </div>
  );
}

/**
 * A GATE, IN THE FIRST VISIT'S CARD: sign-in, an invitation's link, the pages a sign-in or a
 * connection comes back to, and the pages that say the person can't go on here (another
 * organization's link, no organization). The same card as onboarding's, over the tinted page and
 * never over the signed-in app: the OpenBot side with its orb and name, the page's heading and words
 * where a step's are, and its buttons at the foot (`FirstVisitActions`, `FirstVisitFine`). No step
 * bars and no Back: a gate is not a step of setup, but its header keeps their height, so nothing
 * moves when a gate hands over to onboarding. `close` is drawn where the card's close is (Sign out,
 * where the page has one).
 *
 * Drawn only in the new design (`useGateRedesign`). It marks the page with the new design while it
 * is up, as `RedesignRoot` does inside the app, so the card wears the new design's tokens before
 * anybody is signed in; it takes the mark off again only if it put it there.
 */
export function GateCard({
  children,
  close,
  name,
}: {
  children: ReactNode;
  close?: ReactNode;
  /** Which gate this is, for tests and the screen guide (`data-gate`). */
  name: string;
}) {
  const [fine, setFine] = useState<HTMLElement | null>(null);
  const [actions, setActions] = useState<HTMLElement | null>(null);
  useMarkedRedesign();
  return (
    <FirstVisitSlots.Provider value={{ back: null, fine, actions }}>
      <div aria-hidden className="fv-backdrop" data-first-visit-backdrop="" />
      <section
        aria-labelledby="first-visit-heading"
        className="fv-card"
        data-first-visit=""
        data-gate={name}
      >
        <aside aria-hidden className="fv-preview" data-first-visit-preview="">
          <OpenBotOrb className="fv-logo" size={62} />
          <strong>{PRODUCT}</strong>
        </aside>
        <div className="fv-shell">
          <header className="fv-header">
            <span className="fv-steps" />
            {close ?? <span aria-hidden className="fv-close-place" />}
          </header>
          <div className="fv-body" data-first-visit-body="">
            <div className="fv-mini" aria-hidden>
              <OpenBotOrb className="fv-logo" size={62} />
            </div>
            {children}
          </div>
          <footer className="fv-footer">
            <span className="fv-fine-place" ref={setFine} />
            <span className="fv-actions" ref={setActions} />
          </footer>
        </div>
      </section>
    </FirstVisitSlots.Provider>
  );
}

/**
 * A gate's heading and the line under it, as Welcome draws its own. The line is a status, so a
 * screen reader says it when it changes (a try that failed, a sign-in that didn't finish).
 */
export function GateHeading({
  title,
  lead,
  alert = false,
}: {
  title: ReactNode;
  lead?: ReactNode;
  /** The line says something went wrong: read at once (`alert`), not politely (`status`). */
  alert?: boolean;
}) {
  return (
    <>
      <h1 id="first-visit-heading" tabIndex={-1}>
        {title}
      </h1>
      {lead ? <p role={alert ? "alert" : "status"}>{lead}</p> : null}
    </>
  );
}

/** The new design's mark on `<html>` while a gate is up, taken off only if this put it there. */
function useMarkedRedesign() {
  useLayoutEffect(() => {
    if (document.documentElement.hasAttribute("data-redesign")) return;
    markRedesign(true);
    return () => markRedesign(false);
  }, []);
}

/**
 * The step's buttons, in the frame's footer: the main one last, at the right, as the design puts its
 * one button there. Outside the frame, nothing: the step draws them as before.
 */
export function FirstVisitActions({ children }: { children: ReactNode }) {
  const slots = useContext(FirstVisitSlots);
  if (!slots?.actions) return null;
  return createPortal(children, slots.actions);
}

/** Back, at the left of the frame's header, as the design's arrow. */
export function FirstVisitBack({
  onClick,
  disabled,
}: {
  onClick: () => void;
  disabled?: boolean;
}) {
  const slots = useContext(FirstVisitSlots);
  if (!slots?.back) return null;
  return createPortal(
    <button
      aria-label="Back"
      className="fv-header-button"
      data-first-visit-back=""
      disabled={disabled}
      onClick={onClick}
      type="button"
    >
      <IconChevronLeft aria-hidden className="fv-icon" />
    </button>,
    slots.back,
  );
}

/** A line of fine print at the left of the frame's footer, beside the buttons. */
export function FirstVisitFine({ children }: { children: ReactNode }) {
  const slots = useContext(FirstVisitSlots);
  if (!slots?.fine) return null;
  return createPortal(<p className="fv-fine">{children}</p>, slots.fine);
}

/**
 * WELCOME, IN THE NEW DESIGN: OpenBot's welcome, who the person is joining, and the Bots already
 * there, drawn in their own finishes, with how many there are. Each Bot is one the server lists for
 * this person, never a sample, and a workspace with none shows no row of them. The fine print is
 * where the person's data stays; Get started goes on to the next real step.
 */
export function FirstVisitWelcome({
  dataLocation,
  children,
}: {
  dataLocation?: string;
  /** The step's own Get started, drawn in the footer. */
  children: ReactNode;
}) {
  const bots = useBots();
  const me = useQuery(currentUserQueryOptions());
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  const organization = useCurrentOrganizationInWords();
  // Joining is for somebody who came into an organization; whoever runs it is already there.
  const joining =
    capabilities.data?.edition === "team" &&
    organization !== undefined &&
    me.data?.role !== "owner";
  const shown = bots.slice(0, 3);
  return (
    <>
      <div className="fv-mini" aria-hidden>
        <OpenBotOrb className="fv-logo" size={62} />
      </div>
      <h1 id="first-visit-heading" tabIndex={-1}>
        Welcome to {PRODUCT}
      </h1>
      <p>
        {joining ? `Join ${organization} and put` : "Put"} your Bots to work.
        They can review a release, track signups or flag the next decision you
        need to make.
      </p>
      {bots.length ? (
        <div className="fv-bots" data-first-visit-bots="">
          {shown.map((bot) => (
            <BotOrb
              finish={bot.finish}
              key={bot.id}
              name={bot.name}
              seed={bot.avatarSeed}
              size={34}
            />
          ))}
          <small>
            {bots.length === 1
              ? "1 Bot in this workspace"
              : `${bots.length} Bots in this workspace`}
          </small>
        </div>
      ) : null}
      {dataLocation ? <FirstVisitFine>{dataLocation}</FirstVisitFine> : null}
      <FirstVisitActions>{children}</FirstVisitActions>
    </>
  );
}
