/**
 * THE PROJECT PROMPT: how a project's name and instructions come over when its export lacks them.
 *
 * ChatGPT's export holds a project's conversations but not its name or its instructions, so the
 * project comes over as a Bot without them. The person opens a chat in the project there, pastes
 * this, and pastes the answer back (addImportedProjectInstructions); the Bot takes its name and
 * instructions from it. The same move Claude's and Gemini's memory imports make for what an export
 * lacks (claude.com/import-memory, support.google.com/gemini/answer/16868299): a prompt to copy, the
 * answer pasted back.
 *
 * The server reads the answer in exactly this shape (imports/project-answer.ts in the backend, whose
 * PROJECT_PROMPT is these same words and whose test checks they stay the same). No imports: the
 * server's test reads this file.
 */
export const PROJECT_PROMPT = `I'm moving this project to another assistant. Tell me this project's name and its instructions exactly as they are set in the project, word for word. Don't summarize, shorten, translate or rewrite anything, and don't add anything of your own.

Reply with one code block in exactly this shape:

PROJECT NAME: the project's name
INSTRUCTIONS:
the project's instructions, word for word, every line
END OF INSTRUCTIONS

If the project has no instructions, write NONE on the line after INSTRUCTIONS:. If you don't know the project's name, write UNKNOWN after PROJECT NAME:.`;
