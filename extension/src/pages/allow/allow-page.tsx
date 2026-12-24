import {
  IconBrowser,
  IconHandStop,
  IconLock,
  IconServer,
} from "@/components/icons";
import { useEffect, useState } from "react";
import { PageRows, PageSection } from "@/components/layout/page-parts";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import type { BotConsentState } from "../../protocol/messages";
import { Page } from "../ui/page";
import { ask as askBackground } from "../ui/runtime";

type Question = NonNullable<BotConsentState["consent"]>;
type Phase =
  | { kind: "loading" }
  | { kind: "none" }
  | { kind: "asking"; question: Question }
  | { kind: "allowed"; botName: string }
  | { kind: "declined"; botName: string }
  | { kind: "error"; message: string };

/** Asks Chrome for naming the Bot's tab group, on the person's click (it has to be one). Not waited for: Allow counts
 * whatever the person answers Chrome, and the tabs are grouped either way. */
function askForTabGroups(): void {
  try {
    void chrome.permissions
      .request({ permissions: ["tabGroups"] })
      .catch(() => undefined);
  } catch {
    // Not offered in this browser: the group goes unnamed.
  }
}

/**
 * The Recorder's own page that asks the person, once for each OpenBot, whether their Bots may use it. Opened by the service
 * worker when a Bot's first task arrives with "Let your Bots use this browser" off. Only the person's click on this page
 * answers it: it is the Recorder's own page, which no website and no server can script.
 */
export function AllowPage({
  deps,
}: {
  deps?: { ask?: typeof askBackground; askForTabGroups?: () => void };
}) {
  const ask = deps?.ask ?? askBackground;
  const requestTabGroups = deps?.askForTabGroups ?? askForTabGroups;
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    ask<BotConsentState | { ok: false; error: string }>({
      type: "page.browser.consent.pending",
    }).then((answer) => {
      if (!live) return;
      if (!answer.ok) setPhase({ kind: "error", message: answer.error });
      else if (answer.consent)
        setPhase({ kind: "asking", question: answer.consent });
      else setPhase({ kind: "none" });
    });
    return () => {
      live = false;
    };
  }, [ask]);

  const answer = async (question: Question, allow: boolean) => {
    if (allow) requestTabGroups();
    setBusy(true);
    const reply = await ask({
      type: "page.browser.consent",
      taskId: question.taskId,
      connection: question.connection,
      allow,
    });
    setBusy(false);
    if (!reply.ok) setPhase({ kind: "error", message: reply.error });
    else
      setPhase({
        kind: allow ? "allowed" : "declined",
        botName: question.botName,
      });
  };

  if (phase.kind === "asking") {
    const { question } = phase;
    return (
      <Page
        title={`Let ${question.botName} use this browser?`}
        description="Your Bot asked to work in this browser, where you're signed in to your sites. You choose this once for this OpenBot."
        width="prose"
      >
        <PageSection>
          <PageRows>
            <Item size="sm">
              <ItemMedia variant="icon">
                <IconServer />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>{question.botName}</ItemTitle>
                <ItemDescription className="line-clamp-none">
                  A Bot in your OpenBot at{" "}
                  <span className="font-mono">{question.openbot}</span>. It
                  wants to start on {question.site}.
                </ItemDescription>
              </ItemContent>
            </Item>
            <Separator />
            <Item size="sm">
              <ItemMedia variant="icon">
                <IconBrowser />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>Works in its own tabs</ItemTitle>
                <ItemDescription className="line-clamp-none">
                  Its tabs are grouped together, and each one shows which Bot is
                  using it. OpenBot asks you before the Bot uses each site.
                </ItemDescription>
              </ItemContent>
            </Item>
            <Separator />
            <Item size="sm">
              <ItemMedia variant="icon">
                <IconHandStop />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>Stop it any time</ItemTitle>
                <ItemDescription className="line-clamp-none">
                  Press Stop on its tab or in the Recorder, or close its tabs.
                  You can turn this off in the Recorder's settings.
                </ItemDescription>
              </ItemContent>
            </Item>
            <Separator />
            <Item size="sm">
              <ItemMedia variant="icon">
                <IconLock />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>Never types your passwords</ItemTitle>
                <ItemDescription className="line-clamp-none">
                  When a site asks for a password, you type it yourself.
                </ItemDescription>
              </ItemContent>
            </Item>
          </PageRows>
        </PageSection>
        <div className="mt-8 flex flex-row gap-2">
          <Button
            size="lg"
            disabled={busy}
            onClick={() => void answer(question, true)}
          >
            Allow
          </Button>
          <Button
            size="lg"
            variant="ghost"
            disabled={busy}
            onClick={() => void answer(question, false)}
          >
            Don't allow
          </Button>
        </div>
      </Page>
    );
  }

  return (
    <Page title="Let your Bots use this browser" width="prose">
      {phase.kind === "allowed" ? (
        <p className="mt-8 text-sm" role="status">
          Allowed. {phase.botName} can use this browser now. You can close this
          tab.
        </p>
      ) : phase.kind === "declined" ? (
        <p className="mt-8 text-muted-foreground text-sm" role="status">
          Not allowed. {phase.botName} won't use this browser. You can close
          this tab.
        </p>
      ) : phase.kind === "error" ? (
        <p className="mt-8 text-destructive text-sm" role="alert">
          {phase.message}
        </p>
      ) : phase.kind === "none" ? (
        <p className="mt-8 text-muted-foreground text-sm" role="status">
          No Bot is waiting for your answer. You can close this tab.
        </p>
      ) : null}
    </Page>
  );
}
