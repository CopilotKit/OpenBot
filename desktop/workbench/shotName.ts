/** A file name for one capture: its view, then its fake state when the link gives one. */
export function shotName(state: { scene: string; fake?: string }): string {
  const fake = state.fake
    ?.replace(/[^A-Za-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return fake ? `${state.scene}.${fake}` : state.scene;
}
