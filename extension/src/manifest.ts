export type BuildVariant = "release" | "e2e";
// The highest floor of the APIs the Recorder uses: debugger flattened child sessions (sessionId) need 125.
// The others sit lower: offscreen 109, externally_connectable 107, chrome.alarms (below the floor),
// service-worker keep-alive by WebSocket 116 and by debugger 118, scripting world MAIN 95 and injectImmediately 102,
// storage setAccessLevel 102, String.isWellFormed 111.
// https://developer.chrome.com/docs/extensions/reference/api/debugger
// https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle
// https://developer.chrome.com/docs/extensions/reference/api/scripting
// https://developer.chrome.com/docs/extensions/reference/api/storage
// https://developer.chrome.com/docs/extensions/reference/api/offscreen
// https://developer.chrome.com/docs/extensions/reference/manifest/externally-connectable
// https://developer.chrome.com/docs/extensions/reference/api/alarms
export const MINIMUM_CHROME_VERSION = "125";
const PERMISSIONS = [
  "storage",
  "unlimitedStorage",
  "alarms",
  "offscreen",
  "debugger",
  "scripting",
  "webNavigation",
  "nativeMessaging",
] as const; // alarms: the organization sign-in keep-alive (Decision 2); unlimitedStorage: Decision 7

/** Chrome's numeric version is separate from a custom build's full display identity.
 * This does not assign update ordering to prereleases that share a numeric base.
 * https://developer.chrome.com/docs/extensions/reference/manifest/version
 */
export function toChromeManifestVersion(
  releaseVersion: string,
): Pick<chrome.runtime.ManifestV3, "version" | "version_name"> {
  const match =
    /^(\d+(?:\.\d+){0,3})(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/.exec(
      releaseVersion,
    );
  const version = match?.[1];
  const components = version?.split(".") ?? [];
  const prerelease = match?.[2];
  const hasIdentity = prerelease !== undefined || match?.[3] !== undefined;
  if (
    !match ||
    match[0] !== releaseVersion ||
    components.some(
      (component) =>
        !/^(0|[1-9]\d*)$/.test(component) || Number(component) > 65535,
    ) ||
    components.every((component) => Number(component) === 0) ||
    (hasIdentity && components.length !== 3) ||
    prerelease?.split(".").some((identifier) => /^0\d+$/.test(identifier))
  ) {
    throw new Error(
      `Invalid Recorder release version ${JSON.stringify(releaseVersion)}: expected a nonzero Chrome numeric version (1–4 components, each 0..65535) or a SemVer identity with a valid Chrome base`,
    );
  }
  return hasIdentity
    ? { version: match[1], version_name: releaseVersion }
    : { version: match[1] };
}

/** The same for every build variant: the e2e build differs only in the test hooks its code keeps (see verify-dist). */
export function buildManifest(input: {
  version: string;
  publicKey: string;
}): chrome.runtime.ManifestV3 {
  const icons = {
    "16": "icons/16.png",
    "32": "icons/32.png",
    "48": "icons/48.png",
    "128": "icons/128.png",
  };
  return {
    manifest_version: 3,
    name: "OpenBot Recorder",
    ...toChromeManifestVersion(input.version),
    description:
      "Record a task in your browser so an OpenBot Bot can learn to do it.",
    minimum_chrome_version: MINIMUM_CHROME_VERSION,
    incognito: "not_allowed",
    icons,
    action: {
      default_title: "OpenBot Recorder",
      default_popup: "popup.html",
      default_icon: icons,
    },
    background: { service_worker: "service-worker.js", type: "module" },
    options_page: "options.html",
    permissions: [...PERMISSIONS],
    // Granted at install, so neither Connect nor the first Record has to ask. The debugger permission already implies
    // access to every site, so Chrome and Edge show the same install warnings with or without it ("Read and change all
    // your data on all websites", "Access the page debugger backend", "Communicate with cooperating native
    // applications"), and an update that adds it is no privilege increase that disables the extension.
    // https://developer.chrome.com/docs/extensions/reference/permissions-list
    host_permissions: ["<all_urls>"],
    // Naming and colouring the tab group of a Bot that uses this browser. Optional, asked for on the person's Allow on
    // the Recorder's own consent page: it carries its own warning ("View and manage your tab groups"), and a required
    // permission with a new warning would disable the extension for everyone at the update. Grouping the tabs needs none.
    // https://developer.chrome.com/docs/extensions/reference/api/tabGroups
    optional_permissions: ["tabGroups"],
    externally_connectable: { matches: ["<all_urls>"] },
    storage: { managed_schema: "managed_schema.json" },
    content_security_policy: {
      extension_pages:
        "script-src 'self'; object-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    },
    // One fixed id in Chrome and Edge, unpacked or policy-installed (Decision 9). A packed CRX gets its id
    // from its signing key, so a company CRX is signed with the matching private key (Task 22).
    key: input.publicKey,
  };
}
