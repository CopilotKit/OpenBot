import { invoke } from "@tauri-apps/api/core";
import { type MouseEvent, type ReactNode, useState } from "react";

/**
 * Open `url` in the person's browser: the opener plugin's `open_url`, which the setup window is
 * granted for `http:` and `https:` (capabilities/default.json). The one way the setup screens open
 * anything outside the window, so every caller waits for the answer and says a refusal; a test holds
 * every other file to it (setupLinks.test.ts).
 */
export function openInBrowser(url: string): Promise<void> {
  // Keep the URL separate from any form data.
  return invoke<void>("plugin:opener|open_url", { url });
}

/** Open setup links explicitly so a refused browser launch is visible and retryable. */
export function ExternalLink({
  href,
  className,
  children,
}: {
  href: string;
  className?: string;
  children: ReactNode;
}) {
  const [failure, setFailure] = useState<string | null>(null);

  async function open(event: MouseEvent<HTMLAnchorElement>) {
    event.preventDefault();
    setFailure(null);
    try {
      await openInBrowser(href);
    } catch (error) {
      setFailure(String(error));
    }
  }

  return (
    <>
      <a
        className={className}
        href={href}
        target="_blank"
        rel="noreferrer"
        onClick={open}
      >
        {children}
      </a>
      {failure && (
        <span className="external-link-error" role="alert">
          Could not open your browser. Try the link again or open {href}{" "}
          manually. ({failure})
        </span>
      )}
    </>
  );
}
