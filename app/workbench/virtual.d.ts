// The virtual module of app/vite.workbench.config.ts: the Desktop page scripts, read from Rust.
declare module "virtual:workbench-desktop-pages" {
  export const DESKTOP_PAGE_SCRIPTS: readonly {
    name: string;
    os: "mac" | "windows" | "any";
    /** The script's code, compiled into the module: the page's Trusted Types refuse an eval. */
    run: () => void;
  }[];
}
