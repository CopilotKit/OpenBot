/**
 * Two parts of a page loaded later, as the app loads its routes and cards: one draws a chart from
 * Recharts imported by name, as the usage report does, and one from all of Recharts loaded with
 * `import()`, as CopilotKit's chart and the A2UI chart do.
 */
void import("./whole-load-copy.by-name").then(({ draw }) => draw());
void import("./whole-load-copy.whole").then(({ draw }) => draw());
