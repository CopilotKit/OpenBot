import { CopyButton } from "@/components/copy-button";
import { SourceStep } from "./grok";

/**
 * How to bring Grok Bot's Bots over, for the import screen to show above its upload.
 *
 * Grok Bot has no export button. Hermes Agent, MausBot and Rakazo each give the person a prompt that
 * makes a Bot write its own setup as one `grok-bot-export` JSON document, and all three read the same
 * shape. This is OpenBot's prompt for it: the same shape, word for word where theirs agree (with
 * Rakazo's `description` and MausBot's `handover`), so a file written for any of them uploads here
 * too. The server reads it in openbot-backend `server/src/imports/importers/grok-bot.ts`, which
 * keeps the same text as `GROK_BOT_EXPORT_PROMPT`: change both together.
 */
export const GROK_BOT_EXPORT_PROMPT = `I'm moving to OpenBot and need a complete, machine-readable copy of your setup. Do not change, pause or delete anything.

Write one JSON document with exactly this shape, then save it as grok-bot-export-<your name>.json (your name in lowercase, spaces as hyphens): in my Downloads folder if you can write to my computer, otherwise in your workspace, and attach it to your reply. If you cannot attach files, put the whole document in a single \`\`\`json code block instead.

{
  "format": "grok-bot-export",
  "version": 1,
  "bots": [
    {
      "name": "your name",
      "title": "your label/job title, or empty",
      "description": "one or two sentences on what you are for",
      "instructions": "your full role, job description and lasting rules, verbatim where you can",
      "memories": ["each thing you remember about the work, one string per fact"],
      "user_facts": ["each fact you know about me (name, time zone, preferences), one per string"],
      "handover": "your handover note, so your next home knows where things stand: for each project or ongoing piece of work, what it is, where it stands, the next steps, open questions, decisions made, and the files it uses (each file's name and what it holds). Plain text, under 100 lines",
      "skills": [
        {"name": "skill name", "description": "when to use it",
         "instructions": "the COMPLETE skill text, every step, rule and output format, verbatim"}
      ],
      "routines": [
        {"name": "routine name",
         "instruction": "the COMPLETE instruction the routine runs, verbatim",
         "trigger": "schedule | slack | github | linear | sentry | pagerduty | email | webhook | other",
         "schedule_cron": "5-field cron expression in the routine's time zone, e.g. 0 8 * * 1-5 (empty when not on a schedule)",
         "schedule_text": "When to run, in words, as the app shows it",
         "timezone": "IANA time zone, e.g. America/New_York",
         "paused": false,
         "skills": ["names of skills this routine uses"],
         "trigger_details": "for event triggers: channel, repository, phrase, senders, etc."}
      ],
      "apps": [{"name": "connected app or MCP server name", "mcp_url": "remote MCP URL if any, else empty"}]
    }
  ]
}

Rules: include EVERY routine you own (paused ones too) and EVERY skill enabled for you, with full text, not summaries. Write the handover note yourself, from what you know of your work. If you cannot read something (a routine's schedule, a skill's text), leave it out and tell me in your reply what you left out; never guess or fill it in from memory. Never include passwords, API keys, tokens, webhook keys, cookies or card numbers: leave those out entirely. Output valid JSON only (no comments).
Never write a file larger than 3.5 MB. If one document would pass that, split it first: send several documents, each complete and valid in this same shape with the same bot name, each holding the part the others do not, and each under 3.5 MB. They are imported together.
Put title, description and instructions in the first document only: the later documents carry the same bot name with those three fields empty, so no text is repeated or lost.
`;

export function GrokBotSourceSteps() {
  return (
    <div className="flex flex-col gap-4" data-source-steps="grok-bot">
      <ol className="flex flex-col gap-2.5 text-sm">
        <SourceStep number={1}>Copy the prompt below.</SourceStep>
        <SourceStep number={2}>
          In Grok Bot, open a conversation with each Bot you want to bring over
          and paste the prompt.
        </SourceStep>
        <SourceStep number={3}>
          Each Bot writes a file named grok-bot-export and its name. Upload them
          all here together, or in one zip.
        </SourceStep>
      </ol>

      <figure className="flex flex-col gap-2" data-grok-bot-prompt>
        <figcaption className="flex items-center justify-between gap-3">
          <span className="font-medium text-sm">Prompt for each Bot</span>
          <CopyButton label="Copy the prompt" text={GROK_BOT_EXPORT_PROMPT} />
        </figcaption>
        <pre
          className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-muted/50 p-3 font-mono text-muted-foreground text-xs leading-relaxed"
          data-prompt-text
          // biome-ignore lint/a11y/noNoninteractiveTabindex: the prompt scrolls, so a keyboard has to reach it too.
          tabIndex={0}
        >
          {GROK_BOT_EXPORT_PROMPT}
        </pre>
      </figure>

      <div className="flex max-w-prose flex-col gap-1.5 text-muted-foreground text-sm">
        <p>
          If a Bot answers with the text instead of a file, save its answer as a
          .txt file and upload that.
        </p>
        <p>Files you made for Hermes, MausBot or Rakazo upload here too.</p>
        <p>
          Routines arrive turned off. Keys and passwords never come over, so you
          connect each app again here.
        </p>
      </div>
    </div>
  );
}
