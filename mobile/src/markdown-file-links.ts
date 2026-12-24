/** Match only known HTTPS document hosts and GitHub file pages, never ordinary links. */
export const FILE_REFERENCE_LINK = String.raw`^https://(?:(?:docs\.google\.com|drive\.google\.com|(?:www\.)?notion\.so)(?:[/?#]|$)|github\.com/[^/?#]+/[^/?#]+/blob/[^/?#]+/[^/?#][^?#]*)`;
