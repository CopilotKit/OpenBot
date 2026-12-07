/**
 * The tool a Bot calls to read an attached file of its conversation page by page, past the part it
 * was first shown. The server answers it in the run for every Bot, built-in and connected alike,
 * whenever the conversation carries an attachment; the page draws its steps.
 */
export const READ_ATTACHMENT_TOOL = "read_attachment";
