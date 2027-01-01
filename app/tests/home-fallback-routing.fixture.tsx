import { mockModuleForThisFile } from "./module-mock";

/**
 * Home drawn without the sidebar's toggle bar, for the file that calls it, at its top, until that
 * file ends (./module-mock.ts). The module's other exports stay as they were.
 */
export async function drawHomeWithoutSidebarToggle(): Promise<void> {
  await mockModuleForThisFile(
    "@/components/layout/sidebar-toggle",
    (before) => ({
      ...before,
      SidebarToggleBar: () => <div data-testid="sidebar-toggle-bar" />,
    }),
  );
}
