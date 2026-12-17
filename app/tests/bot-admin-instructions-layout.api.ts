import type { AgentProfile } from "@/lib/agents/queries";
import type { BotDetermined, BotModels } from "@/lib/api/generated/model";
import { SKILL_BEFORE } from "./bot-admin-instructions-cards.calls";

/**
 * What the API answers for Bot Admin's Instructions & skills tab and its Allowed models, in the
 * browser test (bot-admin-instructions-layout.test.tsx): Deal Desk, with INSTRUCTIONS.md, a skill
 * two other Bots share with a SKILL.md, a two-page PDF and a script, and a skill of its own.
 */

export const DEAL_DESK: AgentProfile = {
  assignedToMe: false,
  runsOnOpenBotModel: true,
  keyFromOpenBot: false,
  id: "deal-desk",
  name: "Deal Desk",
  title: "Sales",
  roleDescription: "Reviews deals and contracts for the Sales team.",
  avatarSeed: "deal-desk",
  visibility: "private",
  endpoint: null,
  builtIn: false,
  hasAuth: false,
  hasCallbackToken: false,
  isolated: false,
  isolationActive: false,
  isolationOffReason: null,
  hidden: false,
  pinned: false,
  systemOwned: false,
  canManage: true,
  mine: true,
  viewerAccess: {
    role: "owner",
    canEdit: true,
    canDelete: true,
    canShare: true,
    canManageAccess: true,
    canTransferOwnership: true,
    canSeeAudit: true,
  },
};

const MAYA = { id: "maya", name: "Maya Chen" };

export const INSTRUCTIONS_TEXT =
  "# Deal Desk\n\nYou are Deal Desk, the Sales team's deal assistant.\n\n- Lead with the answer, then the evidence.\n- Keep it short: five lines at most, with a table for any comparison.\n- Never quote a discount above 20% without approval.\n- Name the deal owner in every answer.\n";

const SCRIPT = `export function cappedIndemnity(clause: string): boolean {\n  return /capped at|limited to/i.test(clause);\n}\n`;

const PIPELINE =
  "---\nname: Weekly pipeline review\ndescription: When someone asks for the Monday pipeline review\n---\n\n# Weekly pipeline review\n\nPull every open deal over $50k, riskiest first, with the next step and its owner.\n";

export const FOLDER: BotDetermined = {
  botId: DEAL_DESK.id,
  instructions: {
    path: "INSTRUCTIONS.md",
    supported: true,
    text: INSTRUCTIONS_TEXT,
    edited: true,
    editedBy: MAYA,
    editedAt: "2026-12-07T15:30:00Z",
    maxLength: 32000,
  },
  skills: [
    {
      slug: "contracts-redline-review",
      title: "Review a redline against our MSA",
      summary: "Use when a .docx redline arrives.",
      ownBot: true,
      otherBots: 2,
      files: [
        {
          path: "SKILL.md",
          bytes: 412,
          mediaType: "text/markdown",
          text: true,
        },
        {
          path: "msa-2026.pdf",
          bytes: 482113,
          mediaType: "application/pdf",
          text: false,
        },
        {
          path: "scripts/indemnity.ts",
          bytes: 96,
          mediaType: "text/x-typescript",
          text: true,
        },
      ],
      editedBy: { id: "dev", name: "Dev Patel" },
      editedAt: "2026-11-03T09:12:00Z",
    },
    {
      slug: "weekly-pipeline-review",
      title: "Weekly pipeline review",
      summary: "When someone asks for the Monday pipeline review",
      ownBot: true,
      otherBots: 0,
      files: [
        {
          path: "SKILL.md",
          bytes: 180,
          mediaType: "text/markdown",
          text: true,
        },
      ],
      editedBy: MAYA,
      editedAt: "2026-12-12T10:00:00Z",
    },
  ],
};

export const MODELS: BotModels = {
  botId: DEAL_DESK.id,
  defaultModel: "openai/gpt-6.1-terra",
  allowed: "some",
  models: ["openai/gpt-6.1-terra", "openai/gpt-6.2-sol"],
  chosenHere: true,
};

/** A small PDF of `pages` pages, each with a heading and a line, laid out as a PDF reader expects. */
export function pdf(pages: string[][]): Uint8Array {
  const objects: string[] = [];
  const add = (body: string) => {
    objects.push(body);
    return objects.length;
  };
  const font = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const pagesId = objects.length + 1 + pages.length * 2;
  const kids: number[] = [];
  for (const lines of pages) {
    const text = lines
      .map(
        (line, index) =>
          `BT /F1 ${index === 0 ? 20 : 12} Tf 72 ${720 - index * 28} Td (${line.replace(/[()\\]/g, "\\$&")}) Tj ET`,
      )
      .join("\n");
    const content = add(
      `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
    );
    kids.push(
      add(
        `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Contents ${content} 0 R /Resources << /Font << /F1 ${font} 0 R >> >> >>`,
      ),
    );
  }
  add(
    `<< /Type /Pages /Kids [${kids.map((id) => `${id} 0 R`).join(" ")}] /Count ${kids.length} >>`,
  );
  const catalog = add(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, index) => {
    offsets.push(out.length);
    out += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets)
    out += `${String(offset).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

export const MSA_PDF = pdf([
  [
    "Master Services Agreement",
    "Between Northwind Freight and the Customer.",
    "Effective 1 January 2026.",
  ],
  [
    "12. Limitation of liability",
    "Each party's liability is capped at the fees paid",
    "in the twelve months before the claim.",
  ],
]);

/** A skill file's bytes, by skill and path. */
export function skillFile(
  slug: string,
  path: string,
): Uint8Array | string | undefined {
  if (slug === "contracts-redline-review") {
    if (path === "SKILL.md") return SKILL_BEFORE;
    if (path === "msa-2026.pdf") return MSA_PDF;
    if (path === "scripts/indemnity.ts") return SCRIPT;
  }
  if (slug === "weekly-pipeline-review" && path === "SKILL.md") return PIPELINE;
  return undefined;
}
