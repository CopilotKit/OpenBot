/** Three figures, so each chart draws three bars. */
export const CHART_DATA = [
  { name: "a", value: 3 },
  { name: "b", value: 5 },
  { name: "c", value: 2 },
];

export function elementFor(id: string): HTMLElement {
  const element = document.getElementById(id);
  if (!element) throw new Error(`no #${id}`);
  return element;
}
