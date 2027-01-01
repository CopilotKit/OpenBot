# Design queue: connector actions explained, one look for providers with no logo, Skills says how to pick Bots

Spec for the web app and OpenBot Desktop · 2026-12-29 · branch `guido/design-queue-explanations`
Baseline: `origin/main` at `b794d8fde`.

Three items from the [design queue](https://app.notion.com/p/43a3aa38185281b7850cf61525cde6bf),
all reported while dogfooding:

| ID | Item | Level | Reported by |
| --- | --- | --- | --- |
| OB-DESIGN-8 | A connector's actions need a clearer explanation: what each does, what "destructive" means for me | P2 | Travis |
| OB-DESIGN-11 | Google Gemini and Grok show an empty logo space in Desktop setup, and a plain "G" in Settings | P3 | 1.3.4 Windows release check |
| OB-DESIGN-6 | Skills doesn't say how to choose which Bots have a skill | P3 | Mark |

The three are independent. Each can be one commit, and the pull request names all three.

## Why

All three are the same kind of problem: the product already does the right thing, but the screen
doesn't say so, so a person guesses or asks in Slack.

- Travis was looking at 250-300 actions on a connector. Each one says only "reads" or "changes
  things" and one sentence, so he couldn't tell what he was turning on or how it would affect him.
- The two apps draw a provider with no logo two different ways, and neither looks intentional. In
  Desktop it looks like a picture failed to load.
- Mark wanted one skill on one Bot. OpenBot already does that, but nothing on the Skills screen
  said where.

## Goals

- From any connector's list of actions, a person can open a fuller explanation of one action
  without leaving the list.
- An action that the connector says can delete things is labelled as such, not as "changes things".
- A provider with no logo looks the same in the web app and in Desktop, and looks deliberate.
- The Skills screen says, in one line, how to choose which Bots use a skill.

## Non-goals

- Turning many actions on or off at once, groups of actions, or a Bot that picks the smallest set
  of actions for a goal. Travis asked for these too; they are a feature in David's backlog.
- Any change to the server or the API. Everything below uses data the app already receives (see
  "What exists today").
- The per-Bot "Instructions & skills" folders in Bot admin, where Mark ended up. That is a second
  place skills live and is out of scope here.
- Getting permission to use Google's Gemini mark or a Grok mark.

## Anti-goals (a failure even if it works)

- A letter, monogram or any mark we drew standing in for a vendor's logo. `shared/marks/README.md`
  forbids it: it reads as the vendor's own mark.
- An explanation that only appears on hover, so it can't be reached on a phone or by keyboard.
- Presenting the connector's own description of an action as OpenBot's promise. The read, write and
  delete classifications come from the connector, and the screen says so.
- Making the list of actions longer or jumpier: each row stays one row.

## What exists today

### A connector's actions (OB-DESIGN-8)

- Every list of a connector's actions is `AppToolRows`
  (`app/src/components/manage/app-tool-rows.tsx`). It is used on the connector's page under
  Connectors (`app/src/routes/_authed/_app/connections.$key.tsx`, the person's own settings: the
  screen in Travis's screenshot) and on the admin's and the personal edition's connector page
  (`app/src/components/manage/plugin-page.tsx`).
- Each row shows the action's name in words and a summary (`toolInWords` in
  `app/src/lib/plugins/tool-words.ts`: the first sentence of the connector's description), the
  label from `Effect` ("reads" or "changes things"), and the setting (`ToolLevelSelect`).
- In the team edition's admin list each row also links to the action's own page
  (`app/src/components/manage/plugin-tool-page.tsx`), which shows the full description, the effect
  with a sentence explaining it, the action's stored name and its Bots. The person's own list and
  the personal edition's list have no action page, so the full description can't be reached there.
- Every action the app receives is an `AppTool` (`api/openapi.yaml`), which already carries
  `description` (the connector's whole text), `effect` (`read` | `write`; anything unknown counts
  as a write) and **`destructive`** (the connector warns that the action deletes or destroys
  something). No screen shows `destructive` today. Both lists get `AppTool`s: the paged list from
  `listAppTools`, the personal list from the app's `tools`.
- Prior art: Claude's connector settings split actions into read-only and write/delete groups, each
  set to Always allow, Always ask or Blocked
  ([Claude help center](https://support.claude.com/en/articles/11176164)). OpenAI's Apps SDK treats
  `readOnlyHint` and `destructiveHint` as what the app declares, which shapes how the call is
  presented but is not access control
  ([Apps SDK reference](https://developers.openai.com/apps-sdk/reference)). We follow both: show
  the three kinds, and say they are the connector's own description.

### Providers with no logo (OB-DESIGN-11)

- `shared/ai-provider-brands.ts` records three providers with `mark: null`: Google Gemini, Grok and
  Amazon Bedrock, each with the reason. "Any OpenAI-compatible endpoint" also has no mark and is
  already drawn with a cloud icon in both apps.
- Web: `ProviderTile` in `app/src/components/settings/ai-connection-chooser.tsx` draws the
  provider's first letter in the tile (`data-provider-letter`). It is used in Settings → AI
  providers, the compact picker, the connection summary, onboarding's Your AI step and the
  workspace preview.
- Desktop: `providerTile` in `desktop/src/ProviderPicker.tsx` leaves the logo column empty
  (`null`), so the name sits where every other row has a logo.
- `shared/marks/README.md` says a provider with no mark "shows its name alone" and that "a monogram
  we drew would read as the vendor's own". The web app's letter contradicts that rule.

### Skills (OB-DESIGN-6)

- Plugins → Skills (`app/src/components/skills/skills-settings-page.tsx` inside
  `app/src/components/plugins/plugins-page.tsx`) has a heading, the Skills/Connectors tabs, a
  search box and Add skill. It has no description. The "Learn more" Mark clicked was removed with
  the page's move to Plugins (#4417).
- Each of the person's skills already says how many Bots use it ("All Bots", "2 of 5 Bots", "No
  Bots": `grantSummary`). Opening a skill (`app/src/components/manage/skill-page.tsx`) shows a Bots
  section with one switch per Bot. A Bot's own Skills page (`bots.$agentId.skills`) has a switch per
  skill too. Organization skills are the admin's: the person can read them but not choose their
  Bots.

## Approaches considered (OB-DESIGN-8)

| | What Travis gets | Trade-off |
| --- | --- | --- |
| **A. Info button with a popover (picked)** | A small button on each row opens a popover with the full explanation | What he asked for. The list stays one line per action. Works by click, tap and keyboard |
| B. Row expands in place | The same text, under the row | Simpler, but a list of 300 jumps as rows open and close |
| C. Every action gets its own page | The admin's action page, for everyone | The most room, but it takes a page visit per action, and people without admin rights would need a new page |

Guido picked A, as a popover (2026-12-29). After seeing it built he found the popover too big and
asked for a dialog instead (same day): the button opens a dialog with the same contents. Read
"popover" below as that dialog.

For OB-DESIGN-11 the options were: keep the letter (it breaks our own logo rule), leave the space
empty (it looks broken), or a neutral icon in both apps. Picked: **a neutral icon**, the way the
OpenAI-compatible row already has a cloud. For OB-DESIGN-6 there was one sensible way: one line of
description, because the feature already exists.

## The design

### 1. Connector actions: an info popover and a third label (OB-DESIGN-8)

**The label.** `Effect` takes the action's `destructive` flag and shows one of three:

| Action | Label | Ink |
| --- | --- | --- |
| `effect: read` | reads | muted, as today |
| `effect: write`, not destructive | changes things | warning, as today |
| `destructive: true` | deletes things | destructive |

A destructive action is always also a write. The admin's action page
(`plugin-tool-page.tsx`, "What it does") shows the same three and words its sentence to match.

**The info button.** An icon button (`IconInfoCircle`, ghost, the smallest icon size) on every row
of `AppToolRows`, in all three places it is used. Its accessible name is "About <action name>".
It sits immediately after the action's name, in the title line, so it belongs to that action. On the
admin rows, where the title is a link stretched over the row, the button sits above the link the
same way the select already does, so clicking it opens the popover and doesn't open the action's
page.

**The popover** (`app/src/components/ui/popover.tsx`, Base UI). It opens on click, tap, Enter or
Space, and closes on Escape, clicking outside, or the button again. Focus moves into it and back to
the button when it closes. It is about 20rem wide on desktop and fits the screen on a phone. It
holds, in order:

1. **The action's name**, as the row shows it.
2. **What the connector says it does**: the connector's whole description, not only the first
   sentence. Long text scrolls inside the popover. If the connector gives none: "<Connector> gives
   no description for this action."
3. **What kind of action it is**, the same word as the label, with one sentence. Draft wording, to
   be settled with the `openbot-copy` skill:
   - reads: "Looks things up in <Connector>. It doesn't change anything there."
   - changes things: "Can create or change things in <Connector>."
   - deletes things: "<Connector> says this can delete or destroy things. Deleted things may not
     come back."
   Under it, small and muted: "As <Connector> describes it. OpenBot counts anything it can't tell
   as a change."
4. **What the current setting means**, one line for the level the select shows now (for example
   "Needs approval: follows your approval mode." or, on the admin's list, "Members choose: each
   person sets their own."). Reuse the meanings `ToolLevelsNotice` already states, so the two never
   disagree. When an admin holds the setting, say so ("Set by your admin").

The popover only explains. It changes nothing: the setting stays the select on the row.

### 2. One look for a provider with no logo (OB-DESIGN-11)

- A provider with `mark: null`, other than the OpenAI-compatible row, gets a **neutral icon in the
  same tile every other provider gets**, in muted ink. Builder's call: `IconSparkles`, which both
  apps already have (web `app/src/components/icons`, Desktop `desktop/src/icons.tsx`). The name
  always sits beside it, as it does today.
- Web: `ProviderTile` draws the icon instead of the first letter, everywhere it is used. Rename
  `data-provider-letter` to something that says what it marks now (for example
  `data-provider-no-mark`), and update the tests that read it.
- Desktop: `providerTile` draws the same tile in the logo column instead of leaving it empty, at the
  size of the other logos, in light and dark.
- `shared/marks/README.md` and the comment on `PROVIDER_BRANDS`: a provider with no mark we may use
  shows its name with OpenBot's neutral icon, never a letter or any mark we drew.
- Check every other place a provider row is drawn (for example Import's Grok rows, the README
  mentions them) and give them the same treatment.

### 3. Skills says how to choose its Bots (OB-DESIGN-6)

- `PluginsPage` takes an optional description. The Skills tab passes one line. Draft wording, to be
  settled with `openbot-copy`: "Skills are instructions a Bot follows for one kind of task. Open one
  of yours to choose which Bots use it." The Connectors tab shows no description, as today.
- **Changed after CI (2026-12-29):** a line under the heading only on Skills put Plugins' toolbar
  lower there than on Connectors, and `new-conversation-from-anywhere.test.tsx` holds it at one
  height on both tabs. So the sentence moved into Your skills' own description, said only over
  skills the person wrote (a learned skill opens its dialog, with no Bot switches): "Open one to
  choose which Bots use it.", or, over a list that also holds learned skills, "Open one you
  wrote to choose which Bots use it." (in the personal edition, joined to "Open one to read or
  change it"). That also ends the second "Open one…" sentence the heading line
  repeated. `PluginsPage` takes no description.
- If the wording differs by edition (organization skills are the admin's to assign in the team
  edition), keep one line in each edition, not a paragraph.
- No "Learn more". The rows' Bot counts ("All Bots", "2 of 5 Bots") stay as they are.

### What a Bot can explain

AGENTS.md asks that every change a person can see is in `docs/` and in the screen guide served by
the server.

- `docs/`: add or update the passage on a connector's actions (the three labels and the info button)
  and on choosing which Bots use a skill. The builder finds the right files (candidates:
  `docs/approvals.md` for actions, `docs/how-openbot-works.md` for skills) and names them in the
  pull request.
- Screen guide: the connector page's and the Skills screen's entries in the server's screen guide say the
  same. That is a separate small backend pull request. It changes no API, so the "server first"
  order doesn't apply.
- No new job: choosing which Bots use a skill already exists. The builder confirms it already has
  its OpenBot tool or its fixed reason in the guide.

## Tests

Functional tests through the real screen, as AGENTS.md asks:

- **OB-DESIGN-8:** a browser test on a connector's page with one action of each kind (read, write,
  destructive). It asserts each row's label, opens the destructive action's info button by its
  accessible name, checks the popover is open with that action's full description and the
  "deletes things" kind, closes it with Escape and checks focus is back on the button. Run it on the
  person's own list and on the admin's list (where the button must not open the action's page).
- **OB-DESIGN-11:** the web app's provider tile test (`app/tests/onboarding-ai.test.tsx` already
  covers the letter) asserts that Gemini, Grok and Amazon Bedrock show the neutral icon and no
  letter. A Desktop test asserts the same rows draw the tile.
- **OB-DESIGN-6:** the Skills page test asserts the description is there. The wording is what's
  under test, so checking it is fine.

## Looking at it

Chrome and Safari, light and dark, desktop and phone widths, with a before and after screenshot of
each:

- a connector with hundreds of actions (Figma or Vercel), popover open on each kind, and on a
  phone;
- Settings → AI providers, onboarding's Your AI step, and Desktop's Connect your AI screen;
- Plugins → Skills in the personal and the team edition.

## Left to the builder

- Exact wording, with the `openbot-copy` skill.
- The neutral icon if `IconSparkles` reads wrong next to the real logos (stay within the two apps'
  icon sets).
- The popover's exact width, padding and how long descriptions scroll, within
  `docs/design-system.md`.
- Which `docs/` files get the passages.
