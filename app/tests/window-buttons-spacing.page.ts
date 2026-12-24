/*
 * Bundled into the page by window-buttons-spacing.ts: the desktop workbench's Spacing check
 * (desktop/workbench/spacing.ts), run on the page as drawn, against the Mac window's buttons where
 * the desktop puts them (desktop/workbench/titleBar.ts, one place for those numbers).
 */
import { spacingElements } from "../../desktop/workbench/layoutWatch";
import { spacingIssues } from "../../desktop/workbench/spacing";
import { macButtonsBox } from "../../desktop/workbench/titleBar";

declare global {
  interface Window {
    windowButtonsSpacing: () => string[];
  }
}

window.windowButtonsSpacing = () => {
  const buttons = macButtonsBox();
  return spacingIssues(buttons, spacingElements(document, buttons), {
    width: window.innerWidth,
    height: window.innerHeight,
  }).map((issue) => `${issue.rule}: ${issue.text}`);
};
