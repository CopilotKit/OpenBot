import { lazyRouteComponent } from "@tanstack/react-router";

/*
 * A SIDE PANEL'S VIEW LOADS WHEN IT MAY BE OPENED, NOT WITH WHATEVER CAN OPEN IT.
 *
 * Anything in a conversation can open a panel (a card's button, the heading's sliders, a link in an
 * answer), so an opener that imported its view statically brought that view into every page that draws
 * the opener: Bot settings and its charts, the computer's screen, Routines, Proactivity and the
 * artifact viewer all loaded with the main chat, though none is drawn until the person opens it (found
 * in 1.5, where the main chat loaded 16.4 MB of script against main's 13.2 MB).
 *
 * So an opener draws its view through `lazyPanelView`: TanStack Router's `lazyRouteComponent`, which
 * draws at once when its module is in, and otherwise suspends to the panel's own boundary
 * (side-panel.tsx). And the new design's frame warms every such view once it has drawn
 * (`preloadPanelViews`), as TanStack Router preloads a route's chunk before its link is pressed, so a
 * panel opened later never shows an empty body while its script arrives.
 * (tanstack.com/router/latest/docs/api/router/lazyRouteComponentFunction,
 * web.dev/articles/code-splitting-suspense)
 */

type Preloadable = { preload?: () => Promise<void> | undefined };

const views: Preloadable[] = [];

/** `exportName` of the module `importer` loads, drawn as a panel's view and loaded only when needed. */
export function lazyPanelView<
  T extends Record<string, unknown>,
  TKey extends keyof T & string,
>(importer: () => Promise<T>, exportName: TKey) {
  const view = lazyRouteComponent(importer, exportName);
  views.push(view);
  return view;
}

/** Load every panel view's script, once the page the person is on has drawn. */
export function preloadPanelViews(): Promise<void> {
  return Promise.all(views.map((view) => view.preload?.())).then(
    () => undefined,
  );
}
