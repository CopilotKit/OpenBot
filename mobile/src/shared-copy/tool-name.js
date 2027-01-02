/**
 * Written by scripts/generate-mobile-shared.ts from shared/tool-name.ts, shared/app-name.ts, shared/event-name.ts, shared/research.ts, shared/connect-prompt.ts, shared/live-check-in.ts, shared/chief-of-staff-schedule.ts, shared/proactivity-look-words.ts, shared/person-time-zone.ts, shared/scheduled-time.ts, shared/openbot-notes.ts, shared/orchestration.ts, shared/time-text.ts, shared/bot-looking.ts, shared/paused-look.ts, shared/desktop-step.ts, shared/client-capabilities.ts, shared/approval-body.ts and shared/file-words.ts. Do not edit: change shared/ and run
 * `bun run mobile:shared`.
 */
var __defProp = Object.defineProperty;
var __returnValue = (v) => v;
function __exportSetter(name, newValue) {
  this[name] = __returnValue.bind(null, newValue);
}
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, {
      get: all[name],
      enumerable: true,
      configurable: true,
      set: __exportSetter.bind(all, name)
    });
};

var exports_iso = {};
__export(exports_iso, {
  ZodISODate: () => ZodISODate,
  ZodISODateTime: () => ZodISODateTime,
  ZodISODuration: () => ZodISODuration,
  ZodISOTime: () => ZodISOTime,
  date: () => date2,
  datetime: () => datetime2,
  duration: () => duration2,
  time: () => time2
});

var WEB_FETCH_TOOL = "openbot_web_fetch";
var WEB_FETCH_WINDOW = 48000;
var WEB_FETCH_NOTE_OPENING = `[${WEB_FETCH_TOOL} note:`;
var WEB_FETCH_TOOL_DESCRIPTION = [
  "Reads a web page or any address that answers with text (an API's JSON, a text, Markdown or XML file) and returns its readable text, with the page's address and title.",
  "Use it to read, look up or check something at a URL: it is fast and needs no browser. HTML comes back as Markdown.",
  `A page longer than ${WEB_FETCH_WINDOW.toLocaleString("en-US")} characters comes back in parts, and the answer says the offset to call again with for the rest.`,
  "Use your browser only to click, fill in a form or sign in, for a page this tool says needs a browser, or when the person asks to see a page in your browser.",
  "It reads public addresses only: no sign-ins, cookies or private networks. If it fails, its answer says what to try next."
].join(" ");

var PARALLEL = Object.freeze({
  search: "web_search",
  fetch: "web_fetch",
  notes: Object.freeze([
    "Generate one session_id for the conversation and reuse it on related search and fetch calls.",
    "Omit model_name unless the exact configured model identifier is known."
  ])
});
var EXA = Object.freeze({
  search: "web_search_exa",
  fetch: "web_fetch_exa"
});
var FIRECRAWL = Object.freeze({
  search: "firecrawl_search",
  fetch: "firecrawl_scrape"
});
var RESEARCH_TOOLS = Object.freeze({
  parallel: PARALLEL,
  "parallel-authenticated": PARALLEL,
  exa: EXA,
  "exa-authenticated": EXA,
  firecrawl: FIRECRAWL,
  "firecrawl-authenticated": FIRECRAWL
});
var RESEARCH_ROLE_LABELS = Object.freeze({ search: "Search the web", fetch: "Read web pages" });
function researchRoleOfTool(server, tool) {
  const research = Object.hasOwn(RESEARCH_TOOLS, server) ? RESEARCH_TOOLS[server] : undefined;
  if (research?.search === tool)
    return "search";
  if (research?.fetch === tool)
    return "fetch";
  return null;
}
var RESEARCH_ROLE_PREFIX = "@research";
var RESEARCH_ROLES = [
  { ref: `${RESEARCH_ROLE_PREFIX}/search`, label: RESEARCH_ROLE_LABELS.search },
  { ref: `${RESEARCH_ROLE_PREFIX}/fetch`, label: RESEARCH_ROLE_LABELS.fetch }
];
function researchRoleOfToolName(name) {
  if (name === WEB_FETCH_TOOL)
    return "fetch";
  if (!name.startsWith("mcp__"))
    return null;
  const rest = name.slice("mcp__".length);
  const separator = rest.indexOf("__");
  if (separator <= 0)
    return null;
  return researchRoleOfTool(rest.slice(0, separator), rest.slice(separator + 2));
}
var RESEARCH_APP_NAMES = Object.freeze([
  "Parallel Search",
  "Exa Search",
  "Firecrawl"
]);
var OWN_APPS = {
  "openbot-settings": "OpenBot settings",
  routines: "Routines",
  notion: "Notion",
  "google-drive": "Google Drive",
  parallel: "Parallel Search",
  "parallel-authenticated": "Parallel Search (API key)",
  exa: "Exa Search",
  "exa-authenticated": "Exa Search (API key)",
  firecrawl: "Firecrawl",
  "firecrawl-authenticated": "Firecrawl (API key)"
};
var BROKER_PREFIXES = ["composio-", "arcade-"];
var BROKER_IN_TITLE = /^(composio|arcade)\b[\s:_-]*/i;
var BRANDS = {
  _1password: "1Password",
  "1password": "1Password",
  agent_mail: "AgentMail",
  clickup: "ClickUp",
  docusign: "DocuSign",
  github: "GitHub",
  gitlab: "GitLab",
  gmail: "Gmail",
  googlecalendar: "Google Calendar",
  googledocs: "Google Docs",
  googledrive: "Google Drive",
  googlemeet: "Google Meet",
  googlesheets: "Google Sheets",
  googleslides: "Google Slides",
  googlesuper: "Google Workspace",
  googletasks: "Google Tasks",
  hubspot: "HubSpot",
  launch_darkly: "LaunchDarkly",
  launchdarkly: "LaunchDarkly",
  line: "LINE",
  linkedin: "LinkedIn",
  mailchimp: "Mailchimp",
  mailerlite: "MailerLite",
  monday: "monday.com",
  microsoft_teams: "Microsoft Teams",
  microsoftteams: "Microsoft Teams",
  one_drive: "OneDrive",
  onedrive: "OneDrive",
  pagerduty: "PagerDuty",
  posthog: "PostHog",
  sharepoint: "SharePoint",
  share_point: "SharePoint",
  timelinesai: "TimelinesAI",
  whatsapp: "WhatsApp",
  youtube: "YouTube"
};
var VENDORS = new Set([
  "airtable",
  "asana",
  "attio",
  "bitbucket",
  "box",
  "calendly",
  "confluence",
  "discord",
  "dropbox",
  "figma",
  "fireflies",
  "freshdesk",
  "gong",
  "granola",
  "intercom",
  "jira",
  "klaviyo",
  "linear",
  "miro",
  "notion",
  "outlook",
  "pipedrive",
  "quickbooks",
  "salesforce",
  "sentry",
  "shopify",
  "slack",
  "stripe",
  "todoist",
  "trello",
  "twilio",
  "typeform",
  "vercel",
  "webflow",
  "xero",
  "zendesk",
  "zoom"
]);
function brokeredApp(key) {
  for (const prefix of BROKER_PREFIXES) {
    if (!key.startsWith(prefix))
      continue;
    const app = key.slice(prefix.length);
    return app.length > 0 ? app : null;
  }
  return null;
}
function wordsOf(text) {
  return text.replace(/[_-]+/g, " ").replace(/([a-z\d])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2").trim().split(/\s+/).filter((word) => word.length > 0);
}
function appName(key, title) {
  const own = OWN_APPS[key];
  if (own)
    return own;
  const brokered = brokeredApp(key);
  const slug = brokered ?? key;
  const given = (title ?? (/\s/.test(key) ? key : "")).trim().replace(BROKER_IN_TITLE, "").trim();
  if (given && (/\s/.test(given) || given !== key && given !== slug))
    return given;
  if (brokered)
    return vendorName(brokered);
  if (BRANDS[slug.toLowerCase()] || VENDORS.has(slug.toLowerCase()))
    return vendorName(slug);
  const words = slug.replace(/[_-]+/g, " ").trim();
  return words || key;
}
function vendorName(slug) {
  const key = brokeredApp(slug) ?? slug;
  const own = OWN_APPS[key];
  if (own)
    return own;
  const brand = BRANDS[key.toLowerCase()];
  if (brand)
    return brand;
  if (key.includes(".") || /\s/.test(key))
    return key;
  if (key === slug && !/[-_]/.test(key) && key !== key.toLowerCase())
    return key;
  const words = wordsOf(key);
  if (words.length === 0)
    return slug;
  return words.map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(" ");
}

function getEnumValues(entries) {
  const numericValues = Object.values(entries).filter((v) => typeof v === "number");
  const values = Object.entries(entries).filter(([k, _]) => numericValues.indexOf(+k) === -1).map(([_, v]) => v);
  return values;
}
function joinValues(array, separator = "|") {
  return array.map((val) => stringifyPrimitive(val)).join(separator);
}
function jsonStringifyReplacer(_, value) {
  if (typeof value === "bigint")
    return value.toString();
  return value;
}

class Cached {
  constructor(getter) {
    this._getter = getter;
    this._value = undefined;
  }
  get value() {
    const getter = this._getter;
    if (getter !== undefined) {
      this._value = getter();
      this._getter = undefined;
    }
    return this._value;
  }
}
function cached(getter) {
  return new Cached(getter);
}
function nullish(input) {
  return input === null || input === undefined;
}
function cleanRegex(source) {
  const start = source.startsWith("^") ? 1 : 0;
  const end = source.endsWith("$") ? source.length - 1 : source.length;
  return source.slice(start, end);
}
function floatSafeRemainder(val, step) {
  const ratio = val / step;
  const roundedRatio = Math.round(ratio);
  const tolerance = 4 * Number.EPSILON * Math.max(Math.abs(ratio), 1);
  if (Math.abs(ratio - roundedRatio) < tolerance)
    return 0;
  return ratio - roundedRatio;
}
function assignProp(target, prop, value) {
  Object.defineProperty(target, prop, {
    value,
    writable: true,
    enumerable: true,
    configurable: true
  });
}
function rawShape(def) {
  const desc = Object.getOwnPropertyDescriptor(def, "shape");
  return desc?.get ? desc.get.raw : desc?.value;
}
function sourceShape(schema) {
  return rawShape(schema._zod.def) ?? schema._zod.def.shape;
}
function deferProp(target, key, getter) {
  Object.defineProperty(target, key, {
    get() {
      const value = getter();
      assignProp(this, key, value);
      return value;
    },
    enumerable: true,
    configurable: true
  });
}
function putProp(target, key, value) {
  if (key in target)
    assignProp(target, key, value);
  else
    target[key] = value;
}
function mirrorShape(target, source, keys, wrap) {
  const raw = sourceShape(source);
  for (const key of keys) {
    const desc = Object.getOwnPropertyDescriptor(raw, key);
    if (!desc.enumerable)
      continue;
    if (desc.get) {
      deferProp(target, key, () => {
        const value = source._zod.def.shape[key];
        return wrap ? wrap(value, key) : value;
      });
    } else
      putProp(target, key, wrap ? wrap(desc.value, key) : desc.value);
  }
}
function mirrorProps(target, source) {
  for (const key of Reflect.ownKeys(source)) {
    const desc = Object.getOwnPropertyDescriptor(source, key);
    if (!desc.enumerable)
      continue;
    if (desc.get)
      deferProp(target, key, () => source[key]);
    else
      putProp(target, key, desc.value);
  }
}
function mergeDefs(...defs) {
  const mergedDescriptors = {};
  for (const def of defs) {
    const descriptors = Object.getOwnPropertyDescriptors(def);
    Object.assign(mergedDescriptors, descriptors);
  }
  return Object.defineProperties({}, mergedDescriptors);
}
function esc(str) {
  return JSON.stringify(str);
}
function slugify(input) {
  return input.toLowerCase().trim().replace(/[^\w\s-]/g, "").replace(/[\s_-]+/g, "-").replace(/^-+|-+$/g, "");
}
var captureStackTrace = "captureStackTrace" in Error ? Error.captureStackTrace : (..._args) => {};
function isObject(data) {
  return typeof data === "object" && data !== null && !Array.isArray(data);
}
var allowsEval = /* @__PURE__ */ cached(() => {
  if (globalConfig.jitless) {
    return false;
  }
  if (typeof navigator !== "undefined" && navigator?.userAgent?.includes("Cloudflare")) {
    return false;
  }
  try {
    const F = Function;
    new F("");
    return true;
  } catch (_) {
    return false;
  }
});
function isPlainObject(o) {
  if (isObject(o) === false)
    return false;
  const ctor = o.constructor;
  if (ctor === undefined)
    return true;
  if (typeof ctor !== "function")
    return true;
  const prot = ctor.prototype;
  if (isObject(prot) === false)
    return false;
  if (Object.prototype.hasOwnProperty.call(prot, "isPrototypeOf") === false) {
    return false;
  }
  return true;
}
function shallowClone(o) {
  if (isPlainObject(o))
    return { ...o };
  if (Array.isArray(o))
    return [...o];
  if (o instanceof Map)
    return new Map(o);
  if (o instanceof Set)
    return new Set(o);
  return o;
}
var propertyKeyTypes = /* @__PURE__ */ new Set(["string", "number", "symbol"]);
function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
function clone(inst, def, params) {
  const cl = new inst._zod.constr(def ?? inst._zod.def);
  if (!def || params?.parent)
    cl._zod.parent = inst;
  return cl;
}
function normalizeParams(_params) {
  const params = _params;
  if (!params)
    return {};
  if (typeof params === "string")
    return { error: () => params };
  if (params?.message !== undefined) {
    if (params?.error !== undefined)
      throw new Error("Cannot specify both `message` and `error` params");
    params.error = params.message;
  }
  delete params.message;
  if (typeof params.error === "string")
    return { ...params, error: () => params.error };
  return params;
}
function stringifyPrimitive(value) {
  if (typeof value === "bigint")
    return value.toString() + "n";
  if (typeof value === "string")
    return `"${value}"`;
  return `${value}`;
}
function optionalKeys(shape) {
  return Object.keys(shape).filter((k) => {
    return shape[k]._zod.optin !== undefined && shape[k]._zod.optout === "optional";
  });
}
var NUMBER_FORMAT_RANGES = /* @__PURE__ */ (() => ({
  safeint: [Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
  int32: [-2147483648, 2147483647],
  uint32: [0, 4294967295],
  float32: [-340282346638528860000000000000000000000, 340282346638528860000000000000000000000],
  float64: [-Number.MAX_VALUE, Number.MAX_VALUE]
}))();
var BIGINT_FORMAT_RANGES = {
  int64: [/* @__PURE__ */ BigInt("-9223372036854775808"), /* @__PURE__ */ BigInt("9223372036854775807")],
  uint64: [/* @__PURE__ */ BigInt(0), /* @__PURE__ */ BigInt("18446744073709551615")]
};
function pick(schema, mask) {
  const currDef = schema._zod.def;
  const checks = currDef.checks;
  const hasChecks = checks && checks.length > 0;
  if (hasChecks) {
    throw new Error(".pick() cannot be used on object schemas containing refinements");
  }
  const newShape = {};
  mirrorShape(newShape, schema, maskedKeys(schema, mask));
  return clone(schema, mergeDefs(currDef, { shape: newShape, checks: [] }));
}
function maskedKeys(schema, mask) {
  const raw = sourceShape(schema);
  const keys = [];
  for (const key of Reflect.ownKeys(mask)) {
    if (!Object.getOwnPropertyDescriptor(raw, key)?.enumerable) {
      throw new Error(`Unrecognized key: "${String(key)}"`);
    }
    if (mask[key])
      keys.push(key);
  }
  return keys;
}
function omit(schema, mask) {
  const currDef = schema._zod.def;
  const checks = currDef.checks;
  const hasChecks = checks && checks.length > 0;
  if (hasChecks) {
    throw new Error(".omit() cannot be used on object schemas containing refinements");
  }
  const omitted = new Set(maskedKeys(schema, mask));
  const newShape = {};
  mirrorShape(newShape, schema, Reflect.ownKeys(sourceShape(schema)).filter((key) => !omitted.has(key)));
  return clone(schema, mergeDefs(currDef, { shape: newShape, checks: [] }));
}
function extend(schema, shape) {
  if (!isPlainObject(shape)) {
    throw new Error("Invalid input to extend: expected a plain object");
  }
  const checks = schema._zod.def.checks;
  const hasChecks = checks && checks.length > 0;
  if (hasChecks) {
    const existingShape = sourceShape(schema);
    for (const key of Reflect.ownKeys(shape)) {
      if (Object.getOwnPropertyDescriptor(existingShape, key) !== undefined) {
        throw new Error("Cannot overwrite keys on object schemas containing refinements. Use `.safeExtend()` instead.");
      }
    }
  }
  return clone(schema, mergeDefs(schema._zod.def, { shape: extended(schema, shape) }));
}
function extended(schema, shape) {
  const newShape = {};
  mirrorShape(newShape, schema, Reflect.ownKeys(sourceShape(schema)));
  mirrorProps(newShape, shape);
  return newShape;
}
function safeExtend(schema, shape) {
  if (!isPlainObject(shape)) {
    throw new Error("Invalid input to safeExtend: expected a plain object");
  }
  return clone(schema, mergeDefs(schema._zod.def, { shape: extended(schema, shape) }));
}
function merge(a, b) {
  if (!b?._zod?.def) {
    throw new Error("Invalid input to merge: expected an object schema. To merge a plain shape, use `.extend()`.");
  }
  if (a._zod.def.checks?.length) {
    throw new Error(".merge() cannot be used on object schemas containing refinements. Use .safeExtend() instead.");
  }
  const newShape = {};
  mirrorShape(newShape, a, Reflect.ownKeys(sourceShape(a)));
  mirrorShape(newShape, b, Reflect.ownKeys(sourceShape(b)));
  const def = mergeDefs(a._zod.def, {
    shape: newShape,
    get catchall() {
      return b._zod.def.catchall;
    },
    checks: b._zod.def.checks ?? []
  });
  return clone(a, def);
}
function partial(Class, schema, mask, name = "partial") {
  const currDef = schema._zod.def;
  const checks = currDef.checks;
  const hasChecks = checks && checks.length > 0;
  if (hasChecks) {
    throw new Error(`.${name}() cannot be used on object schemas containing refinements`);
  }
  const selected = mask ? new Set(maskedKeys(schema, mask)) : undefined;
  const newShape = {};
  mirrorShape(newShape, schema, Reflect.ownKeys(sourceShape(schema)), Class && ((value, key) => selected && !selected.has(key) ? value : new Class({ type: "optional", innerType: value })));
  return clone(schema, mergeDefs(schema._zod.def, { shape: newShape, checks: [] }));
}
function required(Class, schema, mask) {
  const selected = mask ? new Set(maskedKeys(schema, mask)) : undefined;
  const newShape = {};
  mirrorShape(newShape, schema, Reflect.ownKeys(sourceShape(schema)), (value, key) => selected && !selected.has(key) ? value : new Class({ type: "nonoptional", innerType: value }));
  return clone(schema, mergeDefs(schema._zod.def, { shape: newShape }));
}
function aborted(x, startIndex = 0) {
  if (x.aborted === true)
    return true;
  for (let i = startIndex;i < x.issues.length; i++) {
    if (x.issues[i]?.continue !== true) {
      return true;
    }
  }
  return false;
}
function explicitlyAborted(x, startIndex = 0) {
  if (x.aborted === true)
    return true;
  for (let i = startIndex;i < x.issues.length; i++) {
    if (x.issues[i]?.continue === false) {
      return true;
    }
  }
  return false;
}
function prefixIssues(path, issues) {
  return issues.map((iss) => {
    var _a;
    (_a = iss).path ?? (_a.path = []);
    iss.path.unshift(path);
    return iss;
  });
}
function unwrapMessage(message) {
  return typeof message === "string" ? message : message?.message;
}
function sizeCaps(defChecks) {
  const caps = [];
  for (const ch of defChecks ?? []) {
    const d = ch._zod.def;
    if (!/_(length|size)$|_equals$/.test(d.check))
      break;
    const max = d.maximum ?? d.length ?? d.size;
    if (max >= 0)
      caps.push([max, ch]);
  }
  return caps;
}
function attachSchema(issues, start, inst) {
  var _a;
  for (let i = start;i < issues.length; i++) {
    (_a = issues[i]).schema ?? (_a.schema = inst);
  }
}
function finalizeIssue(iss, ctx, config) {
  var _a;
  const traits = iss.inst?._zod?.traits;
  if (traits?.has("$ZodType")) {
    if (traits.has("$ZodCheck"))
      (_a = iss).schema ?? (_a.schema = iss.inst);
    else
      iss.schema = iss.inst;
  }
  const schemaError = iss.schema !== iss.inst ? iss.schema?._zod.def?.error : undefined;
  const message = iss.message ? iss.message : unwrapMessage(iss.inst?._zod.def?.error?.(iss)) ?? unwrapMessage(schemaError?.(iss)) ?? unwrapMessage(ctx?.error?.(iss)) ?? unwrapMessage(config.customError?.(iss)) ?? unwrapMessage(config.localeError?.(iss)) ?? "Invalid input";
  const full = {};
  for (const k of Object.keys(iss)) {
    if (k === "inst" || k === "schema" || k === "continue" || k === "input" || k === "__proto__")
      continue;
    full[k] = iss[k];
  }
  full.path ?? (full.path = []);
  full.message = message;
  if (ctx?.reportInput) {
    full.input = iss.input;
  }
  return full;
}
var highSurrogate = /[\uD800-\uDBFF]/;
function codePointLength(str) {
  const units = str.length;
  if (!highSurrogate.test(str))
    return units;
  let count = units;
  for (let i = 0;i < units - 1; i++) {
    if ((str.charCodeAt(i) & 64512) === 55296 && (str.charCodeAt(i + 1) & 64512) === 56320) {
      count--;
      i++;
    }
  }
  return count;
}
function getLengthableOrigin(input) {
  if (Array.isArray(input))
    return "array";
  if (typeof input === "string")
    return "string";
  return "unknown";
}
function parsedType(data) {
  const t = typeof data;
  switch (t) {
    case "number": {
      return Number.isNaN(data) ? "nan" : "number";
    }
    case "object": {
      if (data === null) {
        return "null";
      }
      if (Array.isArray(data)) {
        return "array";
      }
      const obj = data;
      if (obj && Object.getPrototypeOf(obj) !== Object.prototype && "constructor" in obj && obj.constructor) {
        return obj.constructor.name;
      }
    }
  }
  return t;
}
function issue(...args) {
  const [iss, input, inst] = args;
  if (typeof iss === "string") {
    return {
      message: iss,
      code: "custom",
      input,
      inst
    };
  }
  return { ...iss };
}
function members(proto, table) {
  for (const key in table) {
    const desc = Object.getOwnPropertyDescriptor(table, key);
    if (desc.get)
      Object.defineProperty(proto, key, { ...desc, enumerable: false });
    else
      defineBound(proto, key, desc.value);
  }
}
function own(inst, key, value, enumerable = true) {
  Object.defineProperty(inst, key, { configurable: true, writable: true, enumerable, value });
  return value;
}
function hide(inst, key, value) {
  return own(inst, key, value, false);
}
function derived(computes, table) {
  for (const key in computes) {
    const compute = computes[key];
    Object.defineProperty(table, key, {
      configurable: true,
      enumerable: true,
      get() {
        return own(this, key, compute(this));
      },
      set(value) {
        own(this, key, value);
      }
    });
  }
  return table;
}
function defineBound(proto, key, fn) {
  Object.defineProperty(proto, key, {
    configurable: true,
    get() {
      return this == null ? fn : own(this, key, fn.bind(this));
    },
    set(value) {
      own(this, key, value);
    }
  });
}
function claim(inst, sentinel) {
  const proto = Object.getPrototypeOf(inst);
  return sentinel in proto ? undefined : proto;
}
var installing;
var broke = false;
var breaker = {
  configurable: true,
  get() {
    broke = true;
    return;
  }
};
function defineLazyInternal(inst, key, compute) {
  const proto = Object.getPrototypeOf(inst._zod);
  if (key in proto && installing !== inst._zod) {
    installing = undefined;
    return;
  }
  installing = inst._zod;
  Object.defineProperty(proto, key, {
    configurable: true,
    get() {
      Object.defineProperty(this, key, breaker);
      const outer = broke;
      broke = false;
      try {
        const value = compute(this);
        if (broke)
          delete this[key];
        else
          Object.defineProperty(this, key, { configurable: true, writable: true, value });
        broke = broke || outer;
        return value;
      } catch (err) {
        delete this[key];
        broke = broke || outer;
        throw err;
      }
    },
    set(value) {
      Object.defineProperty(this, key, { configurable: true, writable: true, value });
    }
  });
}
function installLazyProp(inst, key, make, enumerable) {
  const proto = claim(inst, key);
  if (!proto)
    return;
  Object.defineProperty(proto, key, {
    configurable: true,
    get() {
      const desc = { configurable: true, writable: true, enumerable, value: undefined };
      Object.defineProperty(this, key, desc);
      desc.value = make(this);
      Object.defineProperty(this, key, desc);
      return desc.value;
    },
    set(value) {
      Object.defineProperty(this, key, { configurable: true, writable: true, enumerable, value });
    }
  });
}
var CONSTANT_CATCH = "~constantCatch";
function constantCatch(value) {
  const fn = () => value;
  fn[CONSTANT_CATCH] = true;
  return fn;
}

var _a;
var _zodDesc = { value: undefined, enumerable: false };
var _E = "captureStackTrace" in Error ? Error : null;
function newError(Definition) {
  const E = _E;
  if (E) {
    const saved = E.stackTraceLimit;
    if (typeof saved === "number") {
      try {
        E.stackTraceLimit = 0;
      } catch {
        _E = null;
        return new Definition;
      }
      try {
        return new Definition;
      } finally {
        E.stackTraceLimit = saved;
      }
    }
  }
  return new Definition;
}
function $constructor(name, initializer, proto, params) {
  const zodProto = {};
  function Internals(def) {
    this.def = def;
    this.constr = _;
    this.traits = new Set;
  }
  Internals.prototype = zodProto;
  const protoMembers = proto;
  const initialized = protoMembers && new WeakSet;
  function init(inst, def) {
    if (!inst._zod) {
      _zodDesc.value = new Internals(def);
      try {
        Object.defineProperty(inst, "_zod", _zodDesc);
      } finally {
        _zodDesc.value = undefined;
      }
    } else if (inst._zod.traits.has(name)) {
      return;
    }
    inst._zod.traits.add(name);
    initializer(inst, def);
    if (initialized) {
      const own = Object.getPrototypeOf(inst);
      const ctorProto = inst._zod.constr.prototype;
      let up = own;
      while (up && up !== ctorProto)
        up = Object.getPrototypeOf(up);
      const target = up ?? own;
      if (!initialized.has(target)) {
        initialized.add(target);
        members(target, protoMembers);
      }
    }
    const proto = _.prototype;
    for (const k in proto) {
      if (!Object.prototype.hasOwnProperty.call(proto, k))
        continue;
      if (!(k in inst)) {
        inst[k] = proto[k].bind(inst);
      }
    }
  }
  const Parent = params?.Parent ?? Object;

  class Definition extends Parent {
  }
  Object.defineProperty(Definition, "name", { value: name });
  function _(def) {
    const inst = params?.Parent ? newError(Definition) : this;
    init(inst, def);
    const deferred = inst._zod.deferred;
    if (deferred) {
      for (const fn of deferred) {
        fn();
      }
      inst._zod.deferred = undefined;
    }
    const pp = globalThis.__zod_globalConfig?.postProcessor;
    if (pp)
      pp(inst);
    return inst;
  }
  Object.defineProperty(_, "init", { value: init });
  Object.defineProperty(_, Symbol.hasInstance, {
    value: (inst) => {
      if (params?.Parent && inst instanceof params.Parent)
        return true;
      return inst?._zod?.traits?.has(name);
    }
  });
  Object.defineProperty(_, "name", { value: name });
  return _;
}
class $ZodAsyncError extends Error {
  constructor() {
    super(`Encountered Promise during synchronous parse. Use .parseAsync() instead.`);
  }
}

class $ZodEncodeError extends Error {
  constructor(name) {
    super(`Encountered unidirectional transform during encode: ${name}`);
    this.name = "ZodEncodeError";
  }
}
(_a = globalThis).__zod_globalConfig ?? (_a.__zod_globalConfig = {});
var globalConfig = globalThis.__zod_globalConfig;
function config(newConfig) {
  if (newConfig)
    Object.assign(globalConfig, newConfig);
  return globalConfig;
}
function _getMessage() {
  const internals = this._zod;
  internals.message ?? (internals.message = JSON.stringify(internals.def, jsonStringifyReplacer, 2));
  return internals.message;
}
function _setMessage(value) {
  this._zod.message = value;
}
var _messageDesc = {
  get: _getMessage,
  set: _setMessage,
  enumerable: true,
  configurable: true
};
var _issuesDesc = { value: undefined, enumerable: false };
var _installedToString = /* @__PURE__ */ new WeakSet([Object.prototype, Error.prototype]);
var initializer = (inst, def) => {
  inst.name = "$ZodError";
  _issuesDesc.value = def;
  Object.defineProperty(inst, "issues", _issuesDesc);
  _issuesDesc.value = undefined;
  Object.defineProperty(inst, "message", _messageDesc);
  const proto = Object.getPrototypeOf(inst);
  if (!_installedToString.has(proto)) {
    _installedToString.add(proto);
    Object.defineProperty(proto, "toString", {
      configurable: true,
      enumerable: false,
      get() {
        const value = () => this.message;
        Object.defineProperty(this, "toString", { value, configurable: true, writable: true });
        return value;
      },
      set(value) {
        Object.defineProperty(this, "toString", { value, configurable: true, writable: true });
      }
    });
  }
};
var $ZodError = $constructor("$ZodError", initializer);
var $ZodRealError = $constructor("$ZodError", initializer, undefined, {
  Parent: Error
});
function node(obj, key, make) {
  if (!Object.prototype.hasOwnProperty.call(obj, key)) {
    if (key === "__proto__") {
      Object.defineProperty(obj, key, { value: make(), writable: true, enumerable: true, configurable: true });
    } else {
      obj[key] = make();
    }
  }
  return obj[key];
}
function flattenError(error, mapper = (issue) => issue.message) {
  const fieldErrors = {};
  const formErrors = [];
  for (const sub of error.issues) {
    if (sub.path.length > 0) {
      node(fieldErrors, sub.path[0], () => []).push(mapper(sub));
    } else {
      formErrors.push(mapper(sub));
    }
  }
  return { formErrors, fieldErrors };
}
function formatError(error, mapper = (issue) => issue.message) {
  const fieldErrors = { _errors: [] };
  const processError = (error, path = []) => {
    for (const issue of error.issues) {
      if (issue.code === "invalid_union" && issue.errors.length) {
        issue.errors.map((issues) => processError({ issues }, [...path, ...issue.path]));
      } else if (issue.code === "invalid_key") {
        processError({ issues: issue.issues }, [...path, ...issue.path]);
      } else if (issue.code === "invalid_element") {
        processError({ issues: issue.issues }, [...path, ...issue.path]);
      } else {
        const fullpath = [...path, ...issue.path];
        if (fullpath.length === 0) {
          fieldErrors._errors.push(mapper(issue));
        } else {
          let curr = fieldErrors;
          let i = 0;
          while (i < fullpath.length) {
            const el = fullpath[i];
            const terminal = i === fullpath.length - 1;
            if (el === "_errors") {
              if (terminal)
                curr._errors.push(mapper(issue));
              i++;
              continue;
            }
            if (!Object.prototype.hasOwnProperty.call(curr, el)) {
              Object.defineProperty(curr, el, {
                value: { _errors: [] },
                enumerable: true,
                writable: true,
                configurable: true
              });
            }
            const node = curr[el];
            if (terminal) {
              node._errors.push(mapper(issue));
            }
            curr = node;
            i++;
          }
        }
      }
    }
  };
  processError(error);
  return fieldErrors;
}

function finalizeParams(callee, params) {
  return { callee: params?.callee ?? callee, Err: params?.Err };
}
var _parse = (_Err) => {
  const fn = (schema, value, _ctx, _params) => {
    const ctx = _ctx ? { ..._ctx, async: false } : { async: false };
    const result = schema._zod.run({ value, issues: [] }, ctx);
    if (result instanceof Promise) {
      throw new $ZodAsyncError;
    }
    if (result.issues.length) {
      const e = new (_params?.Err ?? _Err)(result.issues.map((iss) => finalizeIssue(iss, ctx, config())));
      captureStackTrace(e, _params?.callee ?? fn);
      throw e;
    }
    return result.value;
  };
  return fn;
};
var _parseAsync = (_Err) => {
  const fn = async (schema, value, _ctx, params) => {
    const ctx = _ctx ? { ..._ctx, async: true } : { async: true };
    let result = schema._zod.run({ value, issues: [] }, ctx);
    if (result instanceof Promise)
      result = await result;
    if (result.issues.length) {
      const e = new (params?.Err ?? _Err)(result.issues.map((iss) => finalizeIssue(iss, ctx, config())));
      captureStackTrace(e, params?.callee ?? fn);
      throw e;
    }
    return result.value;
  };
  return fn;
};
var _safeParse = (_Err) => (schema, value, _ctx) => {
  const ctx = _ctx ? { ..._ctx, async: false } : { async: false };
  const result = schema._zod.run({ value, issues: [] }, ctx);
  if (result instanceof Promise) {
    throw new $ZodAsyncError;
  }
  return result.issues.length ? failure(_Err, result.issues, ctx) : { success: true, data: result.value };
};
function failure(Err, issues, ctx) {
  let error;
  return {
    success: false,
    get error() {
      if (!error) {
        error = new Err(issues.map((iss) => finalizeIssue(iss, ctx, config())));
        issues = undefined;
        ctx = undefined;
      }
      return error;
    },
    set error(e) {
      error = e;
      issues = undefined;
      ctx = undefined;
    }
  };
}
var _safeParseAsync = (_Err) => async (schema, value, _ctx) => {
  const ctx = _ctx ? { ..._ctx, async: true } : { async: true };
  let result = schema._zod.run({ value, issues: [] }, ctx);
  if (result instanceof Promise)
    result = await result;
  return result.issues.length ? failure(_Err, result.issues, ctx) : { success: true, data: result.value };
};
var COMPILE_INVALID = /* @__PURE__ */ Symbol.for("zod.compile.invalid");
var COMPILE_FALLBACK = /* @__PURE__ */ Symbol.for("zod.compile.fallback");
var validate = (schema, value, _ctx) => {
  const validator = schema._zod.bag.validator;
  if (validator !== undefined) {
    if (validator(value) !== COMPILE_INVALID)
      return true;
    if (validator.definite === true && _ctx === undefined)
      return false;
  }
  return validateFallback(schema, value, _ctx);
};
function validateFallback(schema, value, _ctx) {
  const ctx = _ctx ? { ..._ctx, async: false, abortEarly: true } : { async: false, abortEarly: true };
  const fallbackRun = schema._zod.bag.fallbackRun;
  let result;
  if (fallbackRun) {
    ctx[COMPILE_FALLBACK] = true;
    result = fallbackRun({ value, issues: [] }, ctx);
  } else {
    result = schema._zod.run({ value, issues: [] }, ctx);
  }
  if (result instanceof Promise) {
    throw new $ZodAsyncError;
  }
  return result.issues.length === 0;
}
var validateAsync = async (schema, value, _ctx) => {
  const ctx = _ctx ? { ..._ctx, async: true, abortEarly: true } : { async: true, abortEarly: true };
  let result = schema._zod.run({ value, issues: [] }, ctx);
  if (result instanceof Promise)
    result = await result;
  return result.issues.length === 0;
};
var _encode = (_Err) => {
  const parse = _parse(_Err);
  const fn = (schema, value, _ctx, _params) => {
    const ctx = _ctx ? { ..._ctx, direction: "backward" } : { direction: "backward" };
    return parse(schema, value, ctx, finalizeParams(fn, _params));
  };
  return fn;
};
var _decode = (_Err) => {
  const parse = _parse(_Err);
  const fn = (schema, value, _ctx, _params) => {
    return parse(schema, value, _ctx, finalizeParams(fn, _params));
  };
  return fn;
};
var _encodeAsync = (_Err) => {
  const parseAsync = _parseAsync(_Err);
  const fn = async (schema, value, _ctx, _params) => {
    const ctx = _ctx ? { ..._ctx, direction: "backward" } : { direction: "backward" };
    return await parseAsync(schema, value, ctx, finalizeParams(fn, _params));
  };
  return fn;
};
var _decodeAsync = (_Err) => {
  const parseAsync = _parseAsync(_Err);
  const fn = async (schema, value, _ctx, _params) => {
    return await parseAsync(schema, value, _ctx, finalizeParams(fn, _params));
  };
  return fn;
};
var _safeEncode = (_Err) => (schema, value, _ctx) => {
  const ctx = _ctx ? { ..._ctx, direction: "backward" } : { direction: "backward" };
  return _safeParse(_Err)(schema, value, ctx);
};
var _safeDecode = (_Err) => (schema, value, _ctx) => {
  return _safeParse(_Err)(schema, value, _ctx);
};
var _safeEncodeAsync = (_Err) => async (schema, value, _ctx) => {
  const ctx = _ctx ? { ..._ctx, direction: "backward" } : { direction: "backward" };
  return _safeParseAsync(_Err)(schema, value, ctx);
};
var _safeDecodeAsync = (_Err) => async (schema, value, _ctx) => {
  return _safeParseAsync(_Err)(schema, value, _ctx);
};
var cuid = /^[cC][0-9a-z]{6,}$/;
var cuid2 = /^[0-9a-z]+$/;
var ulid = /^[0-7][0-9A-HJKMNP-TV-Za-hjkmnp-tv-z]{25}$/;
var xid = /^[0-9a-vA-V]{20}$/;
var ksuid = /^[A-Za-z0-9]{27}$/;
var nanoid = /^[a-zA-Z0-9_-]{21}$/;
function nanoidOfLength(length) {
  return new RegExp(`^[a-zA-Z0-9_-]{${length}}$`);
}
var duration = /^P(?:(\d+W)|(?!.*W)(?=\d|T\d)(\d+Y)?(\d+M)?(\d+D)?(T(?=\d)(\d+H)?(\d+M)?(\d+([.,]\d+)?S)?)?)$/;
var guid = /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$/;
var uuid = (version) => {
  if (!version)
    return /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/;
  return new RegExp(`^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-${version}[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12})$`);
};
var email = /^(?:[A-Za-z0-9_'+\-]+\.)*[A-Za-z0-9_'+\-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$/;
var _emoji = `^(?=[\\s\\S]*[\\p{Extended_Pictographic}\\p{Regional_Indicator}\\u20E3])[\\p{Extended_Pictographic}\\p{Emoji_Component}]+$`;
function emoji() {
  return new RegExp(_emoji, "u");
}
var ipv4 = /^(?:(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\.){3}(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])$/;
var ipv6 = /^(([0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,7}:|([0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,5}(:[0-9a-fA-F]{1,4}){1,2}|([0-9a-fA-F]{1,4}:){1,4}(:[0-9a-fA-F]{1,4}){1,3}|([0-9a-fA-F]{1,4}:){1,3}(:[0-9a-fA-F]{1,4}){1,4}|([0-9a-fA-F]{1,4}:){1,2}(:[0-9a-fA-F]{1,4}){1,5}|[0-9a-fA-F]{1,4}:((:[0-9a-fA-F]{1,4}){1,6})|:((:[0-9a-fA-F]{1,4}){1,7}|:))$/;
var cidrv4 = /^((25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\.){3}(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\/([0-9]|[1-2][0-9]|3[0-2])$/;
var cidrv6 = /^(([0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,7}:|([0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,5}(:[0-9a-fA-F]{1,4}){1,2}|([0-9a-fA-F]{1,4}:){1,4}(:[0-9a-fA-F]{1,4}){1,3}|([0-9a-fA-F]{1,4}:){1,3}(:[0-9a-fA-F]{1,4}){1,4}|([0-9a-fA-F]{1,4}:){1,2}(:[0-9a-fA-F]{1,4}){1,5}|[0-9a-fA-F]{1,4}:((:[0-9a-fA-F]{1,4}){1,6})|:((:[0-9a-fA-F]{1,4}){1,7}|:))\/(12[0-8]|1[01][0-9]|[1-9]?[0-9])$/;
var base64 = /^$|^(?:[0-9a-zA-Z+/]{4})*(?:(?:[0-9a-zA-Z+/]{2}==)|(?:[0-9a-zA-Z+/]{3}=))?$/;
var base64url = /^(?:[A-Za-z0-9_-]{4})*(?:[A-Za-z0-9_-]{2,3})?$/;
var httpProtocol = /^https?$/;
var e164 = /^\+[1-9]\d{6,14}$/;
var dateSource = `(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))`;
function anchor(source) {
  return new RegExp(`^${source}$`);
}
var date = /* @__PURE__ */ anchor(dateSource);
function timeSource(args) {
  const hhmm = `(?:[01]\\d|2[0-3]):[0-5]\\d`;
  const regex = typeof args.precision === "number" ? args.precision === -1 ? `${hhmm}` : args.precision === 0 ? `${hhmm}:[0-5]\\d` : `${hhmm}:[0-5]\\d\\.\\d{${args.precision}}` : args.seconds ? `${hhmm}:[0-5]\\d(?:\\.\\d+)?` : `${hhmm}(?::[0-5]\\d(?:\\.\\d+)?)?`;
  return regex;
}
function time(args) {
  return new RegExp(`^${timeSource(args)}$`);
}
function datetime(args) {
  const opts = ["Z"];
  if (args.offset)
    opts.push(`([+-](?:[01]\\d|2[0-3]):[0-5]\\d)`);
  const qualified = `${timeSource({ precision: args.precision, seconds: true })}(?:${opts.join("|")})`;
  const timeRegex = args.local ? `${qualified}|${timeSource({ precision: args.precision })}` : qualified;
  return new RegExp(`^${dateSource}T(?:${timeRegex})$`);
}
var anyString = /^[\s\S]{0,}$/;
var integer = /^-?\d+$/;
var number = /^-?\d+(?:\.\d+)?$/;
var boolean = /^(?:true|false)$/i;
var lowercase = /^[^A-Z]*$/;
var uppercase = /^[^a-z]*$/;

var $ZodCheck = /* @__PURE__ */ $constructor("$ZodCheck", (inst, def) => {
  var _a;
  inst._zod ?? (inst._zod = {});
  inst._zod.def = def;
  (_a = inst._zod).onattach ?? (_a.onattach = []);
});
var _whenHasLength = (payload) => {
  const val = payload.value;
  return !nullish(val) && val.length !== undefined;
};
var numericOriginMap = {
  number: "number",
  bigint: "bigint",
  object: "date"
};
var $ZodCheckLessThan = /* @__PURE__ */ $constructor("$ZodCheckLessThan", (inst, def) => {
  $ZodCheck.init(inst, def);
  const origin = numericOriginMap[typeof def.value];
  inst._zod.check = (payload) => {
    if (def.inclusive ? payload.value <= def.value : payload.value < def.value) {
      return;
    }
    payload.issues.push({
      origin: numericOriginMap[typeof payload.value] ?? origin,
      code: "too_big",
      maximum: typeof def.value === "object" ? def.value.getTime() : def.value,
      input: payload.value,
      inclusive: def.inclusive,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckGreaterThan = /* @__PURE__ */ $constructor("$ZodCheckGreaterThan", (inst, def) => {
  $ZodCheck.init(inst, def);
  const origin = numericOriginMap[typeof def.value];
  inst._zod.check = (payload) => {
    if (def.inclusive ? payload.value >= def.value : payload.value > def.value) {
      return;
    }
    payload.issues.push({
      origin: numericOriginMap[typeof payload.value] ?? origin,
      code: "too_small",
      minimum: typeof def.value === "object" ? def.value.getTime() : def.value,
      input: payload.value,
      inclusive: def.inclusive,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckMultipleOf = /* @__PURE__ */ $constructor("$ZodCheckMultipleOf", (inst, def) => {
  $ZodCheck.init(inst, def);
  inst._zod.check = (payload) => {
    if (typeof payload.value !== typeof def.value)
      throw new Error("Cannot mix number and bigint in multiple_of check.");
    const isMultiple = typeof payload.value === "bigint" ? def.value !== BigInt(0) && payload.value % def.value === BigInt(0) : floatSafeRemainder(payload.value, def.value) === 0;
    if (isMultiple)
      return;
    payload.issues.push({
      origin: typeof payload.value,
      code: "not_multiple_of",
      divisor: def.value,
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckNumberFormat = /* @__PURE__ */ $constructor("$ZodCheckNumberFormat", (inst, def) => {
  $ZodCheck.init(inst, def);
  def.format = def.format || "float64";
  const isInt = def.format?.includes("int");
  const origin = isInt ? "int" : "number";
  const [minimum, maximum] = NUMBER_FORMAT_RANGES[def.format];
  inst._zod.check = (payload) => {
    const input = payload.value;
    if (isInt) {
      if (!Number.isInteger(input)) {
        payload.issues.push({
          expected: origin,
          format: def.format,
          code: "invalid_type",
          continue: false,
          input,
          inst
        });
        return;
      }
      if (!Number.isSafeInteger(input)) {
        if (input > 0) {
          payload.issues.push({
            input,
            code: "too_big",
            maximum: Number.MAX_SAFE_INTEGER,
            note: "Integers must be within the safe integer range.",
            inst,
            origin,
            inclusive: true,
            continue: !def.abort
          });
        } else {
          payload.issues.push({
            input,
            code: "too_small",
            minimum: Number.MIN_SAFE_INTEGER,
            note: "Integers must be within the safe integer range.",
            inst,
            origin,
            inclusive: true,
            continue: !def.abort
          });
        }
        return;
      }
    }
    if (input < minimum) {
      payload.issues.push({
        origin: "number",
        input,
        code: "too_small",
        minimum,
        inclusive: true,
        inst,
        continue: !def.abort
      });
    }
    if (input > maximum) {
      payload.issues.push({
        origin: "number",
        input,
        code: "too_big",
        maximum,
        inclusive: true,
        inst,
        continue: !def.abort
      });
    }
  };
});
var $ZodCheckMaxLength = /* @__PURE__ */ $constructor("$ZodCheckMaxLength", (inst, def) => {
  var _a;
  $ZodCheck.init(inst, def);
  (_a = inst._zod.def).when ?? (_a.when = _whenHasLength);
  inst._zod.check = (payload) => {
    const input = payload.value;
    const units = input.length;
    const length = typeof input === "string" && units > def.maximum ? codePointLength(input) : units;
    if (length <= def.maximum)
      return;
    const origin = getLengthableOrigin(input);
    payload.issues.push({
      origin,
      code: "too_big",
      maximum: def.maximum,
      inclusive: true,
      input,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckMinLength = /* @__PURE__ */ $constructor("$ZodCheckMinLength", (inst, def) => {
  var _a;
  $ZodCheck.init(inst, def);
  (_a = inst._zod.def).when ?? (_a.when = _whenHasLength);
  inst._zod.check = (payload) => {
    const input = payload.value;
    const units = input.length;
    const length = typeof input === "string" && units >= def.minimum && units < def.minimum * 2 ? codePointLength(input) : units;
    if (length >= def.minimum)
      return;
    const origin = getLengthableOrigin(input);
    payload.issues.push({
      origin,
      code: "too_small",
      minimum: def.minimum,
      inclusive: true,
      input,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckLengthEquals = /* @__PURE__ */ $constructor("$ZodCheckLengthEquals", (inst, def) => {
  var _a;
  $ZodCheck.init(inst, def);
  (_a = inst._zod.def).when ?? (_a.when = _whenHasLength);
  inst._zod.check = (payload) => {
    const input = payload.value;
    const units = input.length;
    const length = typeof input === "string" && units >= def.length && units <= def.length * 2 ? codePointLength(input) : units;
    if (length === def.length)
      return;
    const origin = getLengthableOrigin(input);
    const tooBig = length > def.length;
    payload.issues.push({
      origin,
      ...tooBig ? { code: "too_big", maximum: def.length } : { code: "too_small", minimum: def.length },
      inclusive: true,
      exact: true,
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckStringFormat = /* @__PURE__ */ $constructor("$ZodCheckStringFormat", (inst, def) => {
  var _a, _b;
  $ZodCheck.init(inst, def);
  if (def.pattern)
    (_a = inst._zod).check ?? (_a.check = (payload) => {
      def.pattern.lastIndex = 0;
      if (def.pattern.test(payload.value))
        return;
      payload.issues.push({
        origin: "string",
        code: "invalid_format",
        format: def.format,
        input: payload.value,
        ...def.pattern ? { pattern: def.pattern.toString() } : {},
        inst,
        continue: !def.abort
      });
    });
  else
    (_b = inst._zod).check ?? (_b.check = () => {});
});
var $ZodCheckRegex = /* @__PURE__ */ $constructor("$ZodCheckRegex", (inst, def) => {
  $ZodCheckStringFormat.init(inst, def);
  inst._zod.check = (payload) => {
    def.pattern.lastIndex = 0;
    if (def.pattern.test(payload.value))
      return;
    payload.issues.push({
      origin: "string",
      code: "invalid_format",
      format: "regex",
      input: payload.value,
      pattern: def.pattern.toString(),
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckLowerCase = /* @__PURE__ */ $constructor("$ZodCheckLowerCase", (inst, def) => {
  def.pattern ?? (def.pattern = lowercase);
  $ZodCheckStringFormat.init(inst, def);
});
var $ZodCheckUpperCase = /* @__PURE__ */ $constructor("$ZodCheckUpperCase", (inst, def) => {
  def.pattern ?? (def.pattern = uppercase);
  $ZodCheckStringFormat.init(inst, def);
});
var $ZodCheckIncludes = /* @__PURE__ */ $constructor("$ZodCheckIncludes", (inst, def) => {
  $ZodCheck.init(inst, def);
  const escapedRegex = escapeRegex(def.includes);
  const pattern = new RegExp(typeof def.position === "number" ? `^.{${def.position},}${escapedRegex}` : escapedRegex);
  def.pattern = pattern;
  inst._zod.check = (payload) => {
    if (payload.value.includes(def.includes, def.position))
      return;
    payload.issues.push({
      origin: "string",
      code: "invalid_format",
      format: "includes",
      includes: def.includes,
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckStartsWith = /* @__PURE__ */ $constructor("$ZodCheckStartsWith", (inst, def) => {
  $ZodCheck.init(inst, def);
  const pattern = new RegExp(`^${escapeRegex(def.prefix)}.*`);
  def.pattern ?? (def.pattern = pattern);
  inst._zod.check = (payload) => {
    if (payload.value.startsWith(def.prefix))
      return;
    payload.issues.push({
      origin: "string",
      code: "invalid_format",
      format: "starts_with",
      prefix: def.prefix,
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckEndsWith = /* @__PURE__ */ $constructor("$ZodCheckEndsWith", (inst, def) => {
  $ZodCheck.init(inst, def);
  const pattern = new RegExp(`.*${escapeRegex(def.suffix)}$`);
  def.pattern ?? (def.pattern = pattern);
  inst._zod.check = (payload) => {
    if (payload.value.endsWith(def.suffix))
      return;
    payload.issues.push({
      origin: "string",
      code: "invalid_format",
      format: "ends_with",
      suffix: def.suffix,
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckOverwrite = /* @__PURE__ */ $constructor("$ZodCheckOverwrite", (inst, def) => {
  $ZodCheck.init(inst, def);
  inst._zod.check = (payload) => {
    payload.value = def.tx(payload.value);
  };
});

class Doc {
  constructor(args = [], closed = {}) {
    this.content = [];
    this.indent = 0;
    this.args = args;
    this.closed = closed;
  }
  indented(fn) {
    this.indent += 1;
    try {
      fn(this);
    } finally {
      this.indent -= 1;
    }
  }
  write(arg) {
    if (typeof arg === "function") {
      arg(this, { execution: "sync" });
      arg(this, { execution: "async" });
      return;
    }
    const content = arg;
    const lines = content.split(`
`).filter((x) => x);
    const minIndent = Math.min(...lines.map((x) => x.length - x.trimStart().length));
    const dedented = lines.map((x) => x.slice(minIndent)).map((x) => " ".repeat(this.indent * 2) + x);
    for (const line of dedented) {
      this.content.push(line);
    }
  }
  compile() {
    const F = Function;
    const content = this?.content ?? [``];
    const factory = new F(...Object.keys(this.closed), `return function (${this.args.join(", ")}) {
${content.join(`
`)}
};`);
    return factory(...Object.values(this.closed));
  }
}

var version = {
  major: 4,
  minor: 6,
  patch: 7
};

var $ZodType = /* @__PURE__ */ $constructor("$ZodType", (inst, def) => {
  var _a;
  inst ?? (inst = {});
  inst._zod.def = def;
  inst._zod.bag = inst._zod.bag || {};
  inst._zod.version = version;
  const defChecks = inst._zod.def.checks;
  const checks = inst._zod.traits.has("$ZodCheck") ? [inst, ...defChecks ?? []] : defChecks?.length ? [...defChecks] : [];
  for (const ch of checks) {
    for (const fn of ch._zod.onattach) {
      fn(inst);
    }
  }
  if (checks.length === 0) {
    (_a = inst._zod).deferred ?? (_a.deferred = []);
    inst._zod.deferred?.push(() => {
      inst._zod.run = inst._zod.parse;
    });
  } else {
    const runChecks = (payload, checks, ctx) => {
      if (payload.memo)
        return payload;
      let isAborted = aborted(payload);
      let asyncResult;
      for (const ch of checks) {
        if (ch._zod.def.when) {
          if (explicitlyAborted(payload))
            continue;
          const shouldRun = ch._zod.def.when(payload);
          if (!shouldRun)
            continue;
        } else if (isAborted) {
          continue;
        }
        const currLen = payload.issues.length;
        const _ = ch._zod.check(payload);
        if (_ instanceof Promise && ctx?.async === false) {
          throw new $ZodAsyncError;
        }
        if (asyncResult || _ instanceof Promise) {
          asyncResult = (asyncResult ?? Promise.resolve()).then(async () => {
            await _;
            const nextLen = payload.issues.length;
            if (nextLen === currLen)
              return;
            attachSchema(payload.issues, currLen, inst);
            if (!isAborted)
              isAborted = aborted(payload, currLen);
          });
        } else {
          const nextLen = payload.issues.length;
          if (nextLen === currLen)
            continue;
          attachSchema(payload.issues, currLen, inst);
          if (!isAborted)
            isAborted = aborted(payload, currLen);
        }
      }
      if (asyncResult) {
        return asyncResult.then(() => {
          return payload;
        });
      }
      return payload;
    };
    const handleCanaryResult = (canary, payload, ctx) => {
      if (aborted(canary)) {
        canary.aborted = true;
        return canary;
      }
      const checkResult = runChecks(payload, checks, ctx);
      if (checkResult instanceof Promise) {
        if (ctx.async === false)
          throw new $ZodAsyncError;
        return checkResult.then((checkResult) => inst._zod.parse(checkResult, ctx));
      }
      return inst._zod.parse(checkResult, ctx);
    };
    inst._zod.run = (payload, ctx) => {
      if (ctx.skipChecks) {
        return inst._zod.parse(payload, ctx);
      }
      if (ctx.direction === "backward") {
        const canary = inst._zod.parse({ value: payload.value, issues: [] }, { ...ctx, skipChecks: true });
        if (canary instanceof Promise) {
          return canary.then((canary) => {
            return handleCanaryResult(canary, payload, ctx);
          });
        }
        return handleCanaryResult(canary, payload, ctx);
      }
      const result = inst._zod.parse(payload, ctx);
      if (result instanceof Promise) {
        if (ctx.async === false)
          throw new $ZodAsyncError;
        return result.then((result) => runChecks(result, checks, ctx));
      }
      return runChecks(result, checks, ctx);
    };
  }
}, {
  get "~standard"() {
    return hide(this, "~standard", standardProps(this));
  },
  set "~standard"(value) {
    own(this, "~standard", value);
  }
});
var toStandardResult = (r, ctx) => r.issues.length ? { issues: r.issues.map((iss) => finalizeIssue(iss, ctx, config())) } : { value: r.value };
async function validateAsync2(inst, value) {
  const ctx = { async: true };
  return toStandardResult(await inst._zod.run({ value, issues: [] }, ctx), ctx);
}
function standardProps(inst) {
  return {
    validate: (value) => {
      const ctx = { async: false };
      try {
        const r = inst._zod.run({ value, issues: [] }, ctx);
        if (!(r instanceof Promise))
          return toStandardResult(r, ctx);
      } catch (_) {}
      return validateAsync2(inst, value);
    },
    vendor: "zod",
    version: 1
  };
}
var $ZodString = /* @__PURE__ */ $constructor("$ZodString", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.pattern = def.pattern ?? anyString;
  inst._zod.parse = (payload, _) => {
    if (def.coerce)
      try {
        payload.value = String(payload.value);
      } catch (_) {}
    if (typeof payload.value === "string")
      return payload;
    payload.issues.push({
      expected: "string",
      code: "invalid_type",
      input: payload.value,
      inst
    });
    return payload;
  };
});
var $ZodStringFormat = /* @__PURE__ */ $constructor("$ZodStringFormat", (inst, def) => {
  $ZodCheckStringFormat.init(inst, def);
  $ZodString.init(inst, def);
});
var $ZodGUID = /* @__PURE__ */ $constructor("$ZodGUID", (inst, def) => {
  def.pattern ?? (def.pattern = guid);
  $ZodStringFormat.init(inst, def);
});
var $ZodUUID = /* @__PURE__ */ $constructor("$ZodUUID", (inst, def) => {
  if (def.version) {
    const versionMap = {
      v1: 1,
      v2: 2,
      v3: 3,
      v4: 4,
      v5: 5,
      v6: 6,
      v7: 7,
      v8: 8
    };
    const v = versionMap[def.version];
    if (v === undefined)
      throw new Error(`Invalid UUID version: "${def.version}"`);
    def.pattern ?? (def.pattern = uuid(v));
  } else
    def.pattern ?? (def.pattern = uuid());
  $ZodStringFormat.init(inst, def);
});
var $ZodEmail = /* @__PURE__ */ $constructor("$ZodEmail", (inst, def) => {
  def.pattern ?? (def.pattern = email);
  $ZodStringFormat.init(inst, def);
});
var URL_BAD_FORMAT = 1;
var URL_UNPARSEABLE = 2;
function canParseURL(input) {
  try {
    if (typeof URL !== "undefined" && typeof URL.canParse === "function")
      return URL.canParse(input);
    new URL(input);
    return true;
  } catch {
    return false;
  }
}
function validateURL(trimmed, def) {
  if (!("normalize" in def) && !("hostname" in def) && !("protocol" in def)) {
    return canParseURL(trimmed) || URL_UNPARSEABLE;
  }
  return parseURLObject(trimmed, def);
}
function parseURLObject(trimmed, def) {
  if (!def.normalize && def.protocol?.source === httpProtocol.source && !/^https?:\/\//i.test(trimmed)) {
    return URL_BAD_FORMAT;
  }
  try {
    if (typeof URL !== "undefined") {
      const URLStatic = URL;
      if (typeof URLStatic.parse === "function")
        return URLStatic.parse(trimmed) ?? URL_UNPARSEABLE;
    }
    return new URL(trimmed);
  } catch {
    return URL_UNPARSEABLE;
  }
}
var asciiTabOrNewline = /[\t\n\r]/g;
function stripTabAndNewline(value) {
  return value.replace(asciiTabOrNewline, "");
}
function urlHostnameOk(url, hostname) {
  hostname.lastIndex = 0;
  return hostname.test(url.hostname);
}
function urlProtocolOk(url, protocol) {
  protocol.lastIndex = 0;
  return protocol.test(url.protocol.endsWith(":") ? url.protocol.slice(0, -1) : url.protocol);
}
var $ZodURL = /* @__PURE__ */ $constructor("$ZodURL", (inst, def) => {
  $ZodStringFormat.init(inst, def);
  inst._zod.check = (payload) => {
    try {
      const trimmed = payload.value.trim();
      const url = validateURL(trimmed, def);
      if (url === URL_BAD_FORMAT) {
        payload.issues.push({
          code: "invalid_format",
          format: "url",
          note: "Invalid URL format",
          input: payload.value,
          inst,
          continue: !def.abort
        });
        return;
      }
      if (url === URL_UNPARSEABLE) {
        payload.issues.push({
          code: "invalid_format",
          format: "url",
          input: payload.value,
          inst,
          continue: !def.abort
        });
        return;
      }
      if (url === true) {
        payload.value = stripTabAndNewline(trimmed);
        return;
      }
      if (def.hostname && !urlHostnameOk(url, def.hostname)) {
        payload.issues.push({
          code: "invalid_format",
          format: "url",
          note: "Invalid hostname",
          pattern: def.hostname.source,
          input: payload.value,
          inst,
          continue: !def.abort
        });
      }
      if (def.protocol && !urlProtocolOk(url, def.protocol)) {
        payload.issues.push({
          code: "invalid_format",
          format: "url",
          note: "Invalid protocol",
          pattern: def.protocol.source,
          input: payload.value,
          inst,
          continue: !def.abort
        });
      }
      payload.value = def.normalize ? url.href : stripTabAndNewline(trimmed);
      return;
    } catch (_) {
      payload.issues.push({
        code: "invalid_format",
        format: "url",
        input: payload.value,
        inst,
        continue: !def.abort
      });
    }
  };
});
var $ZodEmoji = /* @__PURE__ */ $constructor("$ZodEmoji", (inst, def) => {
  def.pattern ?? (def.pattern = emoji());
  $ZodStringFormat.init(inst, def);
});
var $ZodNanoID = /* @__PURE__ */ $constructor("$ZodNanoID", (inst, def) => {
  if (def.length !== undefined && (!Number.isInteger(def.length) || def.length < 1))
    throw new Error(`Invalid nanoid length: ${def.length}`);
  def.pattern ?? (def.pattern = def.length === undefined ? nanoid : nanoidOfLength(def.length));
  $ZodStringFormat.init(inst, def);
});
var $ZodCUID = /* @__PURE__ */ $constructor("$ZodCUID", (inst, def) => {
  def.pattern ?? (def.pattern = cuid);
  $ZodStringFormat.init(inst, def);
});
var $ZodCUID2 = /* @__PURE__ */ $constructor("$ZodCUID2", (inst, def) => {
  def.pattern ?? (def.pattern = cuid2);
  $ZodStringFormat.init(inst, def);
});
var $ZodULID = /* @__PURE__ */ $constructor("$ZodULID", (inst, def) => {
  def.pattern ?? (def.pattern = ulid);
  $ZodStringFormat.init(inst, def);
});
var $ZodXID = /* @__PURE__ */ $constructor("$ZodXID", (inst, def) => {
  def.pattern ?? (def.pattern = xid);
  $ZodStringFormat.init(inst, def);
});
var $ZodKSUID = /* @__PURE__ */ $constructor("$ZodKSUID", (inst, def) => {
  def.pattern ?? (def.pattern = ksuid);
  $ZodStringFormat.init(inst, def);
});
var $ZodISODateTime = /* @__PURE__ */ $constructor("$ZodISODateTime", (inst, def) => {
  def.pattern ?? (def.pattern = datetime(def));
  $ZodStringFormat.init(inst, def);
});
var $ZodISODate = /* @__PURE__ */ $constructor("$ZodISODate", (inst, def) => {
  def.pattern ?? (def.pattern = date);
  $ZodStringFormat.init(inst, def);
});
var $ZodISOTime = /* @__PURE__ */ $constructor("$ZodISOTime", (inst, def) => {
  def.pattern ?? (def.pattern = time(def));
  $ZodStringFormat.init(inst, def);
});
var $ZodISODuration = /* @__PURE__ */ $constructor("$ZodISODuration", (inst, def) => {
  def.pattern ?? (def.pattern = duration);
  $ZodStringFormat.init(inst, def);
});
var $ZodIPv4 = /* @__PURE__ */ $constructor("$ZodIPv4", (inst, def) => {
  def.pattern ?? (def.pattern = ipv4);
  $ZodStringFormat.init(inst, def);
});
var ipv6Alphabet = /^[0-9a-fA-F:.]+$/;
function isValidIPv6(value) {
  if (!ipv6Alphabet.test(value))
    return false;
  return canParseURL(`http://[${value}]`);
}
var $ZodIPv6 = /* @__PURE__ */ $constructor("$ZodIPv6", (inst, def) => {
  def.pattern ?? (def.pattern = ipv6);
  $ZodStringFormat.init(inst, def);
  inst._zod.check = (payload) => {
    if (!isValidIPv6(payload.value)) {
      payload.issues.push({
        code: "invalid_format",
        format: "ipv6",
        input: payload.value,
        inst,
        continue: !def.abort
      });
    }
  };
});
var $ZodCIDRv4 = /* @__PURE__ */ $constructor("$ZodCIDRv4", (inst, def) => {
  def.pattern ?? (def.pattern = cidrv4);
  $ZodStringFormat.init(inst, def);
});
function isValidCIDRv6(value) {
  const parts = value.split("/");
  if (parts.length !== 2)
    return false;
  const [address, prefix] = parts;
  if (!prefix)
    return false;
  const prefixNum = Number(prefix);
  if (`${prefixNum}` !== prefix)
    return false;
  if (prefixNum < 0 || prefixNum > 128)
    return false;
  return isValidIPv6(address);
}
var $ZodCIDRv6 = /* @__PURE__ */ $constructor("$ZodCIDRv6", (inst, def) => {
  def.pattern ?? (def.pattern = cidrv6);
  $ZodStringFormat.init(inst, def);
  inst._zod.check = (payload) => {
    if (!isValidCIDRv6(payload.value)) {
      payload.issues.push({
        code: "invalid_format",
        format: "cidrv6",
        input: payload.value,
        inst,
        continue: !def.abort
      });
    }
  };
});
function isValidBase64(data) {
  if (data === "")
    return true;
  if (/\s/.test(data))
    return false;
  if (data.length % 4 !== 0)
    return false;
  try {
    atob(data);
    return true;
  } catch {
    return false;
  }
}
var base64Charset = /^[0-9a-zA-Z+/]*={0,2}$/;
var $ZodBase64 = /* @__PURE__ */ $constructor("$ZodBase64", (inst, def) => {
  def.pattern ?? (def.pattern = base64Charset);
  $ZodStringFormat.init(inst, def);
  inst._zod.check = (payload) => {
    if (isValidBase64(payload.value))
      return;
    payload.issues.push({
      code: "invalid_format",
      format: "base64",
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var base64urlCharset = /^[A-Za-z0-9_-]*$/;
function isValidBase64URL(data) {
  if (!base64urlCharset.test(data))
    return false;
  const base64 = data.replace(/[-_]/g, (c) => c === "-" ? "+" : "/");
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
  return isValidBase64(padded);
}
var $ZodBase64URL = /* @__PURE__ */ $constructor("$ZodBase64URL", (inst, def) => {
  def.pattern ?? (def.pattern = base64urlCharset);
  $ZodStringFormat.init(inst, def);
  inst._zod.check = (payload) => {
    if (isValidBase64URL(payload.value))
      return;
    payload.issues.push({
      code: "invalid_format",
      format: "base64url",
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodE164 = /* @__PURE__ */ $constructor("$ZodE164", (inst, def) => {
  def.pattern ?? (def.pattern = e164);
  $ZodStringFormat.init(inst, def);
});
function isValidJWT(token, algorithm = null) {
  try {
    const tokensParts = token.split(".");
    if (tokensParts.length !== 3)
      return false;
    const [header] = tokensParts;
    if (!header)
      return false;
    const parsedHeader = JSON.parse(atob(header));
    if ("typ" in parsedHeader && parsedHeader?.typ !== "JWT")
      return false;
    if (!parsedHeader.alg)
      return false;
    if (algorithm && (!("alg" in parsedHeader) || parsedHeader.alg !== algorithm))
      return false;
    return true;
  } catch {
    return false;
  }
}
var $ZodJWT = /* @__PURE__ */ $constructor("$ZodJWT", (inst, def) => {
  $ZodStringFormat.init(inst, def);
  inst._zod.check = (payload) => {
    if (isValidJWT(payload.value, def.alg))
      return;
    payload.issues.push({
      code: "invalid_format",
      format: "jwt",
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodNumber = /* @__PURE__ */ $constructor("$ZodNumber", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.pattern = number;
  inst._zod.parse = (payload, _ctx) => {
    if (def.coerce)
      try {
        payload.value = Number(payload.value);
      } catch (_) {}
    const input = payload.value;
    if (typeof input === "number" && !Number.isNaN(input) && Number.isFinite(input)) {
      return payload;
    }
    const received = typeof input === "number" ? Number.isNaN(input) ? "NaN" : !Number.isFinite(input) ? String(input) : undefined : undefined;
    payload.issues.push({
      expected: "number",
      code: "invalid_type",
      input,
      inst,
      ...received ? { received } : {}
    });
    return payload;
  };
});
var $ZodNumberFormat = /* @__PURE__ */ $constructor("$ZodNumberFormat", (inst, def) => {
  $ZodCheckNumberFormat.init(inst, def);
  $ZodNumber.init(inst, def);
});
var $ZodBoolean = /* @__PURE__ */ $constructor("$ZodBoolean", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.pattern = boolean;
  inst._zod.parse = (payload, _ctx) => {
    if (def.coerce)
      try {
        payload.value = Boolean(payload.value);
      } catch (_) {}
    const input = payload.value;
    if (typeof input === "boolean")
      return payload;
    payload.issues.push({
      expected: "boolean",
      code: "invalid_type",
      input,
      inst
    });
    return payload;
  };
});
var $ZodUnknown = /* @__PURE__ */ $constructor("$ZodUnknown", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.parse = (payload) => payload;
});
var $ZodNever = /* @__PURE__ */ $constructor("$ZodNever", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.parse = (payload, _ctx) => {
    payload.issues.push({
      expected: "never",
      code: "invalid_type",
      input: payload.value,
      inst
    });
    return payload;
  };
});
function capSize(inst, size) {
  const caps = sizeCaps(inst._zod.def.checks);
  if (!caps.length)
    return;
  const cap = Math.min(...caps.map((c) => c[0]));
  const parse = inst._zod.parse;
  inst._zod.parse = (payload, ctx) => {
    const n = size(payload.value);
    if (n > cap && !ctx?.skipChecks && ctx?.direction !== "backward") {
      for (const [max, ch] of sizeCaps(inst._zod.def.checks)) {
        if (n > max && ch._zod.def.when(payload)) {
          const start = payload.issues.length;
          ch._zod.check(payload);
          payload.issues[start].continue = false;
          attachSchema(payload.issues, start, inst);
          return payload;
        }
      }
    }
    return parse(payload, ctx);
  };
}
var arraySize = (input) => Array.isArray(input) ? input.length : -1;
function handleArrayResult(result, final, index) {
  if (result.issues.length) {
    final.issues.push(...prefixIssues(index, result.issues));
  }
  final.value[index] = result.value;
}
var $ZodArray = /* @__PURE__ */ $constructor("$ZodArray", (inst, def) => {
  $ZodType.init(inst, def);
  const memo = globalConfig.memoizer;
  memo?.attach(inst);
  inst._zod.parse = (payload, ctx) => {
    const input = payload.value;
    if (!Array.isArray(input)) {
      payload.issues.push({
        expected: "array",
        code: "invalid_type",
        input,
        inst
      });
      return payload;
    }
    payload.value = memo ? memo.alloc(inst, payload, Array(input.length), ctx) : Array(input.length);
    const proms = [];
    const abortEarly = ctx?.abortEarly;
    for (let i = 0;i < input.length; i++) {
      const item = input[i];
      const result = def.element._zod.run({
        value: item,
        issues: []
      }, ctx);
      if (result instanceof Promise) {
        proms.push(result.then((result) => handleArrayResult(result, payload, i)));
      } else {
        handleArrayResult(result, payload, i);
        if (abortEarly && result.issues.length !== 0 && aborted(result))
          break;
      }
    }
    if (proms.length) {
      return Promise.all(proms).then(() => payload);
    }
    return payload;
  };
  capSize(inst, arraySize);
});
function handlePropertyResult(result, final, key, input, optin, optout) {
  const isPresent = key in input;
  const isOptionalOut = optout === "optional";
  if (!isPresent && isOptionalOut && optin === "optional") {
    return;
  }
  if (result.issues.length) {
    if (optin !== undefined && isOptionalOut && !isPresent) {
      return;
    }
    final.issues.push(...prefixIssues(key, result.issues));
  }
  if (!isPresent && optin === undefined) {
    if (!result.issues.length) {
      final.issues.push({
        code: "invalid_type",
        expected: "nonoptional",
        input: undefined,
        path: [key]
      });
    }
    return;
  }
  if (result.value === undefined) {
    if (isPresent || optin === "defaulted" && !isOptionalOut) {
      final.value[key] = undefined;
    }
  } else {
    final.value[key] = result.value;
  }
}
var NO_SYMBOL_KEYS = [];
function normalizeDef(def) {
  const keys = Object.keys(def.shape);
  const ownSymbols = Object.getOwnPropertySymbols(def.shape);
  const symbolKeys = ownSymbols.length ? ownSymbols : NO_SYMBOL_KEYS;
  const allKeys = symbolKeys.length ? [...keys, ...symbolKeys] : keys;
  for (const k of allKeys) {
    if (!def.shape?.[k]?._zod?.traits?.has("$ZodType")) {
      throw new Error(`Invalid element at key "${String(k)}": expected a Zod schema`);
    }
  }
  const okeys = optionalKeys(def.shape);
  return {
    ...def,
    allKeys,
    symbolKeys,
    keySet: new Set(keys),
    numKeys: keys.length,
    optionalKeys: new Set(okeys)
  };
}
function handleCatchall(proms, input, payload, ctx, def, inst, abortEarly) {
  const unrecognized = [];
  const keySet = def.keySet;
  const _catchall = def.catchall._zod;
  const t = _catchall.def.type;
  const optin = _catchall.optin;
  const optout = _catchall.optout;
  let seen = 0;
  for (const key in input) {
    if (abortEarly && payload.issues.length !== seen) {
      if (aborted(payload, seen))
        break;
      seen = payload.issues.length;
    }
    if (keySet.has(key))
      continue;
    if (key === "__proto__") {
      if (t === "never")
        unrecognized.push(key);
      continue;
    }
    if (t === "never") {
      unrecognized.push(key);
      continue;
    }
    const r = _catchall.run({ value: input[key], issues: [] }, ctx);
    if (r instanceof Promise) {
      proms.push(r.then((r) => handlePropertyResult(r, payload, key, input, optin, optout)));
    } else {
      handlePropertyResult(r, payload, key, input, optin, optout);
    }
  }
  if (unrecognized.length) {
    payload.issues.push({
      code: "unrecognized_keys",
      keys: unrecognized,
      input,
      inst,
      continue: true
    });
  }
  if (!proms.length)
    return payload;
  return Promise.all(proms).then(() => {
    return payload;
  });
}
var $ZodObject = /* @__PURE__ */ $constructor("$ZodObject", (inst, def) => {
  $ZodType.init(inst, def);
  const desc = Object.getOwnPropertyDescriptor(def, "shape");
  const sh = desc?.get ? desc.get.raw : def.shape ?? {};
  if (sh) {
    const get = () => {
      const newSh = { ...sh };
      Object.defineProperty(def, "shape", { value: newSh });
      get.raw = newSh;
      return newSh;
    };
    get.raw = sh;
    Object.defineProperty(def, "shape", { get });
  }
  const _normalized = cached(() => normalizeDef(def));
  defineLazyInternal(inst, "propValues", (zod) => {
    const shape = zod.def.shape;
    const propValues = {};
    for (const key in shape) {
      const field = shape[key]._zod;
      if (field.values) {
        if (!Object.prototype.hasOwnProperty.call(propValues, key)) {
          assignProp(propValues, key, new Set);
        }
        for (const v of field.values)
          propValues[key].add(v);
        if (field.optin !== undefined)
          propValues[key].add(undefined);
      }
    }
    return propValues;
  });
  const isObject2 = isObject;
  const catchall = def.catchall;
  let value;
  const memo = globalConfig.memoizer;
  memo?.attach(inst);
  inst._zod.parse = (payload, ctx) => {
    value ?? (value = _normalized.value);
    const input = payload.value;
    if (!isObject2(input)) {
      payload.issues.push({
        expected: "object",
        code: "invalid_type",
        input,
        inst
      });
      return payload;
    }
    payload.value = memo ? memo.alloc(inst, payload, {}, ctx) : {};
    const proms = [];
    const shape = value.shape;
    const abortEarly = ctx?.abortEarly;
    let seen = payload.issues.length;
    for (const key of value.allKeys) {
      if (abortEarly && payload.issues.length !== seen) {
        if (aborted(payload, seen))
          break;
        seen = payload.issues.length;
      }
      if (key === "__proto__")
        continue;
      const el = shape[key];
      const optin = el._zod.optin;
      const optout = el._zod.optout;
      const r = el._zod.run({ value: input[key], issues: [] }, ctx);
      if (r instanceof Promise) {
        proms.push(r.then((r) => handlePropertyResult(r, payload, key, input, optin, optout)));
      } else {
        handlePropertyResult(r, payload, key, input, optin, optout);
      }
    }
    if (!catchall) {
      return proms.length ? Promise.all(proms).then(() => payload) : payload;
    }
    return handleCatchall(proms, input, payload, ctx, _normalized.value, inst, abortEarly === true);
  };
});
var $ZodObjectJIT = /* @__PURE__ */ $constructor("$ZodObjectJIT", (inst, def) => {
  $ZodObject.init(inst, def);
  const superParse = inst._zod.parse;
  const _normalized = cached(() => normalizeDef(def));
  const memo = globalConfig.memoizer;
  const generateFastpass = (shape) => {
    const normalized = _normalized.value;
    const syms = normalized.symbolKeys;
    const doc = new Doc(["payload", "ctx"], { shape, inst, memo, syms });
    const parseStr = (k) => `shape[${k}]._zod.run({ value: input[${k}], issues: [] }, ctx)`;
    const prefixStr = (id, k) => `
          let ${id}_ab = false;
          for (let i = 0; i < ${id}.issues.length; i++) {
            const iss = ${id}.issues[i];
            iss.path = iss.path ? [${k}, ...iss.path] : [${k}];
            payload.issues.push(iss);
            if (iss.continue !== true) ${id}_ab = true;
          }
          if (${id}_ab && ctx && ctx.abortEarly) {
            payload.value = newResult;
            return payload;
          }`;
    doc.write(`const input = payload.value;`);
    const ids = Object.create(null);
    let counter = 0;
    for (const key of normalized.allKeys) {
      ids[key] = `key_${counter++}`;
    }
    doc.write(memo ? `const newResult = memo.alloc(inst, payload, {}, ctx);` : `const newResult = {};`);
    for (const key of normalized.allKeys) {
      if (key === "__proto__")
        continue;
      const id = ids[key];
      const k = typeof key === "symbol" ? `syms[${syms.indexOf(key)}]` : esc(key);
      const isPresent = `${k} in input`;
      const schema = shape[key];
      const optin = schema?._zod?.optin;
      const isOptionalIn = optin !== undefined;
      const isOptionalOut = schema?._zod?.optout === "optional";
      doc.write(`const ${id} = ${parseStr(k)};`);
      if (isOptionalIn && isOptionalOut) {
        const assign = optin === "optional" ? `${id}_present` : `${id}.value !== undefined || ${id}_present`;
        doc.write(`
        const ${id}_present = ${isPresent};
        if (!${id}.issues.length || ${id}_present) {
          if (${id}.issues.length) {${prefixStr(id, k)}
          }

          if (${assign}) {
            newResult[${k}] = ${id}.value;
          }
        }

      `);
      } else if (!isOptionalIn) {
        doc.write(`
        const ${id}_present = ${isPresent};
        if (${id}.issues.length) {${prefixStr(id, k)}
        }
        if (!${id}_present && !${id}.issues.length) {
          payload.issues.push({
            code: "invalid_type",
            expected: "nonoptional",
            input: undefined,
            path: [${k}]
          });
          if (ctx && ctx.abortEarly) {
            payload.value = newResult;
            return payload;
          }
        }

        if (${id}_present) {
          newResult[${k}] = ${id}.value;
        }

      `);
      } else {
        doc.write(`
        if (${id}.issues.length) {${prefixStr(id, k)}
        }
      `);
        if (optin === "defaulted") {
          doc.write(`newResult[${k}] = ${id}.value;`);
        } else {
          doc.write(`
        if (${id}.value !== undefined || ${isPresent}) {
          newResult[${k}] = ${id}.value;
        }
      `);
        }
      }
    }
    doc.write(`payload.value = newResult;`);
    doc.write(`return payload;`);
    return doc.compile();
  };
  let fastpass;
  const isObject2 = isObject;
  const jit = !globalConfig.jitless;
  const allowsEval2 = allowsEval;
  const fastEnabled = jit && allowsEval2.value;
  const catchall = def.catchall;
  let value;
  inst._zod.parse = (payload, ctx) => {
    value ?? (value = _normalized.value);
    const input = payload.value;
    if (!isObject2(input)) {
      payload.issues.push({
        expected: "object",
        code: "invalid_type",
        input,
        inst
      });
      return payload;
    }
    if (jit && fastEnabled && ctx?.async === false && ctx.jitless !== true) {
      if (!fastpass)
        fastpass = generateFastpass(def.shape);
      payload = fastpass(payload, ctx);
      if (!catchall)
        return payload;
      return handleCatchall([], input, payload, ctx, value, inst, ctx?.abortEarly === true);
    }
    return superParse(payload, ctx);
  };
});
function handleUnionResults(results, final, inst, ctx) {
  for (const result of results) {
    if (result.issues.length === 0) {
      final.value = result.value;
      return final;
    }
  }
  const nonaborted = results.filter((r) => !aborted(r));
  if (nonaborted.length === 1) {
    final.value = nonaborted[0].value;
    return nonaborted[0];
  }
  final.issues.push({
    code: "invalid_union",
    input: final.value,
    inst,
    errors: results.map((result) => result.issues.map((iss) => finalizeIssue(iss, ctx, config())))
  });
  return final;
}
var $ZodUnion = /* @__PURE__ */ $constructor("$ZodUnion", (inst, def) => {
  $ZodType.init(inst, def);
  defineLazyInternal(inst, "optin", (zod) => zod.def.options.some((o) => o._zod.optin === "defaulted") ? "defaulted" : zod.def.options.some((o) => o._zod.optin !== undefined) ? "optional" : undefined);
  defineLazyInternal(inst, "optout", (zod) => zod.def.options.some((o) => o._zod.optout === "optional") ? "optional" : undefined);
  defineLazyInternal(inst, "values", (zod) => {
    if (zod.def.options.every((o) => o._zod.values)) {
      return new Set(zod.def.options.flatMap((option) => Array.from(option._zod.values)));
    }
    return;
  });
  defineLazyInternal(inst, "pattern", (zod) => {
    if (zod.def.options.every((o) => o._zod.pattern)) {
      const patterns = zod.def.options.map((o) => o._zod.pattern);
      return new RegExp(`^(${patterns.map((p) => cleanRegex(p.source)).join("|")})$`);
    }
    return;
  });
  const first = def.options.length === 1 ? def.options[0]._zod.run : null;
  inst._zod.parse = (payload, ctx) => {
    if (first) {
      return first(payload, ctx);
    }
    let async = false;
    const results = [];
    for (const option of def.options) {
      const result = option._zod.run({
        value: payload.value,
        issues: []
      }, ctx);
      if (result instanceof Promise) {
        results.push(result);
        async = true;
      } else {
        if (result.issues.length === 0)
          return result;
        results.push(result);
      }
    }
    if (!async)
      return handleUnionResults(results, payload, inst, ctx);
    return Promise.all(results).then((results) => {
      return handleUnionResults(results, payload, inst, ctx);
    });
  };
});
var $ZodIntersection = /* @__PURE__ */ $constructor("$ZodIntersection", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.parse = (payload, ctx) => {
    const input = payload.value;
    const left = def.left._zod.run({ value: input, issues: [] }, ctx);
    const right = def.right._zod.run({ value: input, issues: [] }, ctx);
    const async = left instanceof Promise || right instanceof Promise;
    if (async) {
      return Promise.all([left, right]).then(([left, right]) => {
        return handleIntersectionResults(payload, left, right);
      });
    }
    return handleIntersectionResults(payload, left, right);
  };
});
function mergeValues(a, b) {
  if (a === b) {
    return { valid: true, data: a };
  }
  if (a instanceof Date && b instanceof Date && +a === +b) {
    return { valid: true, data: a };
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const bKeys = Object.keys(b);
    const sharedKeys = Object.keys(a).filter((key) => bKeys.indexOf(key) !== -1);
    const newObj = { ...a, ...b };
    if (Object.prototype.hasOwnProperty.call(newObj, "__proto__"))
      delete newObj.__proto__;
    for (const key of sharedKeys) {
      if (key === "__proto__")
        continue;
      const sharedValue = mergeValues(a[key], b[key]);
      if (!sharedValue.valid) {
        return {
          valid: false,
          mergeErrorPath: [key, ...sharedValue.mergeErrorPath]
        };
      }
      newObj[key] = sharedValue.data;
    }
    return { valid: true, data: newObj };
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) {
      return { valid: false, mergeErrorPath: [] };
    }
    const newArray = [];
    for (let index = 0;index < a.length; index++) {
      const itemA = a[index];
      const itemB = b[index];
      const sharedValue = mergeValues(itemA, itemB);
      if (!sharedValue.valid) {
        return {
          valid: false,
          mergeErrorPath: [index, ...sharedValue.mergeErrorPath]
        };
      }
      newArray.push(sharedValue.data);
    }
    return { valid: true, data: newArray };
  }
  return { valid: false, mergeErrorPath: [] };
}
function handleIntersectionResults(result, left, right) {
  const unrecKeys = new Map;
  let unrecIssue;
  const keyIssues = new Map;
  const collect = (iss, side) => {
    let keys;
    if (iss.code === "unrecognized_keys" && !iss.path?.length) {
      unrecIssue ?? (unrecIssue = iss);
      keys = iss.keys;
    } else if (iss.code === "invalid_key" && iss.origin === "record" && iss.path?.length === 1) {
      const k = String(iss.path[0]);
      if (!keyIssues.has(k))
        keyIssues.set(k, iss);
      keys = [k];
    } else {
      return false;
    }
    for (const k of keys) {
      if (!unrecKeys.has(k))
        unrecKeys.set(k, {});
      unrecKeys.get(k)[side] = true;
    }
    return true;
  };
  for (const iss of left.issues) {
    if (!collect(iss, "l"))
      result.issues.push(iss);
  }
  for (const iss of right.issues) {
    if (!collect(iss, "r"))
      result.issues.push(iss);
  }
  const bothKeys = [...unrecKeys].filter(([, f]) => f.l && f.r).map(([k]) => k);
  if (bothKeys.length) {
    const aggregated = unrecIssue ? bothKeys.filter((k) => unrecIssue.keys.includes(k)) : [];
    if (aggregated.length)
      result.issues.push({ ...unrecIssue, keys: aggregated });
    for (const k of bothKeys) {
      if (!aggregated.includes(k) && keyIssues.has(k))
        result.issues.push(keyIssues.get(k));
    }
  }
  const merged = mergeValues(left.value, right.value);
  if (!merged.valid) {
    if (aborted(result))
      return result;
    throw new Error(`Unmergable intersection. Error path: ` + `${JSON.stringify(merged.mergeErrorPath)}`);
  }
  result.value = merged.data;
  return result;
}
var $ZodRecord = /* @__PURE__ */ $constructor("$ZodRecord", (inst, def) => {
  $ZodType.init(inst, def);
  const memo = globalConfig.memoizer;
  memo?.attach(inst);
  inst._zod.parse = (payload, ctx) => {
    const input = payload.value;
    if (!isPlainObject(input)) {
      payload.issues.push({
        expected: "record",
        code: "invalid_type",
        input,
        inst
      });
      return payload;
    }
    const proms = [];
    const values = def.keyType._zod.values;
    if (values && !def.partial) {
      payload.value = memo ? memo.alloc(inst, payload, {}, ctx) : {};
      const recordKeys = new Set;
      for (const key of values) {
        if (typeof key === "string" || typeof key === "number" || typeof key === "symbol") {
          recordKeys.add(typeof key === "number" ? key.toString() : key);
          if (key === "__proto__")
            continue;
          const keyResult = def.keyType._zod.run({ value: key, issues: [] }, ctx);
          if (keyResult instanceof Promise) {
            throw new Error("Async schemas not supported in object keys currently");
          }
          if (keyResult.issues.length) {
            payload.issues.push({
              code: "invalid_key",
              origin: "record",
              issues: keyResult.issues.map((iss) => finalizeIssue(iss, ctx, config())),
              input: key,
              path: [key],
              inst
            });
            continue;
          }
          const outKey = keyResult.value;
          if (outKey === "__proto__")
            continue;
          const result = def.valueType._zod.run({ value: input[key], issues: [] }, ctx);
          if (result instanceof Promise) {
            proms.push(result.then((result) => {
              if (result.issues.length) {
                payload.issues.push(...prefixIssues(key, result.issues));
              }
              payload.value[outKey] = result.value;
            }));
          } else {
            if (result.issues.length) {
              payload.issues.push(...prefixIssues(key, result.issues));
            }
            payload.value[outKey] = result.value;
          }
        }
      }
      let unrecognized;
      for (const key in input) {
        if (!recordKeys.has(key)) {
          if (def.mode === "loose") {
            if (key === "__proto__")
              continue;
            payload.value[key] = input[key];
          } else {
            unrecognized = unrecognized ?? [];
            unrecognized.push(key);
          }
        }
      }
      if (unrecognized && unrecognized.length > 0) {
        payload.issues.push({
          code: "unrecognized_keys",
          input,
          inst,
          keys: unrecognized,
          continue: true
        });
      }
    } else {
      payload.value = memo ? memo.alloc(inst, payload, {}, ctx) : {};
      let unrecognized;
      for (const key of Reflect.ownKeys(input)) {
        if (key === "__proto__")
          continue;
        if (!Object.prototype.propertyIsEnumerable.call(input, key))
          continue;
        let keyResult = def.keyType._zod.run({ value: key, issues: [] }, ctx);
        if (keyResult instanceof Promise) {
          throw new Error("Async schemas not supported in object keys currently");
        }
        const checkNumericKey = typeof key === "string" && number.test(key) && keyResult.issues.length;
        if (checkNumericKey) {
          const retryResult = def.keyType._zod.run({ value: Number(key), issues: [] }, ctx);
          if (retryResult instanceof Promise) {
            throw new Error("Async schemas not supported in object keys currently");
          }
          if (retryResult.issues.length === 0) {
            keyResult = retryResult;
          }
        }
        if (keyResult.issues.length) {
          if (def.mode === "loose") {
            payload.value[key] = input[key];
          } else if (values) {
            unrecognized = unrecognized ?? [];
            unrecognized.push(key);
          } else {
            payload.issues.push({
              code: "invalid_key",
              origin: "record",
              issues: keyResult.issues.map((iss) => finalizeIssue(iss, ctx, config())),
              input: key,
              path: [key],
              inst
            });
          }
          continue;
        }
        const outKey = keyResult.value;
        if (outKey === "__proto__")
          continue;
        const result = def.valueType._zod.run({ value: input[key], issues: [] }, ctx);
        if (result instanceof Promise) {
          proms.push(result.then((result) => {
            if (result.issues.length) {
              payload.issues.push(...prefixIssues(key, result.issues));
            }
            payload.value[outKey] = result.value;
          }));
        } else {
          if (result.issues.length) {
            payload.issues.push(...prefixIssues(key, result.issues));
          }
          payload.value[outKey] = result.value;
        }
      }
      if (unrecognized && unrecognized.length > 0) {
        payload.issues.push({
          code: "unrecognized_keys",
          input,
          inst,
          keys: unrecognized,
          continue: true
        });
      }
    }
    if (proms.length) {
      return Promise.all(proms).then(() => payload);
    }
    return payload;
  };
});
var $ZodEnum = /* @__PURE__ */ $constructor("$ZodEnum", (inst, def) => {
  $ZodType.init(inst, def);
  const values = getEnumValues(def.entries);
  const valuesSet = new Set(values);
  inst._zod.values = valuesSet;
  defineLazyInternal(inst, "pattern", (zod) => {
    const patternValues = getEnumValues(zod.def.entries).filter((k) => propertyKeyTypes.has(typeof k));
    return new RegExp(patternValues.length ? `^(${patternValues.map((o) => escapeRegex(o.toString())).join("|")})$` : "^[^\\s\\S]$");
  });
  inst._zod.parse = (payload, _ctx) => {
    const input = payload.value;
    if (valuesSet.has(input)) {
      return payload;
    }
    payload.issues.push({
      code: "invalid_value",
      values,
      input,
      inst
    });
    return payload;
  };
});
var $ZodLiteral = /* @__PURE__ */ $constructor("$ZodLiteral", (inst, def) => {
  $ZodType.init(inst, def);
  const values = new Set(def.values);
  inst._zod.values = values;
  defineLazyInternal(inst, "pattern", (zod) => {
    const vals = zod.def.values;
    return new RegExp(vals.length ? `^(${vals.map((o) => typeof o === "string" ? escapeRegex(o) : o ? escapeRegex(o.toString()) : String(o)).join("|")})$` : "^[^\\s\\S]$");
  });
  inst._zod.parse = (payload, _ctx) => {
    const input = payload.value;
    if (values.has(input)) {
      return payload;
    }
    payload.issues.push({
      code: "invalid_value",
      values: def.values,
      input,
      inst
    });
    return payload;
  };
});
var $ZodTransform = /* @__PURE__ */ $constructor("$ZodTransform", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.optin = "optional";
  globalConfig.memoizer?.guard(inst);
  inst._zod.parse = (payload, ctx) => {
    if (ctx.direction === "backward") {
      throw new $ZodEncodeError(inst.constructor.name);
    }
    const _out = def.transform(payload.value, payload);
    if (ctx.async) {
      const output = _out instanceof Promise ? _out : Promise.resolve(_out);
      return output.then((output) => {
        payload.value = output;
        return payload;
      });
    }
    if (_out instanceof Promise) {
      throw new $ZodAsyncError;
    }
    payload.value = _out;
    return payload;
  };
});
function handleOptionalResult(payload, result) {
  payload.value = result.issues.length ? undefined : result.value;
  return payload;
}
var $ZodOptional = /* @__PURE__ */ $constructor("$ZodOptional", (inst, def) => {
  $ZodType.init(inst, def);
  defineLazyInternal(inst, "optin", (zod) => zod.def.innerType._zod.optin === "defaulted" ? "defaulted" : "optional");
  inst._zod.optout = "optional";
  defineLazyInternal(inst, "values", (zod) => {
    const values = zod.def.innerType._zod.values;
    return values ? new Set([...values, undefined]) : undefined;
  });
  defineLazyInternal(inst, "pattern", (zod) => {
    const pattern = zod.def.innerType._zod.pattern;
    return pattern ? new RegExp(`^(${cleanRegex(pattern.source)})?$`) : undefined;
  });
  inst._zod.parse = (payload, ctx) => {
    if (payload.value === undefined) {
      if (def.innerType._zod.optin !== "defaulted")
        return payload;
      const result = def.innerType._zod.run({ value: payload.value, issues: [] }, ctx);
      if (result instanceof Promise)
        return result.then((result) => handleOptionalResult(payload, result));
      return handleOptionalResult(payload, result);
    }
    return def.innerType._zod.run(payload, ctx);
  };
});
var $ZodExactOptional = /* @__PURE__ */ $constructor("$ZodExactOptional", (inst, def) => {
  $ZodOptional.init(inst, def);
  defineLazyInternal(inst, "values", (zod) => zod.def.innerType._zod.values);
  defineLazyInternal(inst, "pattern", (zod) => zod.def.innerType._zod.pattern);
  inst._zod.parse = (payload, ctx) => {
    return def.innerType._zod.run(payload, ctx);
  };
});
var $ZodNullable = /* @__PURE__ */ $constructor("$ZodNullable", (inst, def) => {
  $ZodType.init(inst, def);
  defineLazyInternal(inst, "optin", (zod) => zod.def.innerType._zod.optin);
  defineLazyInternal(inst, "optout", (zod) => zod.def.innerType._zod.optout);
  defineLazyInternal(inst, "pattern", (zod) => {
    const pattern = zod.def.innerType._zod.pattern;
    return pattern ? new RegExp(`^(${cleanRegex(pattern.source)}|null)$`) : undefined;
  });
  defineLazyInternal(inst, "values", (zod) => {
    return zod.def.innerType._zod.values ? new Set([...zod.def.innerType._zod.values, null]) : undefined;
  });
  inst._zod.parse = (payload, ctx) => {
    if (payload.value === null)
      return payload;
    return def.innerType._zod.run(payload, ctx);
  };
});
var $ZodDefault = /* @__PURE__ */ $constructor("$ZodDefault", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.optin = "defaulted";
  defineLazyInternal(inst, "values", (zod) => zod.def.innerType._zod.values);
  inst._zod.parse = (payload, ctx) => {
    if (ctx.direction === "backward") {
      return def.innerType._zod.run(payload, ctx);
    }
    if (payload.value === undefined) {
      payload.value = def.defaultValue;
      return payload;
    }
    const result = def.innerType._zod.run(payload, ctx);
    if (result instanceof Promise) {
      return result.then((result) => handleDefaultResult(result, def));
    }
    return handleDefaultResult(result, def);
  };
});
function handleDefaultResult(payload, def) {
  if (payload.value === undefined) {
    payload.value = def.defaultValue;
  }
  return payload;
}
var $ZodPrefault = /* @__PURE__ */ $constructor("$ZodPrefault", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.optin = "defaulted";
  defineLazyInternal(inst, "values", (zod) => zod.def.innerType._zod.values);
  inst._zod.parse = (payload, ctx) => {
    if (ctx.direction === "backward") {
      return def.innerType._zod.run(payload, ctx);
    }
    if (payload.value === undefined) {
      payload.value = def.defaultValue;
    }
    return def.innerType._zod.run(payload, ctx);
  };
});
var $ZodNonOptional = /* @__PURE__ */ $constructor("$ZodNonOptional", (inst, def) => {
  $ZodType.init(inst, def);
  defineLazyInternal(inst, "values", (zod) => {
    const v = zod.def.innerType._zod.values;
    return v ? new Set([...v].filter((x) => x !== undefined)) : undefined;
  });
  inst._zod.parse = (payload, ctx) => {
    const result = def.innerType._zod.run(payload, ctx);
    if (result instanceof Promise) {
      return result.then((result) => handleNonOptionalResult(result, inst));
    }
    return handleNonOptionalResult(result, inst);
  };
});
function handleNonOptionalResult(payload, inst) {
  if (!payload.issues.length && payload.value === undefined) {
    payload.issues.push({
      code: "invalid_type",
      expected: "nonoptional",
      input: payload.value,
      inst
    });
  }
  return payload;
}
function handleCatchResult(payload, result, def, ctx) {
  if (!result.issues.length) {
    payload.value = result.value;
    if (result.memo)
      payload.memo = true;
    return payload;
  }
  payload.value = def.catchValue({
    ...result,
    value: payload.value,
    error: {
      issues: result.issues.map((iss) => finalizeIssue(iss, ctx, config()))
    },
    input: payload.value
  });
  return payload;
}
var $ZodCatch = /* @__PURE__ */ $constructor("$ZodCatch", (inst, def) => {
  $ZodType.init(inst, def);
  defineLazyInternal(inst, "optin", (zod) => zod.def.innerType._zod.optin === "defaulted" ? "defaulted" : "optional");
  defineLazyInternal(inst, "optout", (zod) => zod.def.innerType._zod.optout);
  defineLazyInternal(inst, "values", (zod) => zod.def.innerType._zod.values);
  inst._zod.parse = (payload, ctx) => {
    if (ctx.direction === "backward") {
      return def.innerType._zod.run(payload, ctx);
    }
    const result = def.innerType._zod.run({ value: payload.value, issues: [] }, ctx);
    if (result instanceof Promise) {
      return result.then((result) => handleCatchResult(payload, result, def, ctx));
    }
    return handleCatchResult(payload, result, def, ctx);
  };
});
var $ZodPipe = /* @__PURE__ */ $constructor("$ZodPipe", (inst, def) => {
  $ZodType.init(inst, def);
  defineLazyInternal(inst, "values", (zod) => zod.def.in._zod.values);
  defineLazyInternal(inst, "optin", (zod) => zod.def.in._zod.optin);
  defineLazyInternal(inst, "optout", (zod) => zod.def.out._zod.optout);
  defineLazyInternal(inst, "propValues", (zod) => zod.def.in._zod.propValues);
  inst._zod.parse = (payload, ctx) => {
    if (ctx.direction === "backward") {
      const right = def.out._zod.run(payload, ctx);
      if (right instanceof Promise) {
        return right.then((right) => handlePipeResult(right, def.in, ctx));
      }
      return handlePipeResult(right, def.in, ctx);
    }
    const left = def.in._zod.run(payload, ctx);
    if (left instanceof Promise) {
      return left.then((left) => handlePipeResult(left, def.out, ctx));
    }
    return handlePipeResult(left, def.out, ctx);
  };
});
function handlePipeResult(left, next, ctx) {
  if (left.issues.some((iss) => iss.code !== "unrecognized_keys")) {
    left.aborted = true;
    return left;
  }
  return next._zod.run({ value: left.value, issues: left.issues }, ctx);
}
var $ZodReadonly = /* @__PURE__ */ $constructor("$ZodReadonly", (inst, def) => {
  $ZodType.init(inst, def);
  defineLazyInternal(inst, "propValues", (zod) => zod.def.innerType._zod.propValues);
  defineLazyInternal(inst, "values", (zod) => zod.def.innerType._zod.values);
  defineLazyInternal(inst, "optin", (zod) => zod.def.innerType?._zod?.optin);
  defineLazyInternal(inst, "optout", (zod) => zod.def.innerType?._zod?.optout);
  inst._zod.parse = (payload, ctx) => {
    if (ctx.direction === "backward") {
      return def.innerType._zod.run(payload, ctx);
    }
    const result = def.innerType._zod.run(payload, ctx);
    if (result instanceof Promise) {
      return result.then(handleReadonlyResult);
    }
    return handleReadonlyResult(result);
  };
});
function handleReadonlyResult(payload) {
  if (!payload.memo)
    payload.value = Object.freeze(payload.value);
  return payload;
}
var $ZodCustom = /* @__PURE__ */ $constructor("$ZodCustom", (inst, def) => {
  $ZodCheck.init(inst, def);
  $ZodType.init(inst, def);
  inst._zod.parse = (payload, _) => {
    return payload;
  };
  inst._zod.check = (payload) => {
    const input = payload.value;
    const r = def.fn(input);
    if (r instanceof Promise) {
      return r.then((r) => handleRefineResult(r, payload, input, inst));
    }
    handleRefineResult(r, payload, input, inst);
    return;
  };
});
function handleRefineResult(result, payload, input, inst) {
  if (!result) {
    const _iss = {
      code: "custom",
      input,
      inst,
      path: [...inst._zod.def.path ?? []],
      continue: !inst._zod.def.abort
    };
    if (inst._zod.def.params)
      _iss.params = inst._zod.def.params;
    payload.issues.push(issue(_iss));
  }
}
class $ZodCyclicError extends Error {
  constructor() {
    super(`Cannot parse a reference cycle that closes through a transform`);
    this.name = "ZodCyclicError";
  }
}
var STATE = "~memo";
var NO_ISSUES = [];
function isRef(value) {
  return value !== null && typeof value === "object";
}
function cloneIssues(issues) {
  return issues.map((iss) => iss.path ? { ...iss, path: iss.path.slice() } : { ...iss });
}
var recursive = /* @__PURE__ */ new WeakMap;
var NONE = 0;
var ASSUMED = 1;
var PROVEN = 2;
function isRecursive(inst, stack, resolve) {
  const cached = recursive.get(inst);
  if (cached !== undefined)
    return cached ? PROVEN : NONE;
  if (stack.has(inst))
    return PROVEN;
  stack.add(inst);
  let result = NONE;
  const check = (child) => {
    if (result !== PROVEN && child?._zod) {
      const answer = isRecursive(child, stack, resolve);
      if (answer > result)
        result = answer;
    }
  };
  const shape = (sh, spread) => {
    let answer = NONE;
    for (const key of Reflect.ownKeys(sh)) {
      const desc = Object.getOwnPropertyDescriptor(sh, key);
      if (spread && !desc.enumerable)
        continue;
      const child = desc.get ? ASSUMED : desc.value?._zod ? isRecursive(desc.value, stack, resolve) : NONE;
      if (child > answer)
        answer = child;
    }
    return answer;
  };
  const merge = (answer) => {
    if (answer > result)
      result = answer;
  };
  const def = inst._zod.def;
  const kind = def.type;
  switch (kind) {
    case "object": {
      const raw = rawShape(def);
      merge(raw ? shape(raw, true) : ASSUMED);
      check(def.catchall);
      break;
    }
    case "array":
      check(def.element);
      break;
    case "tuple":
      for (const el of def.items)
        check(el);
      check(def.rest);
      break;
    case "record":
    case "map":
      check(def.keyType);
      check(def.valueType);
      break;
    case "set":
      check(def.valueType);
      break;
    case "union":
      for (const el of def.options)
        check(el);
      break;
    case "intersection":
      check(def.left);
      check(def.right);
      break;
    case "optional":
    case "nullable":
    case "default":
    case "prefault":
    case "catch":
    case "readonly":
    case "nonoptional":
    case "promise":
    case "success":
      check(def.innerType);
      break;
    case "pipe":
      check(def.in);
      check(def.out);
      break;
    case "function":
      check(def.input);
      check(def.output);
      break;
    case "lazy": {
      const inner = def._cachedInner ?? (resolve ? inst._zod.innerType : undefined);
      merge(inner ? isRecursive(inner, stack, false) : ASSUMED);
      break;
    }
    case "template_literal":
    case "string":
    case "number":
    case "int":
    case "boolean":
    case "bigint":
    case "symbol":
    case "undefined":
    case "null":
    case "void":
    case "never":
    case "any":
    case "unknown":
    case "date":
    case "nan":
    case "enum":
    case "literal":
    case "file":
    case "transform":
    case "custom":
      break;
    default: {
      for (const key in def) {
        const desc = Object.getOwnPropertyDescriptor(def, key);
        if (!desc || desc.get)
          continue;
        const value = desc.value;
        if (!value || typeof value !== "object")
          continue;
        if (value._zod)
          check(value);
        else if (Array.isArray(value))
          for (const el of value)
            check(el);
      }
    }
  }
  stack.delete(inst);
  return settle(inst, result);
}
function settle(inst, answer) {
  if (answer !== ASSUMED)
    recursive.set(inst, answer === PROVEN);
  return answer;
}
function bucketFor(state, inst) {
  let bucket = state.buckets.get(inst);
  if (!bucket) {
    bucket = new WeakMap;
    state.buckets.set(inst, bucket);
  }
  return bucket;
}
var handoff;
var open = [];
var memo = {
  alloc(_inst, payload, empty) {
    const bucket = handoff;
    if (!bucket)
      return empty;
    handoff = undefined;
    const entry = { value: empty, issues: null };
    bucket.set(payload.value, entry);
    open.push(entry);
    return empty;
  },
  guard(inst) {
    var _a;
    (_a = inst._zod).deferred ?? (_a.deferred = []);
    inst._zod.deferred.push(() => {
      const base = inst._zod.parse;
      const wrapped = (payload, ctx) => {
        if (ctx.direction !== "backward" && isBackEdge(ctx, payload.value))
          throw new $ZodCyclicError;
        return base(payload, ctx);
      };
      inst._zod.parse = wrapped;
      if (inst._zod.run === base)
        inst._zod.run = wrapped;
    });
  },
  attach(inst) {
    var _a;
    let isRecursiveInst;
    let rechecked = false;
    let lastCtx;
    let lastBucket;
    (_a = inst._zod).deferred ?? (_a.deferred = []);
    inst._zod.deferred.push(() => {
      const base = inst._zod.parse;
      const wrapped = (payload, ctx) => {
        if (isRecursiveInst === undefined) {
          const walked = isRecursive(inst, new Set, false);
          if (walked === NONE) {
            inst._zod.parse = base;
            if (inst._zod.run === wrapped)
              inst._zod.run = base;
            return base(payload, ctx);
          }
          if (walked === PROVEN || rechecked)
            isRecursiveInst = true;
          else
            rechecked = true;
        }
        const input = payload.value;
        if (!isRef(input))
          return base(payload, ctx);
        let state = ctx[STATE];
        if (!state) {
          state = { buckets: new WeakMap, backEdges: undefined };
          ctx[STATE] = state;
        }
        let bucket;
        if (lastCtx === ctx) {
          bucket = lastBucket;
        } else {
          bucket = bucketFor(state, inst);
          lastCtx = ctx;
          lastBucket = bucket;
        }
        const hit = bucket.get(input);
        if (hit) {
          payload.value = hit.value;
          if (hit.issues) {
            if (hit.issues.length)
              payload.issues.push(...cloneIssues(hit.issues));
          } else {
            payload.memo = true;
            state.backEdges ?? (state.backEdges = new WeakSet);
            state.backEdges.add(hit.value);
          }
          return payload;
        }
        handoff = bucket;
        const depth = open.length;
        const result = base(payload, ctx);
        handoff = undefined;
        const entry = open.length > depth ? open.pop() : undefined;
        if (result instanceof Promise) {
          return result.then((r) => {
            if (entry)
              entry.issues = r.issues.length ? cloneIssues(r.issues) : NO_ISSUES;
            return r;
          });
        }
        if (entry)
          entry.issues = result.issues.length ? cloneIssues(result.issues) : NO_ISSUES;
        return result;
      };
      inst._zod.parse = wrapped;
      if (inst._zod.run === base)
        inst._zod.run = wrapped;
    });
  }
};
function memoizer() {
  return memo;
}
function isBackEdge(ctx, value) {
  const backEdges = ctx[STATE]?.backEdges;
  return backEdges !== undefined && isRef(value) && backEdges.has(value);
}
var error = () => {
  const Sizable = {
    string: { unit: "characters", verb: "to have" },
    file: { unit: "bytes", verb: "to have" },
    array: { unit: "items", verb: "to have" },
    set: { unit: "items", verb: "to have" },
    map: { unit: "entries", verb: "to have" }
  };
  function getSizing(origin) {
    return Sizable[origin] ?? null;
  }
  const FormatDictionary = {
    regex: "input",
    email: "email address",
    url: "URL",
    emoji: "emoji",
    uuid: "UUID",
    uuidv4: "UUIDv4",
    uuidv6: "UUIDv6",
    nanoid: "nanoid",
    guid: "GUID",
    cuid: "cuid",
    cuid2: "cuid2",
    ulid: "ULID",
    xid: "XID",
    ksuid: "KSUID",
    datetime: "ISO datetime",
    date: "ISO date",
    time: "ISO time",
    duration: "ISO duration",
    ipv4: "IPv4 address",
    ipv6: "IPv6 address",
    mac: "MAC address",
    cidrv4: "IPv4 range",
    cidrv6: "IPv6 range",
    base64: "base64-encoded string",
    base64url: "base64url-encoded string",
    json_string: "JSON string",
    e164: "E.164 number",
    currency_code: "currency code",
    credit_card: "credit card number",
    iban: "IBAN",
    jwt: "JWT",
    template_literal: "input"
  };
  const TypeDictionary = {
    nan: "NaN"
  };
  function getTypeName(type, input) {
    if (type === "number" && typeof input === "number" && !Number.isFinite(input)) {
      return String(input);
    }
    return TypeDictionary[type] ?? type;
  }
  return (issue) => {
    switch (issue.code) {
      case "invalid_type": {
        const expected = getTypeName(issue.expected);
        const receivedType = parsedType(issue.input);
        const received = getTypeName(receivedType, issue.input);
        return `Invalid input: expected ${expected}, received ${received}`;
      }
      case "invalid_value":
        if (issue.values.length === 1)
          return `Invalid input: expected ${stringifyPrimitive(issue.values[0])}`;
        return `Invalid option: expected one of ${joinValues(issue.values, "|")}`;
      case "too_big": {
        const adj = issue.exact ? "exactly " : issue.inclusive ? "<=" : "<";
        const sizing = getSizing(issue.origin);
        if (sizing)
          return `Too big: expected ${issue.origin ?? "value"} to have ${adj}${issue.maximum.toString()} ${sizing.unit ?? "elements"}`;
        return `Too big: expected ${issue.origin ?? "value"} to be ${adj}${issue.maximum.toString()}`;
      }
      case "too_small": {
        const adj = issue.exact ? "exactly " : issue.inclusive ? ">=" : ">";
        const sizing = getSizing(issue.origin);
        if (sizing) {
          return `Too small: expected ${issue.origin} to have ${adj}${issue.minimum.toString()} ${sizing.unit}`;
        }
        return `Too small: expected ${issue.origin} to be ${adj}${issue.minimum.toString()}`;
      }
      case "invalid_format": {
        const _issue = issue;
        if (_issue.format === "starts_with") {
          return `Invalid string: must start with "${_issue.prefix}"`;
        }
        if (_issue.format === "ends_with")
          return `Invalid string: must end with "${_issue.suffix}"`;
        if (_issue.format === "includes")
          return `Invalid string: must include "${_issue.includes}"`;
        if (_issue.format === "regex")
          return `Invalid string: must match pattern ${_issue.pattern}`;
        return `Invalid ${FormatDictionary[_issue.format] ?? issue.format}`;
      }
      case "not_multiple_of":
        return `Invalid number: must be a multiple of ${issue.divisor}`;
      case "unrecognized_keys":
        return `Unrecognized key${issue.keys.length > 1 ? "s" : ""}: ${joinValues(issue.keys, ", ")}`;
      case "invalid_key":
        return `Invalid key in ${issue.origin}`;
      case "invalid_union":
        if (issue.options && Array.isArray(issue.options) && issue.options.length > 0) {
          const opts = issue.options.map((o) => `'${o}'`).join(" | ");
          return `Invalid discriminator value. Expected ${opts}`;
        }
        if (issue.inclusive === false) {
          return "Invalid input: more than one option matched";
        }
        return "Invalid input";
      case "invalid_element":
        return `Invalid value in ${issue.origin}`;
      default:
        return `Invalid input`;
    }
  };
};
function en_default() {
  return {
    localeError: error()
  };
}
var _a2;
class $ZodRegistry {
  constructor() {
    this._map = new WeakMap;
    this._idmap = new Map;
  }
  add(schema, ..._meta) {
    const meta = _meta[0];
    this._map.set(schema, meta);
    if (meta && typeof meta === "object" && "id" in meta) {
      this._idmap.set(meta.id, schema);
    }
    return this;
  }
  clear() {
    this._map = new WeakMap;
    this._idmap = new Map;
    return this;
  }
  remove(schema) {
    const meta = this._map.get(schema);
    if (meta && typeof meta === "object" && "id" in meta) {
      this._idmap.delete(meta.id);
    }
    this._map.delete(schema);
    return this;
  }
  get(schema) {
    const p = schema._zod.parent;
    if (p) {
      const pm = { ...this.get(p) ?? {} };
      delete pm.id;
      const f = { ...pm, ...this._map.get(schema) };
      return Object.keys(f).length ? f : undefined;
    }
    return this._map.get(schema);
  }
  has(schema) {
    return this._map.has(schema);
  }
}
function registry() {
  return new $ZodRegistry;
}
(_a2 = globalThis).__zod_globalRegistry ?? (_a2.__zod_globalRegistry = registry());
var globalRegistry = globalThis.__zod_globalRegistry;
function snapshotChecks(def) {
  if (def.checks)
    def.checks = [...def.checks];
  return def;
}
function _string(Class, params) {
  return new Class(snapshotChecks({ type: "string", ...normalizeParams(params) }));
}
function _email(Class, params) {
  return new Class({
    type: "string",
    format: "email",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _guid(Class, params) {
  return new Class({
    type: "string",
    format: "guid",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _uuid(Class, params) {
  return new Class({
    type: "string",
    format: "uuid",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _uuidv4(Class, params) {
  return new Class({
    type: "string",
    format: "uuid",
    check: "string_format",
    abort: false,
    version: "v4",
    ...normalizeParams(params)
  });
}
function _uuidv6(Class, params) {
  return new Class({
    type: "string",
    format: "uuid",
    check: "string_format",
    abort: false,
    version: "v6",
    ...normalizeParams(params)
  });
}
function _uuidv7(Class, params) {
  return new Class({
    type: "string",
    format: "uuid",
    check: "string_format",
    abort: false,
    version: "v7",
    ...normalizeParams(params)
  });
}
function _url(Class, params) {
  return new Class({
    type: "string",
    format: "url",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _emoji2(Class, params) {
  return new Class({
    type: "string",
    format: "emoji",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _nanoid(Class, params) {
  return new Class({
    type: "string",
    format: "nanoid",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _cuid(Class, params) {
  return new Class({
    type: "string",
    format: "cuid",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _cuid2(Class, params) {
  return new Class({
    type: "string",
    format: "cuid2",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _ulid(Class, params) {
  return new Class({
    type: "string",
    format: "ulid",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _xid(Class, params) {
  return new Class({
    type: "string",
    format: "xid",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _ksuid(Class, params) {
  return new Class({
    type: "string",
    format: "ksuid",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _ipv4(Class, params) {
  return new Class({
    type: "string",
    format: "ipv4",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _ipv6(Class, params) {
  return new Class({
    type: "string",
    format: "ipv6",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _cidrv4(Class, params) {
  return new Class({
    type: "string",
    format: "cidrv4",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _cidrv6(Class, params) {
  return new Class({
    type: "string",
    format: "cidrv6",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _base64(Class, params) {
  return new Class({
    type: "string",
    format: "base64",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _base64url(Class, params) {
  return new Class({
    type: "string",
    format: "base64url",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _e164(Class, params) {
  return new Class({
    type: "string",
    format: "e164",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _jwt(Class, params) {
  return new Class({
    type: "string",
    format: "jwt",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _isoDateTime(Class, params) {
  return new Class({
    type: "string",
    format: "datetime",
    check: "string_format",
    offset: false,
    local: false,
    precision: null,
    ...normalizeParams(params)
  });
}
function _isoDate(Class, params) {
  return new Class({
    type: "string",
    format: "date",
    check: "string_format",
    ...normalizeParams(params)
  });
}
function _isoTime(Class, params) {
  return new Class({
    type: "string",
    format: "time",
    check: "string_format",
    precision: null,
    ...normalizeParams(params)
  });
}
function _isoDuration(Class, params) {
  return new Class({
    type: "string",
    format: "duration",
    check: "string_format",
    ...normalizeParams(params)
  });
}
function _number(Class, params) {
  return new Class(snapshotChecks({ type: "number", checks: [], ...normalizeParams(params) }));
}
function _int(Class, params) {
  return new Class({
    type: "number",
    check: "number_format",
    abort: false,
    format: "safeint",
    ...normalizeParams(params)
  });
}
function _boolean(Class, params) {
  return new Class({
    type: "boolean",
    ...normalizeParams(params)
  });
}
function _unknown(Class) {
  return new Class({
    type: "unknown"
  });
}
function _never(Class, params) {
  return new Class({
    type: "never",
    ...normalizeParams(params)
  });
}
function _lt(value, params) {
  return new $ZodCheckLessThan({
    check: "less_than",
    ...normalizeParams(params),
    value,
    inclusive: false
  });
}
function _lte(value, params) {
  return new $ZodCheckLessThan({
    check: "less_than",
    ...normalizeParams(params),
    value,
    inclusive: true
  });
}
function _gt(value, params) {
  return new $ZodCheckGreaterThan({
    check: "greater_than",
    ...normalizeParams(params),
    value,
    inclusive: false
  });
}
function _gte(value, params) {
  return new $ZodCheckGreaterThan({
    check: "greater_than",
    ...normalizeParams(params),
    value,
    inclusive: true
  });
}
function _multipleOf(value, params) {
  return new $ZodCheckMultipleOf({
    check: "multiple_of",
    ...normalizeParams(params),
    value
  });
}
function _maxLength(maximum, params) {
  const ch = new $ZodCheckMaxLength({
    check: "max_length",
    ...normalizeParams(params),
    maximum
  });
  return ch;
}
function _minLength(minimum, params) {
  return new $ZodCheckMinLength({
    check: "min_length",
    ...normalizeParams(params),
    minimum
  });
}
function _length(length, params) {
  return new $ZodCheckLengthEquals({
    check: "length_equals",
    ...normalizeParams(params),
    length
  });
}
function _regex(pattern, params) {
  return new $ZodCheckRegex({
    check: "string_format",
    format: "regex",
    ...normalizeParams(params),
    pattern
  });
}
function _lowercase(params) {
  return new $ZodCheckLowerCase({
    check: "string_format",
    format: "lowercase",
    ...normalizeParams(params)
  });
}
function _uppercase(params) {
  return new $ZodCheckUpperCase({
    check: "string_format",
    format: "uppercase",
    ...normalizeParams(params)
  });
}
function _includes(includes, params) {
  return new $ZodCheckIncludes({
    check: "string_format",
    format: "includes",
    ...normalizeParams(params),
    includes
  });
}
function _startsWith(prefix, params) {
  return new $ZodCheckStartsWith({
    check: "string_format",
    format: "starts_with",
    ...normalizeParams(params),
    prefix
  });
}
function _endsWith(suffix, params) {
  return new $ZodCheckEndsWith({
    check: "string_format",
    format: "ends_with",
    ...normalizeParams(params),
    suffix
  });
}
function _overwrite(tx) {
  return new $ZodCheckOverwrite({
    check: "overwrite",
    tx
  });
}
function _normalize(form) {
  return _overwrite((input) => input.normalize(form));
}
function _trim() {
  return _overwrite((input) => input.trim());
}
function _toLowerCase() {
  return _overwrite((input) => input.toLowerCase());
}
function _toUpperCase() {
  return _overwrite((input) => input.toUpperCase());
}
function _slugify() {
  return _overwrite((input) => slugify(input));
}
function _array(Class, element, params) {
  return new Class({
    type: "array",
    element,
    ...normalizeParams(params)
  });
}
function _refine(Class, fn, _params) {
  const schema = new Class({
    type: "custom",
    check: "custom",
    fn,
    ...normalizeParams(_params)
  });
  return schema;
}
function _superRefine(fn, params) {
  const ch = _check((payload) => {
    payload.addIssue = (issue2) => {
      if (typeof issue2 === "string") {
        payload.issues.push(issue(issue2, payload.value, ch._zod.def));
      } else {
        const _issue = issue2;
        if (_issue.fatal)
          _issue.continue = false;
        _issue.code ?? (_issue.code = "custom");
        if (!("input" in _issue))
          _issue.input = payload.value;
        _issue.inst ?? (_issue.inst = ch);
        _issue.continue ?? (_issue.continue = !ch._zod.def.abort);
        payload.issues.push(issue(_issue));
      }
    };
    return fn(payload.value, payload);
  }, params);
  return ch;
}
function _check(fn, params) {
  const ch = new $ZodCheck({
    check: "custom",
    ...normalizeParams(params)
  });
  ch._zod.check = fn;
  return ch;
}
function assignProps(target, ...sources) {
  for (const source of sources) {
    for (const key of Reflect.ownKeys(source)) {
      if (Object.prototype.propertyIsEnumerable.call(source, key)) {
        assignProp(target, key, source[key]);
      }
    }
  }
  return target;
}
function initializeContext(params) {
  let target = params?.target ?? "draft-2020-12";
  if (target === "draft-4")
    target = "draft-04";
  if (target === "draft-7")
    target = "draft-07";
  return {
    processors: params.processors ?? {},
    metadataRegistry: params?.metadata ?? globalRegistry,
    target,
    unrepresentable: params?.unrepresentable ?? "throw",
    override: params?.override ?? (() => {}),
    io: params?.io ?? "output",
    counter: 0,
    seen: new Map,
    sharedDefsExtractedFor: undefined,
    sharedEmitDoneFor: undefined,
    cycles: params?.cycles ?? "ref",
    reused: params?.reused ?? "inline",
    intersections: [],
    deferred: [],
    external: params?.external ?? undefined
  };
}
function handleUnrepresentable(schema, ctx, json, params, message) {
  const result = typeof ctx.unrepresentable === "function" ? ctx.unrepresentable({ zodSchema: schema, path: params.path, message }) : ctx.unrepresentable;
  if (result === "any")
    return false;
  if (result === undefined || result === "throw")
    throw new Error(message);
  Object.assign(json, result);
  return true;
}
function processSchema(schema, ctx, _params = { path: [], schemaPath: [] }) {
  var _a;
  const def = schema._zod.def;
  const seen = ctx.seen.get(schema);
  if (seen) {
    seen.count++;
    const isCycle = _params.schemaPath.includes(schema);
    if (isCycle) {
      seen.cycle = _params.path;
    }
    return seen.schema;
  }
  const result = { schema: {}, count: 1, cycle: undefined, path: _params.path };
  ctx.seen.set(schema, result);
  ctx.sharedDefsExtractedFor = undefined;
  ctx.sharedEmitDoneFor = undefined;
  const overrideSchema = schema._zod.toJSONSchema?.();
  if (overrideSchema) {
    result.schema = overrideSchema;
  } else {
    const params = {
      ..._params,
      schemaPath: [..._params.schemaPath, schema],
      path: _params.path
    };
    if (schema._zod.processJSONSchema) {
      schema._zod.processJSONSchema(ctx, result.schema, params);
    } else {
      const _json = result.schema;
      const processor = ctx.processors[def.type];
      if (!processor) {
        throw new Error(`[toJSONSchema]: Non-representable type encountered: ${def.type}`);
      }
      processor(schema, ctx, _json, params);
    }
    const parent = schema._zod.parent;
    if (parent) {
      if (!result.ref)
        result.ref = parent;
      processSchema(parent, ctx, params);
      ctx.seen.get(parent).isParent = true;
    }
  }
  const meta = ctx.metadataRegistry.get(schema);
  if (meta)
    assignProps(result.schema, meta);
  if (ctx.io === "input" && isTransforming(schema)) {
    delete result.schema.examples;
    delete result.schema.default;
  }
  if (ctx.io === "input" && "_prefault" in result.schema)
    (_a = result.schema).default ?? (_a.default = result.schema._prefault);
  delete result.schema._prefault;
  const _result = ctx.seen.get(schema);
  return _result.schema;
}
function encodeJSONPointerSegment(segment) {
  return segment.replace(/~/g, "~0").replace(/\//g, "~1");
}
function extractDefs(ctx, schema) {
  const root = ctx.seen.get(schema);
  if (!root)
    throw new Error("Unprocessed schema. This is a bug in Zod.");
  if (ctx.external && ctx.sharedDefsExtractedFor === ctx.external)
    return;
  const idToSchema = new Map;
  for (const entry of ctx.seen.entries()) {
    const id = ctx.metadataRegistry.get(entry[0])?.id;
    if (id) {
      const existing = idToSchema.get(id);
      if (existing && existing !== entry[0]) {
        throw new Error(`Duplicate schema id "${id}" detected during JSON Schema conversion. Two different schemas cannot share the same id when converted together.`);
      }
      idToSchema.set(id, entry[0]);
    }
  }
  const makeURI = (entry) => {
    const defsSegment = ctx.target === "draft-2020-12" ? "$defs" : "definitions";
    if (ctx.external) {
      const externalId = ctx.external.registry.get(entry[0])?.id;
      const uriGenerator = ctx.external.uri ?? ((id) => id);
      if (externalId) {
        return { ref: uriGenerator(externalId) };
      }
      const id = entry[1].defId ?? entry[1].schema.id ?? `schema${ctx.counter++}`;
      entry[1].defId = id;
      return { defId: id, ref: `${uriGenerator("__shared")}#/${defsSegment}/${encodeJSONPointerSegment(id)}` };
    }
    const uriPrefix = `#`;
    const defUriPrefix = `${uriPrefix}/${defsSegment}/`;
    if (entry[1] === root && !entry[1].schema.id) {
      return { ref: uriPrefix };
    }
    const defId = entry[1].schema.id ?? `__schema${ctx.counter++}`;
    return { defId, ref: defUriPrefix + encodeJSONPointerSegment(defId) };
  };
  const extractToDef = (entry) => {
    if (entry[1].schema.$ref) {
      return;
    }
    const seen = entry[1];
    const { ref, defId } = makeURI(entry);
    seen.def = { ...seen.schema };
    if (defId)
      seen.defId = defId;
    const schema = seen.schema;
    for (const key in schema) {
      delete schema[key];
    }
    schema.$ref = ref;
  };
  if (ctx.cycles === "throw") {
    for (const entry of ctx.seen.entries()) {
      const seen = entry[1];
      if (seen.cycle) {
        throw new Error("Cycle detected: " + `#/${seen.cycle?.join("/")}/<root>` + '\n\nSet the `cycles` parameter to `"ref"` to resolve cyclical schemas with defs.');
      }
    }
  }
  for (const entry of ctx.seen.entries()) {
    const seen = entry[1];
    if (schema === entry[0]) {
      extractToDef(entry);
      continue;
    }
    if (ctx.external) {
      const ext = ctx.external.registry.get(entry[0])?.id;
      if (schema !== entry[0] && ext) {
        extractToDef(entry);
        continue;
      }
    }
    const id = ctx.metadataRegistry.get(entry[0])?.id;
    if (id) {
      extractToDef(entry);
      continue;
    }
    if (seen.cycle) {
      extractToDef(entry);
      continue;
    }
    if (seen.count > 1) {
      if (ctx.reused === "ref") {
        extractToDef(entry);
      }
    }
  }
  if (ctx.external)
    ctx.sharedDefsExtractedFor = ctx.external;
}
function compactTypeUnion(schema) {
  const options = schema.anyOf;
  if (!Array.isArray(options) || options.length === 0 || schema.type !== undefined)
    return;
  const types = [];
  for (const option of options) {
    if (!option || typeof option !== "object")
      return;
    compactTypeUnion(option);
    const keys = Object.keys(option);
    if (keys.length !== 1 || keys[0] !== "type")
      return;
    const type = option.type;
    for (const member of Array.isArray(type) ? type : [type]) {
      if (typeof member !== "string")
        return;
      if (!types.includes(member))
        types.push(member);
    }
  }
  delete schema.anyOf;
  schema.type = types.length === 1 ? types[0] : types;
}
var FOLDABLE_KEYS = new Set(["type", "properties", "required", "additionalProperties"]);
var UNION_KEYS = ["oneOf", "anyOf"];
function undeclaredConstraint(member) {
  const extra = member.additionalProperties;
  if (extra === undefined || extra === false || typeof extra !== "object" || extra === null)
    return null;
  return Object.keys(extra).length ? extra : null;
}
function foldObjects(members) {
  const objects = [];
  for (const member of members) {
    if (typeof member !== "object" || member.type !== "object")
      return null;
    for (const key in member) {
      if (!FOLDABLE_KEYS.has(key))
        return null;
    }
    objects.push(member);
  }
  const properties = {};
  const required = new Set;
  for (const object of objects) {
    for (const key in object.properties) {
      if (Object.prototype.hasOwnProperty.call(properties, key))
        continue;
      const parts = [];
      for (const other of objects) {
        const part = other.properties?.[key] ?? undeclaredConstraint(other);
        if (part === null || part === undefined)
          continue;
        if (!parts.some((seen) => JSON.stringify(seen) === JSON.stringify(part)))
          parts.push(part);
      }
      const merged = parts.length === 1 ? parts[0] : foldObjects(parts) ?? { allOf: parts };
      assignProp(properties, key, merged);
    }
    for (const key of object.required ?? [])
      required.add(key);
  }
  const folded = { type: "object", properties };
  if (required.size)
    folded.required = [...required];
  if (objects.every((object) => object.additionalProperties === false)) {
    folded.additionalProperties = false;
  } else {
    const constraints = [];
    for (const object of objects) {
      const constraint = undeclaredConstraint(object);
      if (constraint && !constraints.some((seen) => JSON.stringify(seen) === JSON.stringify(constraint)))
        constraints.push(constraint);
    }
    if (constraints.length === 1)
      folded.additionalProperties = constraints[0];
    else if (constraints.length > 1)
      folded.additionalProperties = { allOf: constraints };
  }
  return folded;
}
function foldIntersection(json) {
  const allOf = json.allOf;
  if (!Array.isArray(allOf) || allOf.length < 2)
    return;
  for (const key of FOLDABLE_KEYS)
    if (key in json)
      return;
  const unions = allOf.filter((m) => UNION_KEYS.some((k) => Array.isArray(m[k])));
  let folded = null;
  if (!unions.length) {
    folded = foldObjects(allOf);
  } else {
    const union = unions[0];
    const keyword = UNION_KEYS.find((k) => Array.isArray(union[k]));
    if (Object.keys(union).length !== 1)
      return;
    const rest = allOf.filter((m) => m !== union);
    const branches = union[keyword].map((branch) => foldObjects([...rest, branch]));
    if (branches.some((b) => !b))
      return;
    folded = { [keyword]: branches };
  }
  if (!folded)
    return;
  delete json.allOf;
  assignProps(json, folded);
}
function finalize(ctx, schema) {
  const root = ctx.seen.get(schema);
  if (!root)
    throw new Error("Unprocessed schema. This is a bug in Zod.");
  const flattenRef = (zodSchema) => {
    const seen = ctx.seen.get(zodSchema);
    if (seen.ref === null)
      return;
    const schema = seen.def ?? seen.schema;
    const _cached = { ...schema };
    const ref = seen.ref;
    seen.ref = null;
    if (ref) {
      flattenRef(ref);
      const refSeen = ctx.seen.get(ref);
      const refSchema = refSeen.schema;
      if (refSchema.$ref && (ctx.target === "draft-07" || ctx.target === "draft-04" || ctx.target === "openapi-3.0")) {
        schema.allOf = schema.allOf ?? [];
        schema.allOf.push(refSchema);
      } else {
        assignProps(schema, refSchema);
      }
      assignProps(schema, _cached);
      const isParentRef = zodSchema._zod.parent === ref;
      if (isParentRef) {
        for (const key in schema) {
          if (key === "$ref" || key === "allOf")
            continue;
          if (!(key in _cached)) {
            delete schema[key];
          }
        }
      }
      if (refSchema.$ref && refSeen.def) {
        for (const key in schema) {
          if (key === "$ref" || key === "allOf")
            continue;
          if (key in refSeen.def && JSON.stringify(schema[key]) === JSON.stringify(refSeen.def[key])) {
            delete schema[key];
          }
        }
      }
    }
    const parent = zodSchema._zod.parent;
    if (parent && parent !== ref) {
      flattenRef(parent);
      const parentSeen = ctx.seen.get(parent);
      if (parentSeen?.schema.$ref) {
        schema.$ref = parentSeen.schema.$ref;
        if (parentSeen.def) {
          for (const key in schema) {
            if (key === "$ref" || key === "allOf")
              continue;
            if (key in parentSeen.def && JSON.stringify(schema[key]) === JSON.stringify(parentSeen.def[key])) {
              delete schema[key];
            }
          }
        }
      }
    }
    ctx.override({
      zodSchema,
      jsonSchema: schema,
      path: seen.path ?? []
    });
  };
  if (!ctx.external || ctx.sharedEmitDoneFor !== ctx.external) {
    for (const entry of [...ctx.seen.entries()].reverse()) {
      flattenRef(entry[0]);
    }
    if (ctx.target !== "openapi-3.0") {
      for (const entry of ctx.seen.entries()) {
        compactTypeUnion(entry[1].def ?? entry[1].schema);
      }
    }
    for (const rewrite of ctx.deferred)
      rewrite();
    if (ctx.intersections.length) {
      const carriers = new Map;
      for (const seen of ctx.seen.values()) {
        for (const json of [seen.schema, seen.def]) {
          const allOf = json?.allOf;
          if (!Array.isArray(allOf))
            continue;
          const existing = carriers.get(allOf);
          if (existing)
            existing.push(json);
          else
            carriers.set(allOf, [json]);
        }
      }
      for (const allOf of ctx.intersections) {
        for (const json of carriers.get(allOf) ?? [])
          foldIntersection(json);
      }
    }
  }
  const result = {};
  if (ctx.target === "draft-2020-12") {
    result.$schema = "https://json-schema.org/draft/2020-12/schema";
  } else if (ctx.target === "draft-07") {
    result.$schema = "http://json-schema.org/draft-07/schema#";
  } else if (ctx.target === "draft-04") {
    result.$schema = "http://json-schema.org/draft-04/schema#";
  } else if (ctx.target === "openapi-3.0") {}
  if (ctx.external?.uri) {
    const id = ctx.external.registry.get(schema)?.id;
    if (!id)
      throw new Error("Schema is missing an `id` property");
    result.$id = ctx.external.uri(id);
  }
  assignProps(result, root.defId ? root.schema : root.def ?? root.schema);
  const rootMetaId = ctx.metadataRegistry.get(schema)?.id;
  if (rootMetaId !== undefined && result.id === rootMetaId)
    delete result.id;
  const defs = ctx.external?.defs ?? {};
  if (!ctx.external || ctx.sharedEmitDoneFor !== ctx.external) {
    for (const entry of ctx.seen.entries()) {
      const seen = entry[1];
      if (seen.def && seen.defId) {
        if (seen.def.id === seen.defId)
          delete seen.def.id;
        assignProp(defs, seen.defId, seen.def);
      }
    }
  }
  if (ctx.external)
    ctx.sharedEmitDoneFor = ctx.external;
  if (ctx.external) {} else {
    if (Object.keys(defs).length > 0) {
      if (ctx.target === "draft-2020-12") {
        result.$defs = defs;
      } else {
        result.definitions = defs;
      }
    }
  }
  try {
    const finalized = JSON.parse(JSON.stringify(result));
    Object.defineProperty(finalized, "~standard", {
      value: {
        ...schema["~standard"],
        jsonSchema: {
          input: createStandardJSONSchemaMethod(schema, "input", ctx.processors),
          output: createStandardJSONSchemaMethod(schema, "output", ctx.processors)
        }
      },
      enumerable: false,
      writable: false
    });
    return finalized;
  } catch (_err) {
    throw new Error("Error converting schema to JSON.");
  }
}
function isTransforming(_schema, _ctx) {
  const ctx = _ctx ?? { seen: new Set };
  if (ctx.seen.has(_schema))
    return false;
  ctx.seen.add(_schema);
  const def = _schema._zod.def;
  if (def.type === "transform")
    return true;
  if (def.type === "array")
    return isTransforming(def.element, ctx);
  if (def.type === "set")
    return isTransforming(def.valueType, ctx);
  if (def.type === "lazy")
    return isTransforming(def.getter(), ctx);
  if (def.type === "promise" || def.type === "optional" || def.type === "nonoptional" || def.type === "nullable" || def.type === "readonly" || def.type === "default" || def.type === "prefault" || def.type === "catch") {
    return isTransforming(def.innerType, ctx);
  }
  if (def.type === "intersection") {
    return isTransforming(def.left, ctx) || isTransforming(def.right, ctx);
  }
  if (def.type === "record" || def.type === "map") {
    return isTransforming(def.keyType, ctx) || isTransforming(def.valueType, ctx);
  }
  if (def.type === "pipe") {
    if (_schema._zod.traits.has("$ZodCodec"))
      return true;
    return isTransforming(def.in, ctx) || isTransforming(def.out, ctx);
  }
  if (def.type === "object") {
    for (const key in def.shape) {
      if (isTransforming(def.shape[key], ctx))
        return true;
    }
    return false;
  }
  if (def.type === "union") {
    for (const option of def.options) {
      if (isTransforming(option, ctx))
        return true;
    }
    return false;
  }
  if (def.type === "tuple") {
    for (const item of def.items) {
      if (isTransforming(item, ctx))
        return true;
    }
    if (def.rest && isTransforming(def.rest, ctx))
      return true;
    return false;
  }
  return false;
}
var createToJSONSchemaMethod = (schema, processors = {}) => (params) => {
  const ctx = initializeContext({ ...params, processors });
  processSchema(schema, ctx);
  extractDefs(ctx, schema);
  return finalize(ctx, schema);
};
var createStandardJSONSchemaMethod = (schema, io, processors = {}) => (params) => {
  const { libraryOptions, target } = params ?? {};
  const ctx = initializeContext({ ...libraryOptions ?? {}, target, io, processors });
  processSchema(schema, ctx);
  extractDefs(ctx, schema);
  return finalize(ctx, schema);
};
var narrowMin = (agg, key, value) => {
  if (agg[key] === undefined || value > agg[key])
    agg[key] = value;
};
var narrowMax = (agg, key, value) => {
  if (agg[key] === undefined || value < agg[key])
    agg[key] = value;
};
var narrowBoth = (agg, value) => {
  narrowMin(agg, "minimum", value);
  narrowMax(agg, "maximum", value);
};
var addDivisor = (agg, value) => {
  agg.multipleOf ?? (agg.multipleOf = []);
  if (!agg.multipleOf.includes(value))
    agg.multipleOf.push(value);
};
var addPattern = (agg, pattern) => {
  agg.patterns ?? (agg.patterns = new Set);
  agg.patterns.add(pattern);
};
var intersectMime = (agg, mime) => {
  agg.mime = agg.mime ? agg.mime.filter((m) => mime.includes(m)) : [...mime];
};
var setFormat = (agg, format) => {
  agg.format = format;
  if (format.includes("int"))
    agg.isInt = true;
};
var minContributor = (agg, def) => narrowMin(agg, "minimum", def.minimum);
var maxContributor = (agg, def) => narrowMax(agg, "maximum", def.maximum);
var formatContributor = (ranges) => (agg, def) => {
  setFormat(agg, def.format);
  const [minimum, maximum] = ranges[def.format];
  narrowMin(agg, "minimum", minimum);
  narrowMax(agg, "maximum", maximum);
};
var contributors = {
  greater_than: (agg, def) => narrowMin(agg, def.inclusive ? "minimum" : "exclusiveMinimum", def.value),
  less_than: (agg, def) => narrowMax(agg, def.inclusive ? "maximum" : "exclusiveMaximum", def.value),
  multiple_of: (agg, def) => addDivisor(agg, def.value),
  number_format: formatContributor(NUMBER_FORMAT_RANGES),
  bigint_format: formatContributor(BIGINT_FORMAT_RANGES),
  min_length: minContributor,
  max_length: maxContributor,
  length_equals: (agg, def) => narrowBoth(agg, def.length),
  min_size: minContributor,
  max_size: maxContributor,
  size_equals: (agg, def) => narrowBoth(agg, def.size),
  string_format: (agg, def) => {
    setFormat(agg, def.format);
    if (def.pattern)
      addPattern(agg, def.pattern);
    if (def.format === "base64" || def.format === "base64url")
      agg.contentEncoding = def.format;
    if (def.local || def.precision === -1)
      agg.laxFormat = true;
  },
  mime_type: (agg, def) => intersectMime(agg, def.mime)
};
function aggregateChecks(schema) {
  const agg = {};
  const def = schema._zod.def;
  const list = schema._zod.traits.has("$ZodCheck") ? [schema, ...def.checks ?? []] : def.checks ?? [];
  for (const ch of list)
    contributors[ch._zod.def.check]?.(agg, ch._zod.def);
  const bag = schema._zod.bag;
  if (bag.minimum !== undefined)
    narrowMin(agg, "minimum", bag.minimum);
  if (bag.exclusiveMinimum !== undefined)
    narrowMin(agg, "exclusiveMinimum", bag.exclusiveMinimum);
  if (bag.maximum !== undefined)
    narrowMax(agg, "maximum", bag.maximum);
  if (bag.exclusiveMaximum !== undefined)
    narrowMax(agg, "exclusiveMaximum", bag.exclusiveMaximum);
  if (bag.multipleOf !== undefined)
    addDivisor(agg, bag.multipleOf);
  if (bag.format !== undefined) {
    agg.format ?? (agg.format = bag.format);
    if (bag.format.includes("int"))
      agg.isInt = true;
  }
  if (bag.mime)
    intersectMime(agg, bag.mime);
  for (const pattern of bag.patterns ?? [])
    addPattern(agg, pattern);
  return agg;
}
var formatMap = {
  guid: "uuid",
  url: "uri",
  datetime: "date-time",
  json_string: "json-string",
  regex: ""
};
var exactPatterns = new Map([
  [base64Charset, base64],
  [base64urlCharset, base64url]
]);
var exactPattern = (p) => exactPatterns.get(p) ?? p;
var stringProcessor = (schema, ctx, _json, _params) => {
  const json = _json;
  json.type = "string";
  const { minimum, maximum, format, patterns, contentEncoding, laxFormat } = aggregateChecks(schema);
  if (typeof minimum === "number")
    json.minLength = minimum;
  if (typeof maximum === "number")
    json.maxLength = maximum;
  if (format) {
    json.format = formatMap[format] ?? format;
    if (json.format === "")
      delete json.format;
    if (format === "time" || laxFormat) {
      delete json.format;
    }
  }
  if (contentEncoding)
    json.contentEncoding = contentEncoding;
  if (patterns && patterns.size > 0) {
    const patternList = [...patterns].map(exactPattern);
    if (patternList.length === 1)
      json.pattern = patternList[0].source;
    else if (patternList.length > 1) {
      json.allOf = [
        ...patternList.map((regex) => ({
          ...ctx.target === "draft-07" || ctx.target === "draft-04" || ctx.target === "openapi-3.0" ? { type: "string" } : {},
          pattern: regex.source
        }))
      ];
    }
  }
};
var numberProcessor = (schema, ctx, _json, params) => {
  const json = _json;
  const { minimum, maximum, multipleOf, exclusiveMaximum, exclusiveMinimum, isInt } = aggregateChecks(schema);
  json.type = isInt ? "integer" : "number";
  const exMin = typeof exclusiveMinimum === "number" && exclusiveMinimum >= (minimum ?? Number.NEGATIVE_INFINITY);
  const exMax = typeof exclusiveMaximum === "number" && exclusiveMaximum <= (maximum ?? Number.POSITIVE_INFINITY);
  const legacy = ctx.target === "draft-04" || ctx.target === "openapi-3.0";
  if (exMin) {
    if (legacy) {
      json.minimum = exclusiveMinimum;
      json.exclusiveMinimum = true;
    } else {
      json.exclusiveMinimum = exclusiveMinimum;
    }
  } else if (typeof minimum === "number") {
    json.minimum = minimum;
  }
  if (exMax) {
    if (legacy) {
      json.maximum = exclusiveMaximum;
      json.exclusiveMaximum = true;
    } else {
      json.exclusiveMaximum = exclusiveMaximum;
    }
  } else if (typeof maximum === "number") {
    json.maximum = maximum;
  }
  if (multipleOf) {
    const divisors = new Set;
    for (const divisor of multipleOf) {
      if (Number.isFinite(divisor) && divisor !== 0)
        divisors.add(Math.abs(divisor));
      else
        handleUnrepresentable(schema, ctx, json, params, `A multipleOf divisor of ${divisor} cannot be represented in JSON Schema`);
    }
    const [first, ...rest] = divisors;
    if (first !== undefined)
      json.multipleOf = first;
    if (rest.length)
      json.allOf = [...json.allOf ?? [], ...rest.map((m) => ({ multipleOf: m }))];
  }
};
var booleanProcessor = (_schema, _ctx, json, _params) => {
  json.type = "boolean";
};
var neverProcessor = (_schema, _ctx, json, _params) => {
  json.not = {};
};
var unknownProcessor = (_schema, _ctx, _json, _params) => {};
var enumProcessor = (schema, _ctx, json, _params) => {
  const def = schema._zod.def;
  const values = getEnumValues(def.entries);
  if (values.length === 0) {
    json.not = {};
    return;
  }
  if (values.every((v) => typeof v === "number"))
    json.type = "number";
  if (values.every((v) => typeof v === "string"))
    json.type = "string";
  json.enum = values;
};
var literalProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  if (def.values.length === 0) {
    json.not = {};
    return;
  }
  const vals = [];
  for (const val of def.values) {
    if (val === undefined) {
      if (handleUnrepresentable(schema, ctx, json, params, "Literal `undefined` cannot be represented in JSON Schema"))
        return;
    } else if (typeof val === "bigint") {
      if (handleUnrepresentable(schema, ctx, json, params, "BigInt literals cannot be represented in JSON Schema"))
        return;
      vals.push(Number(val));
    } else {
      vals.push(val);
    }
  }
  if (vals.length === 0) {} else if (vals.length === 1) {
    const val = vals[0];
    json.type = val === null ? "null" : typeof val;
    if (ctx.target === "draft-04" || ctx.target === "openapi-3.0") {
      json.enum = [val];
    } else {
      json.const = val;
    }
  } else {
    if (vals.every((v) => typeof v === "number"))
      json.type = "number";
    if (vals.every((v) => typeof v === "string"))
      json.type = "string";
    if (vals.every((v) => typeof v === "boolean"))
      json.type = "boolean";
    if (vals.every((v) => v === null))
      json.type = "null";
    json.enum = vals;
  }
};
var customProcessor = (schema, ctx, json, params) => {
  handleUnrepresentable(schema, ctx, json, params, "Custom types cannot be represented in JSON Schema");
};
var transformProcessor = (schema, ctx, json, params) => {
  handleUnrepresentable(schema, ctx, json, params, "Transforms cannot be represented in JSON Schema");
};
var arrayProcessor = (schema, ctx, _json, params) => {
  const json = _json;
  const def = schema._zod.def;
  const { minimum, maximum } = aggregateChecks(schema);
  if (typeof minimum === "number")
    json.minItems = minimum;
  if (typeof maximum === "number")
    json.maxItems = maximum;
  json.type = "array";
  json.items = processSchema(def.element, ctx, {
    ...params,
    path: [...params.path, "items"]
  });
};
function inputOptin(schema) {
  const def = schema._zod.def;
  if (def.type === "pipe" && def.in._zod.traits.has("$ZodTransform")) {
    return inputOptin(def.out);
  }
  if (def.type === "catch") {
    return inputOptin(def.innerType);
  }
  return schema._zod.optin;
}
var objectProcessor = (schema, ctx, _json, params) => {
  const json = _json;
  const def = schema._zod.def;
  const shape = def.shape;
  const symbolKeys = Object.getOwnPropertySymbols(shape);
  if (symbolKeys.length && handleUnrepresentable(schema, ctx, json, params, "Symbol keys cannot be represented in JSON Schema")) {
    return;
  }
  json.type = "object";
  json.properties = {};
  for (const key in shape) {
    assignProp(json.properties, key, processSchema(shape[key], ctx, {
      ...params,
      path: [...params.path, "properties", key]
    }));
  }
  const requiredKeys = [];
  for (const key of Object.keys(shape)) {
    const field = def.shape[key];
    if (ctx.io === "input" ? inputOptin(field) === undefined : field._zod.optout === undefined) {
      requiredKeys.push(key);
    }
  }
  if (requiredKeys.length > 0) {
    json.required = requiredKeys;
  }
  if (def.catchall?._zod.def.type === "never") {
    json.additionalProperties = false;
  } else if (!def.catchall) {
    if (ctx.io === "output")
      json.additionalProperties = false;
  } else if (def.catchall) {
    json.additionalProperties = processSchema(def.catchall, ctx, {
      ...params,
      path: [...params.path, "additionalProperties"]
    });
  }
};
var unionProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  const isExclusive = def.inclusive === false;
  const options = def.options.map((x, i) => processSchema(x, ctx, {
    ...params,
    path: [...params.path, isExclusive ? "oneOf" : "anyOf", i]
  }));
  if (isExclusive) {
    json.oneOf = options;
  } else {
    json.anyOf = options;
  }
};
var intersectionProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  const a = processSchema(def.left, ctx, {
    ...params,
    path: [...params.path, "allOf", 0]
  });
  const b = processSchema(def.right, ctx, {
    ...params,
    path: [...params.path, "allOf", 1]
  });
  const isSimpleIntersection = (val) => ("allOf" in val) && Object.keys(val).length === 1;
  const allOf = [
    ...isSimpleIntersection(a) ? a.allOf : [a],
    ...isSimpleIntersection(b) ? b.allOf : [b]
  ];
  json.allOf = allOf;
  ctx.intersections.push(allOf);
};
function stringifyKeyNames(bySchema, json, visited) {
  if (json.$ref) {
    if (visited.has(json))
      return json;
    visited.add(json);
    const def = bySchema.get(json)?.def;
    if (!def)
      return json;
    const inlined = stringifyKeyNames(bySchema, def, visited);
    return inlined === def ? json : inlined;
  }
  for (const keyword of ["anyOf", "oneOf"]) {
    const branches = json[keyword];
    if (!Array.isArray(branches))
      continue;
    const mapped = branches.map((branch) => stringifyKeyNames(bySchema, branch, visited));
    if (mapped.some((branch, i) => branch !== branches[i]))
      json = { ...json, [keyword]: mapped };
  }
  const types = Array.isArray(json.type) ? json.type : [json.type];
  const numericType = !types.includes("string") && types.some((t) => t === "number" || t === "integer");
  const values = json.enum ?? (json.const !== undefined ? [json.const] : undefined);
  if (!numericType && !values?.some((v) => typeof v === "number"))
    return json;
  const { minimum, maximum, exclusiveMinimum, exclusiveMaximum, multipleOf, format, id, ...rest } = json;
  if (rest.enum)
    rest.enum = rest.enum.map((v) => typeof v === "number" ? String(v) : v);
  else if (typeof rest.const === "number")
    rest.const = String(rest.const);
  if (!numericType)
    return rest;
  rest.type = "string";
  if (!values)
    rest.pattern = (types.includes("number") ? number : integer).source;
  return rest;
}
var pendingRecords = new WeakMap;
function rewriteKeyNames(ctx) {
  const bySchema = new Map;
  for (const entry of ctx.seen.values()) {
    if (entry.def && !bySchema.has(entry.schema))
      bySchema.set(entry.schema, entry);
  }
  const rewrites = new Map;
  for (const record of pendingRecords.get(ctx) ?? []) {
    const seen = ctx.seen.get(record);
    const names = (seen?.def ?? seen?.schema)?.propertyNames;
    if (!names || names === true || rewrites.has(names))
      continue;
    const rewritten = stringifyKeyNames(bySchema, names, new Set);
    if (rewritten !== names)
      rewrites.set(names, rewritten);
  }
  if (!rewrites.size)
    return;
  for (const entry of ctx.seen.values()) {
    for (const carrier of [entry.schema, entry.def]) {
      const rewritten = carrier && rewrites.get(carrier.propertyNames);
      if (rewritten)
        carrier.propertyNames = rewritten;
    }
  }
}
var recordProcessor = (schema, ctx, _json, params) => {
  const json = _json;
  const def = schema._zod.def;
  json.type = "object";
  const keyType = def.keyType;
  const patterns = aggregateChecks(keyType).patterns;
  if (def.mode === "loose" && patterns && patterns.size > 0) {
    const valueSchema = processSchema(def.valueType, ctx, {
      ...params,
      path: [...params.path, "patternProperties", "*"]
    });
    json.patternProperties = {};
    for (const pattern of patterns) {
      assignProp(json.patternProperties, exactPattern(pattern).source, valueSchema);
    }
  } else {
    if (ctx.target === "draft-07" || ctx.target === "draft-2020-12") {
      json.propertyNames = processSchema(def.keyType, ctx, {
        ...params,
        path: [...params.path, "propertyNames"]
      });
      let pending = pendingRecords.get(ctx);
      if (!pending) {
        pending = [];
        pendingRecords.set(ctx, pending);
        ctx.deferred.push(() => rewriteKeyNames(ctx));
      }
      pending.push(schema);
    }
    json.additionalProperties = processSchema(def.valueType, ctx, {
      ...params,
      path: [...params.path, "additionalProperties"]
    });
  }
  const keyValues = keyType._zod.values;
  const omittableOnInput = ctx.io === "input" && inputOptin(def.valueType) !== undefined;
  if (keyValues && !def.partial && !omittableOnInput) {
    const validKeyValues = [...keyValues].filter((v) => typeof v === "string" || typeof v === "number");
    if (validKeyValues.length > 0) {
      json.required = validKeyValues.map(String);
    }
  }
};
var nullableProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  const inner = processSchema(def.innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  if (ctx.target === "openapi-3.0") {
    seen.ref = def.innerType;
    json.nullable = true;
  } else {
    json.anyOf = [inner, { type: "null" }];
  }
};
var nonoptionalProcessor = (schema, ctx, _json, params) => {
  const def = schema._zod.def;
  processSchema(def.innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  seen.ref = def.innerType;
};
var UNREPRESENTABLE_DEFAULT = Symbol();
function serializeDefaultValue(value, schema, ctx, json, params) {
  let unrepresentable = false;
  const serialized = JSON.stringify(value, (_, val) => {
    if (typeof val !== "bigint")
      return val;
    unrepresentable = true;
    return null;
  });
  if (!unrepresentable)
    return JSON.parse(serialized);
  handleUnrepresentable(schema, ctx, json, params, "BigInt defaults cannot be represented in JSON Schema");
  return UNREPRESENTABLE_DEFAULT;
}
var defaultProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  processSchema(def.innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  seen.ref = def.innerType;
  const value = serializeDefaultValue(def.defaultValue, schema, ctx, json, params);
  if (value !== UNREPRESENTABLE_DEFAULT)
    json.default = value;
};
var prefaultProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  processSchema(def.innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  seen.ref = def.innerType;
  if (ctx.io !== "input")
    return;
  const value = serializeDefaultValue(def.defaultValue, schema, ctx, json, params);
  if (value !== UNREPRESENTABLE_DEFAULT)
    json._prefault = value;
};
var catchProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  processSchema(def.innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  seen.ref = def.innerType;
  let catchValue;
  try {
    catchValue = def.catchValue(undefined);
  } catch {
    handleUnrepresentable(schema, ctx, json, params, "Dynamic catch values are not supported in JSON Schema");
    return;
  }
  json.default = catchValue;
};
var pipeProcessor = (schema, ctx, _json, params) => {
  const def = schema._zod.def;
  const inIsTransform = def.in._zod.traits.has("$ZodTransform");
  const innerType = ctx.io === "input" ? inIsTransform ? def.out : def.in : def.out;
  processSchema(innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  seen.ref = innerType;
};
var readonlyProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  processSchema(def.innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  seen.ref = def.innerType;
  json.readOnly = true;
};
var optionalProcessor = (schema, ctx, _json, params) => {
  const def = schema._zod.def;
  processSchema(def.innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  seen.ref = def.innerType;
};
var _installedErrorProtos = /* @__PURE__ */ new WeakSet([Object.prototype, Error.prototype]);
function _lazyMethod(proto, key, make) {
  Object.defineProperty(proto, key, {
    configurable: true,
    enumerable: false,
    get() {
      const value = make(this);
      Object.defineProperty(this, key, { value, configurable: true, writable: true });
      return value;
    },
    set(value) {
      Object.defineProperty(this, key, { value, configurable: true, writable: true });
    }
  });
}
var initializer2 = (inst, issues) => {
  $ZodError.init(inst, issues);
  inst.name = "ZodError";
  const proto = Object.getPrototypeOf(inst);
  if (_installedErrorProtos.has(proto))
    return;
  _installedErrorProtos.add(proto);
  _lazyMethod(proto, "format", (self) => (mapper) => formatError(self, mapper));
  _lazyMethod(proto, "flatten", (self) => (mapper) => flattenError(self, mapper));
  _lazyMethod(proto, "addIssue", (self) => (issue) => {
    self.issues.push(issue);
    self.message = JSON.stringify(self.issues, jsonStringifyReplacer, 2);
  });
  _lazyMethod(proto, "addIssues", (self) => (issues) => {
    self.issues.push(...issues);
    self.message = JSON.stringify(self.issues, jsonStringifyReplacer, 2);
  });
  Object.defineProperty(proto, "isEmpty", {
    configurable: true,
    enumerable: false,
    get() {
      return this.issues.length === 0;
    }
  });
};
var ZodRealError = /* @__PURE__ */ $constructor("ZodError", initializer2, undefined, {
  Parent: Error
});

var parse2 = /* @__PURE__ */ _parse(ZodRealError);
var parseAsync = /* @__PURE__ */ _parseAsync(ZodRealError);
var safeParse = /* @__PURE__ */ _safeParse(ZodRealError);
var safeParseAsync = /* @__PURE__ */ _safeParseAsync(ZodRealError);
var encode = /* @__PURE__ */ _encode(ZodRealError);
var decode = /* @__PURE__ */ _decode(ZodRealError);
var encodeAsync = /* @__PURE__ */ _encodeAsync(ZodRealError);
var decodeAsync = /* @__PURE__ */ _decodeAsync(ZodRealError);
var safeEncode = /* @__PURE__ */ _safeEncode(ZodRealError);
var safeDecode = /* @__PURE__ */ _safeDecode(ZodRealError);
var safeEncodeAsync = /* @__PURE__ */ _safeEncodeAsync(ZodRealError);
var safeDecodeAsync = /* @__PURE__ */ _safeDecodeAsync(ZodRealError);

function _ensureDefaultLocale() {
  if (!globalConfig.localeError)
    config(en_default());
}
function _ensureDefaultMemoizer() {
  if (!globalConfig.memoizer)
    config({ memoizer: memoizer() });
}
var ZodType = /* @__PURE__ */ $constructor("ZodType", (inst, def) => {
  _ensureDefaultLocale();
  $ZodType.init(inst, def);
  inst.def = def;
  inst.type = def.type;
  return inst;
}, {
  check(...chks) {
    const def = this.def;
    return this.clone(mergeDefs(def, {
      checks: [
        ...def.checks ?? [],
        ...chks.map((ch) => typeof ch === "function" ? { _zod: { check: ch, def: { check: "custom" }, onattach: [] } } : ch)
      ]
    }), { parent: true });
  },
  with(...chks) {
    return this.check(...chks);
  },
  clone(def, params) {
    return clone(this, def, params);
  },
  brand() {
    return this;
  },
  register(reg, meta) {
    reg.add(this, meta);
    return this;
  },
  refine(check, params) {
    return this.check(refine(check, params));
  },
  superRefine(refinement, params) {
    return this.check(superRefine(refinement, params));
  },
  overwrite(fn) {
    return this.check(_overwrite(fn));
  },
  optional() {
    return optional(this);
  },
  exactOptional() {
    return exactOptional(this);
  },
  nullable() {
    return nullable(this);
  },
  nullish() {
    return optional(nullable(this));
  },
  nonoptional(params) {
    return nonoptional(this, params);
  },
  array() {
    return array(this);
  },
  or(arg) {
    return union([this, arg]);
  },
  and(arg) {
    return intersection(this, arg);
  },
  transform(tx) {
    return pipe(this, transform(tx));
  },
  default(d) {
    return _default(this, d);
  },
  prefault(d) {
    return prefault(this, d);
  },
  catch(params) {
    return _catch(this, params);
  },
  pipe(target) {
    return pipe(this, target);
  },
  readonly() {
    return readonly(this);
  },
  describe(description) {
    const cl = this.clone();
    globalRegistry.add(cl, { description });
    return cl;
  },
  meta(...args) {
    if (args.length === 0)
      return globalRegistry.get(this);
    const cl = this.clone();
    globalRegistry.add(cl, args[0]);
    return cl;
  },
  isOptional() {
    return this.safeParse(undefined).success;
  },
  isNullable() {
    return this.safeParse(null).success;
  },
  apply(fn, ...args) {
    return args.length === 0 ? fn(this) : fn(this, ...args);
  },
  get "~standard"() {
    return hide(this, "~standard", {
      ...standardProps(this),
      jsonSchema: {
        input: createStandardJSONSchemaMethod(this, "input"),
        output: createStandardJSONSchemaMethod(this, "output")
      }
    });
  },
  set "~standard"(value) {
    own(this, "~standard", value);
  },
  parse: function _parse(data, params) {
    return parse2(this, data, params, { callee: _parse });
  },
  parseAsync: async function _parseAsync(data, params) {
    return await parseAsync(this, data, params, { callee: _parseAsync });
  },
  safeParse(data, params) {
    return safeParse(this, data, params);
  },
  async safeParseAsync(data, params) {
    return safeParseAsync(this, data, params);
  },
  get spa() {
    return this?.safeParseAsync;
  },
  set spa(value) {
    own(this, "spa", value);
  },
  validate(data, params) {
    return validate(this, data, params);
  },
  validateAsync(data, params) {
    return validateAsync(this, data, params);
  },
  encode: function _encode(data, params) {
    return encode(this, data, params, { callee: _encode });
  },
  decode: function _decode(data, params) {
    return decode(this, data, params, { callee: _decode });
  },
  encodeAsync: async function _encodeAsync(data, params) {
    return await encodeAsync(this, data, params, { callee: _encodeAsync });
  },
  decodeAsync: async function _decodeAsync(data, params) {
    return await decodeAsync(this, data, params, { callee: _decodeAsync });
  },
  safeEncode(data, params) {
    return safeEncode(this, data, params);
  },
  safeDecode(data, params) {
    return safeDecode(this, data, params);
  },
  async safeEncodeAsync(data, params) {
    return safeEncodeAsync(this, data, params);
  },
  async safeDecodeAsync(data, params) {
    return safeDecodeAsync(this, data, params);
  },
  toJSONSchema(params) {
    return createToJSONSchemaMethod(this, {})(params);
  },
  get description() {
    return globalRegistry.get(this)?.description;
  },
  get _def() {
    return this._zod.def;
  }
});
var _ZodString = /* @__PURE__ */ $constructor("_ZodString", (inst, def) => {
  $ZodString.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => stringProcessor(inst, ctx, json, params);
}, /* @__PURE__ */ derived({
  format: (inst) => aggregateChecks(inst).format ?? null,
  minLength: (inst) => aggregateChecks(inst).minimum ?? null,
  maxLength: (inst) => aggregateChecks(inst).maximum ?? null
}, {
  regex(...args) {
    return this.check(_regex(...args));
  },
  includes(...args) {
    return this.check(_includes(...args));
  },
  startsWith(...args) {
    return this.check(_startsWith(...args));
  },
  endsWith(...args) {
    return this.check(_endsWith(...args));
  },
  min(...args) {
    return this.check(_minLength(...args));
  },
  max(...args) {
    return this.check(_maxLength(...args));
  },
  length(...args) {
    return this.check(_length(...args));
  },
  nonempty(...args) {
    return this.check(_minLength(1, ...args));
  },
  lowercase(params) {
    return this.check(_lowercase(params));
  },
  uppercase(params) {
    return this.check(_uppercase(params));
  },
  trim() {
    return this.check(_trim());
  },
  normalize(...args) {
    return this.check(_normalize(...args));
  },
  toLowerCase() {
    return this.check(_toLowerCase());
  },
  toUpperCase() {
    return this.check(_toUpperCase());
  },
  slugify() {
    return this.check(_slugify());
  }
}));
var ZodString = /* @__PURE__ */ $constructor("ZodString", (inst, def) => {
  $ZodString.init(inst, def);
  _ZodString.init(inst, def);
}, {
  email(params) {
    return this.check(_email(ZodEmail, params));
  },
  url(params) {
    return this.check(_url(ZodURL, params));
  },
  jwt(params) {
    return this.check(_jwt(ZodJWT, params));
  },
  emoji(params) {
    return this.check(_emoji2(ZodEmoji, params));
  },
  guid(params) {
    return this.check(_guid(ZodGUID, params));
  },
  uuid(params) {
    return this.check(_uuid(ZodUUID, params));
  },
  uuidv4(params) {
    return this.check(_uuidv4(ZodUUID, params));
  },
  uuidv6(params) {
    return this.check(_uuidv6(ZodUUID, params));
  },
  uuidv7(params) {
    return this.check(_uuidv7(ZodUUID, params));
  },
  nanoid(params) {
    return this.check(_nanoid(ZodNanoID, params));
  },
  cuid(params) {
    return this.check(_cuid(ZodCUID, params));
  },
  cuid2(params) {
    return this.check(_cuid2(ZodCUID2, params));
  },
  ulid(params) {
    return this.check(_ulid(ZodULID, params));
  },
  base64(params) {
    return this.check(_base64(ZodBase64, params));
  },
  base64url(params) {
    return this.check(_base64url(ZodBase64URL, params));
  },
  xid(params) {
    return this.check(_xid(ZodXID, params));
  },
  ksuid(params) {
    return this.check(_ksuid(ZodKSUID, params));
  },
  ipv4(params) {
    return this.check(_ipv4(ZodIPv4, params));
  },
  ipv6(params) {
    return this.check(_ipv6(ZodIPv6, params));
  },
  cidrv4(params) {
    return this.check(_cidrv4(ZodCIDRv4, params));
  },
  cidrv6(params) {
    return this.check(_cidrv6(ZodCIDRv6, params));
  },
  e164(params) {
    return this.check(_e164(ZodE164, params));
  },
  datetime(params) {
    return this.check(_isoDateTime(ZodISODateTime, params));
  },
  date(params) {
    return this.check(_isoDate(ZodISODate, params));
  },
  time(params) {
    return this.check(_isoTime(ZodISOTime, params));
  },
  duration(params) {
    return this.check(_isoDuration(ZodISODuration, params));
  }
});
function string2(params) {
  return _string(ZodString, params);
}
var ZodStringFormat = /* @__PURE__ */ $constructor("ZodStringFormat", (inst, def) => {
  $ZodStringFormat.init(inst, def);
  _ZodString.init(inst, def);
});
var ZodISODateTime = /* @__PURE__ */ $constructor("ZodISODateTime", (inst, def) => {
  $ZodISODateTime.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodISODate = /* @__PURE__ */ $constructor("ZodISODate", (inst, def) => {
  $ZodISODate.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodISOTime = /* @__PURE__ */ $constructor("ZodISOTime", (inst, def) => {
  $ZodISOTime.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodISODuration = /* @__PURE__ */ $constructor("ZodISODuration", (inst, def) => {
  $ZodISODuration.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodEmail = /* @__PURE__ */ $constructor("ZodEmail", (inst, def) => {
  $ZodEmail.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodGUID = /* @__PURE__ */ $constructor("ZodGUID", (inst, def) => {
  $ZodGUID.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodUUID = /* @__PURE__ */ $constructor("ZodUUID", (inst, def) => {
  $ZodUUID.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodURL = /* @__PURE__ */ $constructor("ZodURL", (inst, def) => {
  $ZodURL.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodEmoji = /* @__PURE__ */ $constructor("ZodEmoji", (inst, def) => {
  $ZodEmoji.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodNanoID = /* @__PURE__ */ $constructor("ZodNanoID", (inst, def) => {
  $ZodNanoID.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodCUID = /* @__PURE__ */ $constructor("ZodCUID", (inst, def) => {
  $ZodCUID.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodCUID2 = /* @__PURE__ */ $constructor("ZodCUID2", (inst, def) => {
  $ZodCUID2.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodULID = /* @__PURE__ */ $constructor("ZodULID", (inst, def) => {
  $ZodULID.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodXID = /* @__PURE__ */ $constructor("ZodXID", (inst, def) => {
  $ZodXID.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodKSUID = /* @__PURE__ */ $constructor("ZodKSUID", (inst, def) => {
  $ZodKSUID.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodIPv4 = /* @__PURE__ */ $constructor("ZodIPv4", (inst, def) => {
  $ZodIPv4.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodIPv6 = /* @__PURE__ */ $constructor("ZodIPv6", (inst, def) => {
  $ZodIPv6.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodCIDRv4 = /* @__PURE__ */ $constructor("ZodCIDRv4", (inst, def) => {
  $ZodCIDRv4.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodCIDRv6 = /* @__PURE__ */ $constructor("ZodCIDRv6", (inst, def) => {
  $ZodCIDRv6.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodBase64 = /* @__PURE__ */ $constructor("ZodBase64", (inst, def) => {
  $ZodBase64.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodBase64URL = /* @__PURE__ */ $constructor("ZodBase64URL", (inst, def) => {
  $ZodBase64URL.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodE164 = /* @__PURE__ */ $constructor("ZodE164", (inst, def) => {
  $ZodE164.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodJWT = /* @__PURE__ */ $constructor("ZodJWT", (inst, def) => {
  $ZodJWT.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodNumber = /* @__PURE__ */ $constructor("ZodNumber", (inst, def) => {
  $ZodNumber.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => numberProcessor(inst, ctx, json, params);
  inst.isFinite = true;
}, /* @__PURE__ */ derived({
  minValue: (inst) => {
    const { minimum, exclusiveMinimum } = aggregateChecks(inst);
    return Math.max(minimum ?? Number.NEGATIVE_INFINITY, exclusiveMinimum ?? Number.NEGATIVE_INFINITY);
  },
  maxValue: (inst) => {
    const { maximum, exclusiveMaximum } = aggregateChecks(inst);
    return Math.min(maximum ?? Number.POSITIVE_INFINITY, exclusiveMaximum ?? Number.POSITIVE_INFINITY);
  },
  isInt: (inst) => {
    const { isInt, multipleOf } = aggregateChecks(inst);
    return !!isInt || !!multipleOf?.some(Number.isSafeInteger);
  },
  format: (inst) => aggregateChecks(inst).format ?? null
}, {
  gt(value, params) {
    return this.check(_gt(value, params));
  },
  gte(value, params) {
    return this.check(_gte(value, params));
  },
  min(value, params) {
    return this.check(_gte(value, params));
  },
  lt(value, params) {
    return this.check(_lt(value, params));
  },
  lte(value, params) {
    return this.check(_lte(value, params));
  },
  max(value, params) {
    return this.check(_lte(value, params));
  },
  int(params) {
    return this.check(int(params));
  },
  safe(params) {
    return this.check(int(params));
  },
  positive(params) {
    return this.check(_gt(0, params));
  },
  nonnegative(params) {
    return this.check(_gte(0, params));
  },
  negative(params) {
    return this.check(_lt(0, params));
  },
  nonpositive(params) {
    return this.check(_lte(0, params));
  },
  multipleOf(value, params) {
    return this.check(_multipleOf(value, params));
  },
  step(value, params) {
    return this.check(_multipleOf(value, params));
  },
  finite() {
    return this;
  }
}));
function number2(params) {
  return _number(ZodNumber, params);
}
var ZodNumberFormat = /* @__PURE__ */ $constructor("ZodNumberFormat", (inst, def) => {
  $ZodNumberFormat.init(inst, def);
  ZodNumber.init(inst, def);
});
function int(params) {
  return _int(ZodNumberFormat, params);
}
var ZodBoolean = /* @__PURE__ */ $constructor("ZodBoolean", (inst, def) => {
  $ZodBoolean.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => booleanProcessor(inst, ctx, json, params);
});
function boolean2(params) {
  return _boolean(ZodBoolean, params);
}
var ZodUnknown = /* @__PURE__ */ $constructor("ZodUnknown", (inst, def) => {
  $ZodUnknown.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => unknownProcessor(inst, ctx, json, params);
});
function unknown() {
  return _unknown(ZodUnknown);
}
var ZodNever = /* @__PURE__ */ $constructor("ZodNever", (inst, def) => {
  $ZodNever.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => neverProcessor(inst, ctx, json, params);
});
function never(params) {
  return _never(ZodNever, params);
}
var ZodArray = /* @__PURE__ */ $constructor("ZodArray", (inst, def) => {
  _ensureDefaultMemoizer();
  $ZodArray.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => arrayProcessor(inst, ctx, json, params);
  inst.element = def.element;
}, {
  min(n, params) {
    return this.check(_minLength(n, params));
  },
  nonempty(params) {
    return this.check(_minLength(1, params));
  },
  max(n, params) {
    return this.check(_maxLength(n, params));
  },
  length(n, params) {
    return this.check(_length(n, params));
  },
  unwrap() {
    return this.element;
  }
});
function array(element, params) {
  return _array(ZodArray, element, params);
}
var ZodObject = /* @__PURE__ */ $constructor("ZodObject", (inst, def) => {
  _ensureDefaultMemoizer();
  $ZodObjectJIT.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => objectProcessor(inst, ctx, json, params);
  installLazyProp(inst, "shape", (self) => self._zod.def.shape, false);
}, {
  keyof() {
    return _enum(Object.keys(this._zod.def.shape));
  },
  catchall(catchall) {
    return this.clone(mergeDefs(this._zod.def, { catchall }));
  },
  passthrough() {
    return this.clone(mergeDefs(this._zod.def, { catchall: unknown() }));
  },
  loose() {
    return this.clone(mergeDefs(this._zod.def, { catchall: unknown() }));
  },
  strict() {
    return this.clone(mergeDefs(this._zod.def, { catchall: never() }));
  },
  strip() {
    return this.clone(mergeDefs(this._zod.def, { catchall: undefined }));
  },
  extend(incoming) {
    return extend(this, incoming);
  },
  safeExtend(incoming) {
    return safeExtend(this, incoming);
  },
  merge(other) {
    return merge(this, other);
  },
  pick(mask) {
    return pick(this, mask);
  },
  omit(mask) {
    return omit(this, mask);
  },
  partial(...args) {
    return partial(ZodOptional, this, args[0]);
  },
  exactPartial(...args) {
    return partial(ZodExactOptional, this, args[0], "exactPartial");
  },
  required(...args) {
    return required(ZodNonOptional, this, args[0]);
  }
});
function object(shape, params) {
  const def = {
    type: "object",
    shape: shape ?? {},
    ...normalizeParams(params)
  };
  return new ZodObject(def);
}
var ZodUnion = /* @__PURE__ */ $constructor("ZodUnion", (inst, def) => {
  $ZodUnion.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => unionProcessor(inst, ctx, json, params);
  inst.options = def.options;
});
function union(options, params) {
  return new ZodUnion({
    type: "union",
    options,
    ...normalizeParams(params)
  });
}
var ZodIntersection = /* @__PURE__ */ $constructor("ZodIntersection", (inst, def) => {
  $ZodIntersection.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => intersectionProcessor(inst, ctx, json, params);
});
function intersection(left, right) {
  return new ZodIntersection({
    type: "intersection",
    left,
    right
  });
}
var ZodRecord = /* @__PURE__ */ $constructor("ZodRecord", (inst, def) => {
  _ensureDefaultMemoizer();
  $ZodRecord.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => recordProcessor(inst, ctx, json, params);
  inst.keyType = def.keyType;
  inst.valueType = def.valueType;
});
function record(keyType, valueType, params) {
  if (!valueType || !valueType._zod) {
    return new ZodRecord({
      type: "record",
      keyType: string2(),
      valueType: keyType,
      ...normalizeParams(valueType)
    });
  }
  return new ZodRecord({
    type: "record",
    keyType,
    valueType,
    ...normalizeParams(params)
  });
}
var ZodEnum = /* @__PURE__ */ $constructor("ZodEnum", (inst, def) => {
  $ZodEnum.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => enumProcessor(inst, ctx, json, params);
  inst.enum = def.entries;
  inst.options = [...inst._zod.values];
  const keys = new Set(Object.keys(def.entries));
  inst.extract = (values, params) => {
    const newEntries = {};
    for (const value of values) {
      if (keys.has(value)) {
        newEntries[value] = def.entries[value];
      } else
        throw new Error(`Key ${value} not found in enum`);
    }
    return new ZodEnum({
      ...def,
      checks: [],
      ...normalizeParams(params),
      entries: newEntries
    });
  };
  inst.exclude = (values, params) => {
    const newEntries = { ...def.entries };
    for (const value of values) {
      if (keys.has(value)) {
        delete newEntries[value];
      } else
        throw new Error(`Key ${value} not found in enum`);
    }
    return new ZodEnum({
      ...def,
      checks: [],
      ...normalizeParams(params),
      entries: newEntries
    });
  };
});
function _enum(values, params) {
  const entries = Array.isArray(values) ? Object.fromEntries(values.map((v) => [v, v])) : values;
  return new ZodEnum({
    type: "enum",
    entries,
    ...normalizeParams(params)
  });
}
var ZodLiteral = /* @__PURE__ */ $constructor("ZodLiteral", (inst, def) => {
  $ZodLiteral.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => literalProcessor(inst, ctx, json, params);
  inst.values = new Set(def.values);
  Object.defineProperty(inst, "value", {
    get() {
      if (def.values.length > 1) {
        throw new Error("This schema contains multiple valid literal values. Use `.values` instead.");
      }
      return def.values[0];
    }
  });
});
function literal(value, params) {
  return new ZodLiteral({
    type: "literal",
    values: Array.isArray(value) ? value : [value],
    ...normalizeParams(params)
  });
}
var ZodTransform = /* @__PURE__ */ $constructor("ZodTransform", (inst, def) => {
  _ensureDefaultMemoizer();
  $ZodTransform.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => transformProcessor(inst, ctx, json, params);
  inst._zod.parse = (payload, _ctx) => {
    if (_ctx.direction === "backward") {
      throw new $ZodEncodeError(inst.constructor.name);
    }
    payload.addIssue = (issue2) => {
      if (typeof issue2 === "string") {
        payload.issues.push(issue(issue2, payload.value, def));
      } else {
        const _issue = issue2;
        if (_issue.fatal)
          _issue.continue = false;
        _issue.code ?? (_issue.code = "custom");
        if (!("input" in _issue))
          _issue.input = payload.value;
        _issue.inst ?? (_issue.inst = inst);
        payload.issues.push(issue(_issue));
      }
    };
    const output = def.transform(payload.value, payload);
    if (output instanceof Promise) {
      return output.then((output) => {
        payload.value = output;
        return payload;
      });
    }
    payload.value = output;
    return payload;
  };
});
function transform(fn) {
  return new ZodTransform({
    type: "transform",
    transform: fn
  });
}
var ZodOptional = /* @__PURE__ */ $constructor("ZodOptional", (inst, def) => {
  $ZodOptional.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => optionalProcessor(inst, ctx, json, params);
  inst.unwrap = () => inst._zod.def.innerType;
});
function optional(innerType) {
  return new ZodOptional({
    type: "optional",
    innerType
  });
}
var ZodExactOptional = /* @__PURE__ */ $constructor("ZodExactOptional", (inst, def) => {
  $ZodExactOptional.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => optionalProcessor(inst, ctx, json, params);
  inst.unwrap = () => inst._zod.def.innerType;
});
function exactOptional(innerType) {
  return new ZodExactOptional({
    type: "optional",
    innerType
  });
}
var ZodNullable = /* @__PURE__ */ $constructor("ZodNullable", (inst, def) => {
  $ZodNullable.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => nullableProcessor(inst, ctx, json, params);
  inst.unwrap = () => inst._zod.def.innerType;
});
function nullable(innerType) {
  return new ZodNullable({
    type: "nullable",
    innerType
  });
}
var ZodDefault = /* @__PURE__ */ $constructor("ZodDefault", (inst, def) => {
  $ZodDefault.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => defaultProcessor(inst, ctx, json, params);
  inst.unwrap = () => inst._zod.def.innerType;
  inst.removeDefault = inst.unwrap;
});
function _default(innerType, defaultValue) {
  return new ZodDefault({
    type: "default",
    innerType,
    get defaultValue() {
      return typeof defaultValue === "function" ? defaultValue() : shallowClone(defaultValue);
    }
  });
}
var ZodPrefault = /* @__PURE__ */ $constructor("ZodPrefault", (inst, def) => {
  $ZodPrefault.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => prefaultProcessor(inst, ctx, json, params);
  inst.unwrap = () => inst._zod.def.innerType;
});
function prefault(innerType, defaultValue) {
  return new ZodPrefault({
    type: "prefault",
    innerType,
    get defaultValue() {
      return typeof defaultValue === "function" ? defaultValue() : shallowClone(defaultValue);
    }
  });
}
var ZodNonOptional = /* @__PURE__ */ $constructor("ZodNonOptional", (inst, def) => {
  $ZodNonOptional.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => nonoptionalProcessor(inst, ctx, json, params);
  inst.unwrap = () => inst._zod.def.innerType;
});
function nonoptional(innerType, params) {
  return new ZodNonOptional({
    type: "nonoptional",
    innerType,
    ...normalizeParams(params)
  });
}
var ZodCatch = /* @__PURE__ */ $constructor("ZodCatch", (inst, def) => {
  $ZodCatch.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => catchProcessor(inst, ctx, json, params);
  inst.unwrap = () => inst._zod.def.innerType;
  inst.removeCatch = inst.unwrap;
});
function _catch(innerType, catchValue) {
  return new ZodCatch({
    type: "catch",
    innerType,
    catchValue: typeof catchValue === "function" ? catchValue : constantCatch(catchValue)
  });
}
var ZodPipe = /* @__PURE__ */ $constructor("ZodPipe", (inst, def) => {
  $ZodPipe.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => pipeProcessor(inst, ctx, json, params);
  inst.in = def.in;
  inst.out = def.out;
});
function pipe(in_, out) {
  return new ZodPipe({
    type: "pipe",
    in: in_,
    out
  });
}
var ZodReadonly = /* @__PURE__ */ $constructor("ZodReadonly", (inst, def) => {
  $ZodReadonly.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => readonlyProcessor(inst, ctx, json, params);
  inst.unwrap = () => inst._zod.def.innerType;
});
function readonly(innerType) {
  return new ZodReadonly({
    type: "readonly",
    innerType
  });
}
var ZodCustom = /* @__PURE__ */ $constructor("ZodCustom", (inst, def) => {
  $ZodCustom.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => customProcessor(inst, ctx, json, params);
});
function refine(fn, _params = {}) {
  return _refine(ZodCustom, fn, _params);
}
function superRefine(fn, params) {
  return _superRefine(fn, params);
}
function datetime2(params) {
  return _isoDateTime(ZodISODateTime, params);
}
function date2(params) {
  return _isoDate(ZodISODate, params);
}
function time2(params) {
  return _isoTime(ZodISOTime, params);
}
function duration2(params) {
  return _isoDuration(ZodISODuration, params);
}
var ARTIFACT_COMMENTS_READ_TOOL = "artifact_comments_read";
var ARTIFACT_COMMENT_REPLY_TOOL = "artifact_comment_reply";
var ARTIFACT_COMMENT_RESOLVE_TOOL = "artifact_comment_resolve";
var ARTIFACT_COMMENT_TOOL = "openbot_artifact_comment";
var ARTIFACT_COMMENT_TOOL_REF = `artifacts/${ARTIFACT_COMMENT_TOOL}`;
var ARTIFACT_COMMENT_ACTIONS = ["start", "delete", "reopen"];
var commentArtifactId = string2().trim().min(1).max(200).describe("The artifact's id.");
var artifactCommentParameters = object({
  action: _enum(ARTIFACT_COMMENT_ACTIONS).describe("start: leave a new comment on the artifact, shown as yours for the person. delete: delete one of the person's own comments (deleting a thread's only comment deletes the thread). reopen: open a resolved thread again."),
  artifact_id: commentArtifactId,
  body: string2().trim().min(1).max(4000).optional().describe("start only: the comment, as Markdown, in the person's words."),
  quote: string2().trim().min(1).max(1000).optional().describe("start only: the exact words in the artifact the comment is about, copied character for character. Leave it out for a comment on the whole artifact."),
  thread_id: string2().trim().min(1).max(200).optional().describe("delete and reopen: the thread's id, from artifact_comments_read."),
  comment_id: string2().trim().min(1).max(200).optional().describe("delete only: the comment's id, from artifact_comments_read. Only a comment marked canDelete can be.")
}).strict();
var ARTIFACT_COMMENT_TOOL_DESCRIPTIONS = {
  [ARTIFACT_COMMENTS_READ_TOOL]: [
    "Read the comment threads people left on an artifact: each thread's comments, the version it was",
    "left on, the text or element it points at, whether it is resolved, and whether it was sent to you.",
    "Pass thread_id to read one thread. Open threads only unless status says otherwise."
  ].join(" "),
  [ARTIFACT_COMMENT_REPLY_TOOL]: [
    "Reply in a comment thread on an artifact that a person sent to you. Your reply shows as yours, on",
    "behalf of the person who sent it. Make the change they asked for first (artifact_edit and the other",
    "artifact tools), then reply saying what you changed, in a sentence or two. Only threads sent to you",
    "accept a reply."
  ].join(" "),
  [ARTIFACT_COMMENT_RESOLVE_TOOL]: [
    "Resolve a comment thread on an artifact that a person sent to you, once what it asked for is done",
    "or needs nothing. Reply first, so they see what you did. Never resolve a thread to tidy up feedback",
    "you did not act on."
  ].join(" "),
  [ARTIFACT_COMMENT_TOOL]: [
    "Comment on an artifact for the person you work for, as its comments panel does: start a new thread",
    "(it shows as yours, for them), delete one of their own comments, or reopen a resolved thread. Use it",
    "only when the person asks. Read the threads with artifact_comments_read first for a thread's or a",
    "comment's id. OpenBot asks the person before anything changes, and a delete asks every time, so don't",
    "ask them first. To answer a thread somebody sent you, use artifact_comment_reply."
  ].join(" ")
};
function artifactCommentAsk(args, target) {
  const action = args && typeof args === "object" ? args.action : undefined;
  const artifact = target && typeof target === "object" ? target.artifact : undefined;
  const title = typeof artifact?.title === "string" && artifact.title.trim() ? `“${artifact.title.trim()}”` : "an artifact";
  switch (action) {
    case "start":
      return `comment on ${title}`;
    case "delete":
      return `delete your comment on ${title}`;
    case "reopen":
      return `reopen a comment thread on ${title}`;
    default:
      return `change the comments on ${title}`;
  }
}

var ARTIFACT_EXPORT_FORMATS = [
  "pdf",
  "docx",
  "markdown",
  "pptx",
  "png",
  "xlsx",
  "csv",
  "svg",
  "html"
];

var ARTIFACT_CREATE_TOOL = "artifact_create";
var ARTIFACT_EDIT_TOOL = "artifact_edit";
var ARTIFACT_REWRITE_TOOL = "artifact_rewrite";
var ARTIFACT_PATCH_TOOL = "artifact_patch";
var ARTIFACT_RENAME_TOOL = "artifact_rename";
var ARTIFACT_READ_TOOL = "artifact_read";
var ARTIFACT_LIST_TOOL = "artifact_list";
var ARTIFACT_VERSIONS_TOOL = "artifact_versions";
var ARTIFACT_RESTORE_TOOL = "artifact_restore";
var ARTIFACT_EXPORT_TOOL = "artifact_export";
var ARTIFACT_SHARE_TOOL = "artifact_share";
var ARTIFACT_PIN_TOOL = "openbot_artifact_pin";
var ARTIFACT_MANAGE_TOOL = "openbot_artifact_manage";
var ARTIFACT_TOOLS = [
  ARTIFACT_CREATE_TOOL,
  ARTIFACT_EDIT_TOOL,
  ARTIFACT_REWRITE_TOOL,
  ARTIFACT_PATCH_TOOL,
  ARTIFACT_RENAME_TOOL,
  ARTIFACT_READ_TOOL,
  ARTIFACT_LIST_TOOL,
  ARTIFACT_VERSIONS_TOOL,
  ARTIFACT_RESTORE_TOOL,
  ARTIFACT_EXPORT_TOOL,
  ARTIFACT_SHARE_TOOL,
  ARTIFACT_PIN_TOOL,
  ARTIFACT_MANAGE_TOOL
];
var ARTIFACT_TOOL_NAMES = new Set(ARTIFACT_TOOLS);
var ARTIFACT_WRITE_TOOLS = new Set([
  ARTIFACT_EDIT_TOOL,
  ARTIFACT_REWRITE_TOOL,
  ARTIFACT_PATCH_TOOL,
  ARTIFACT_RESTORE_TOOL
]);
var ARTIFACT_KIND_NAMES = [
  "document",
  "slides",
  "dashboard",
  "sheet",
  "diagram",
  "page"
];
var ARTIFACT_VISIBILITIES = [
  "private",
  "organization",
  "public"
];
var CONTENT_SHAPES = [
  "The artifact's content, as its kind's own JSON document:",
  'document: {"markdown": "..."}, Markdown with headings.',
  'slides: {"slides": [{"layout": "title" | "section" | "title-body" | "two-column" | "image" | "chart" | "table" | "quote" | "big-number" | "blank", "blocks": [...], "background"?: "default" | "muted" | "primary" | "inverse", "notes"?: "..."}], "theme"?: {...}}, where each block is {"type": "title" | "text" | "bullets" | "image" | "chart" | "table" | "quote" | "metric" | "callout" | "html" | "cards" | "diagram", ...}. Cards: {"type": "cards", "style"?: "grid" | "steps" | "compare", "items": [{"icon"?: "<name>", "title": "...", "text"?: "...", "tag"?: "...", "highlight"?: true}]}; a diagram: {"type": "diagram", "style": "rings" | "funnel", "items": [{"label": "...", "text"?: "..."}]}; bullets take "style"?: "list" | "chips".',
  'dashboard: {"datasets": {"<name>": {"columns": [{"key": "...", "label": "...", "type"?: "text" | "number" | "currency" | "percent" | "date" | "datetime" | "boolean" | "link"}], "rows": [[...], ...]}}, "widgets": [{"id": "...", "type": "metric" | "bar" | "line" | "area" | "pie" | "table" | "text" | "progress", "dataset": "<name>", "title"?: "...", "span"?: 1-12, ...}], "theme"?: {...}}. For bar, line, area and pie widgets, use one column key (a string) for "x" and a nonempty array of column keys for "y", even for one series. For example, {"x":"month","y":["sales"]}. Keep valid axes unchanged when correcting a chart. A metric uses "value". Progress uses "x", "value" and "target".',
  'sheet: {"sheets": [{"name": "...", "columns": [{"key": "...", "label": "...", "type"?: ...}], "rows": [[...], ...]}]}; a cell may be {"value": ..., "formula": "=..."}.',
  'An image is "asset:<sha256>" for a file stored with the artifact, an https:// address, or a small data:image/... address.',
  'diagram: {"format": "mermaid" | "svg", "source": "..."}.',
  'page: {"files": {"<path>": "<source>"}, "entry": "<path>", "packages"?: {"<npm name>": "<exact version>"}}, an HTML or React page compiled into one file.',
  `theme, where a kind takes one (slides, dashboard, document), is {"colors"?: {"primary"?, "accent"?, "background"?, "card"?, "muted"?, "foreground"?, "chart"?: [up to five]}, "dark"?: {the same keys, for dark mode}, "fontFamily"?: "...", "radius"?: number} over OpenBot's own design, every colour a hex such as "#1f6feb": colours chosen for the subject, as the artifacts guide says.`
].join(" ");
var artifactContentParameter = record(string2(), unknown()).describe(CONTENT_SHAPES);
var artifactId = string2().min(1).max(64).describe("The artifact's id, as an earlier artifact answer gave it.");
var ifVersion = number2().int().min(1).describe("The version you last read or wrote, from the answer that gave it to you. If the artifact has moved on since, nothing is changed and you are told the current version.");
var note = string2().max(500).optional().describe("What changed in this version, in a few words.");
var artifactCreateParameters = object({
  kind: _enum(ARTIFACT_KIND_NAMES).describe("What it is. Prefer a typed kind: document for prose, slides for a deck, dashboard for figures and charts, sheet for rows and columns, diagram for a flow or a structure. Use page only for what the typed kinds can't hold or show."),
  title: string2().min(1).max(200).describe("What it is called."),
  content: artifactContentParameter,
  drawing: string2().min(1).max(200).optional().describe("Only when the person asks you to make one of your drawings an artifact: that drawing's surfaceId, the id you drew it under. For an interface you wrote (generateSandboxedUi) or a component you showed (a card or chart), which have no surfaceId, the id of the tool call that drew it. OpenBot remembers which drawing it came from, so the person opens this artifact from the drawing. Leave it out otherwise.")
});
var artifactEditParameters = object({
  id: artifactId,
  if_version: ifVersion,
  edits: array(object({
    old: string2().min(1).describe("Text that appears exactly once in the artifact, character for character, with enough around it to be unique."),
    new: string2().describe("What replaces it. Empty removes it.")
  })).min(1).max(100).describe("Applied in order, all or none. The text is a document's Markdown, a diagram's source or a page's file; for slides, a dashboard or a sheet it is the content as JSON with two-space indents, as artifact_read gives it."),
  file: string2().min(1).max(500).optional().describe("Only for a page: which of its files to edit, the page's entry when absent. Leave it out for every other kind."),
  note
});
var artifactRewriteParameters = object({
  id: artifactId,
  if_version: ifVersion,
  content: artifactContentParameter,
  note
});
var artifactPatchParameters = object({
  id: artifactId,
  if_version: ifVersion,
  operations: array(object({
    op: _enum(["add", "remove", "replace", "move", "copy", "test"]),
    path: string2().max(2000).describe("A JSON Pointer into the content, such as /slides/2/blocks/0/text or /datasets/sales/rows/-."),
    from: string2().max(2000).optional().describe("For move and copy, the JSON Pointer to take from."),
    value: unknown().optional().describe("For add, replace and test, the value.")
  })).min(1).max(1000).describe("JSON Patch (RFC 6902) operations, applied in order, all or none."),
  note
});
var artifactRenameParameters = object({
  id: artifactId,
  title: string2().min(1).max(200).describe("Its new name, as the person will see it.")
});
var artifactPinParameters = object({
  id: artifactId,
  pinned: boolean2().describe("true pins it for the person; false unpins it. Either way only their own Pinned list changes.")
});
var artifactReadParameters = object({
  id: artifactId,
  version: number2().int().min(1).optional().describe("An earlier version to read. The current one when absent.")
});
var artifactListParameters = object({
  search: string2().max(200).optional().describe("Part of an artifact's title."),
  kind: _enum(ARTIFACT_KIND_NAMES).optional(),
  bot: string2().min(1).max(200).optional().describe("A Bot's name or id: only the artifacts made in the person's own conversations with that Bot, their pins first."),
  limit: number2().int().min(1).max(50).optional()
});
var artifactVersionsParameters = object({ id: artifactId });
var artifactRestoreParameters = object({
  id: artifactId,
  version: number2().int().min(1).describe("The earlier version to bring back."),
  if_version: ifVersion.describe("The artifact's current version, as you last read it, so a restore never undoes a change you haven't seen."),
  note
});
var artifactExportParameters = object({
  id: artifactId,
  format: _enum(ARTIFACT_EXPORT_FORMATS).describe("The file to make: pdf, docx or markdown for a document; pptx, pdf or png for slides; pdf or png for a dashboard; xlsx or csv for a sheet; svg, png or pdf for a diagram; html, pdf or png for a page."),
  version: number2().int().min(1).optional().describe("An earlier version to export. The current one when absent.")
});
var shareRole = _enum(["viewer", "editor"]);
var artifactShareParameters = object({
  id: artifactId,
  visibility: _enum(ARTIFACT_VISIBILITIES).optional().describe("Who can open it besides the people it is shared with: private (only them), organization (everybody in the organization), or public (anybody with its link). Unchanged when absent."),
  add: array(object({
    who: string2().min(1).max(320).describe("A person's email address, or the name of a team or of a person in the organization. Someone outside the organization is sent an invitation by email."),
    role: shareRole.describe("viewer can open it; editor can also change it.")
  })).max(50).optional().describe("People and teams to share it with."),
  remove: array(string2().min(1).max(320)).max(50).optional().describe("Email addresses, team names or people's names to take off it. Their access ends at once.")
});
var ARTIFACT_MANAGE_ACTIONS = [
  "delete",
  "duplicate",
  "request_access",
  "requests",
  "decline_request"
];
var artifactManageParameters = object({
  action: _enum(ARTIFACT_MANAGE_ACTIONS).describe("delete: delete the artifact, every version of it and its comments, for everyone it is shared with (only its owner can). duplicate: make a private copy for the person. request_access: ask the artifact's owner for access, when the person can't open it or can only view it. requests: list who asked for access (owners and editors only). decline_request: turn down one of those requests without telling the person who asked."),
  id: artifactId,
  title: string2().min(1).max(200).optional().describe(`duplicate only: the copy's name. "<its name> (copy)" when absent.`),
  version: number2().int().min(1).optional().describe("duplicate only: an earlier version to copy. The current one when absent."),
  role: shareRole.optional().describe("request_access only: viewer to open it, editor to change it too. viewer when absent."),
  message: string2().max(1000).optional().describe("request_access only: a short note for the owner, in the person's words."),
  request_id: string2().min(1).max(200).optional().describe("decline_request only: the request's id, from action requests.")
});
var ARTIFACT_SHARE_TOOL_REF = "openbot/artifact_share";
var ARTIFACT_MANAGE_TOOL_REF = `openbot/${ARTIFACT_MANAGE_TOOL}`;
function accessWord(role) {
  return role === "editor" ? "edit" : "view";
}
function artifactManageAsk(args, target) {
  const given = args && typeof args === "object" ? args : {};
  const aimed = target && typeof target === "object" ? target : {};
  const title = typeof aimed.artifact?.title === "string" && aimed.artifact.title.trim() ? `“${aimed.artifact.title.trim()}”` : "an artifact";
  const named = (value) => typeof value === "string" && value.trim() ? value.trim() : null;
  switch (given.action) {
    case "delete":
      return `delete ${title} and every version of it`;
    case "duplicate":
      return `make a private copy of ${title}`;
    case "request_access":
      return `ask ${named(aimed.owner) ?? "its owner"} for ${accessWord(given.role)} access to ${title}`;
    case "decline_request": {
      const who = named(aimed.requester);
      return `turn down ${who ? `${who}'s` : "a"} request for ${title}`;
    }
    default:
      return `change ${title}`;
  }
}
function listed(items) {
  if (items.length <= 1)
    return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}
function artifactShareAsk(args, target) {
  const given = args && typeof args === "object" ? args : {};
  const artifact = target && typeof target === "object" ? target.artifact : undefined;
  const title = typeof artifact?.title === "string" && artifact.title.trim() ? `“${artifact.title.trim()}”` : "an artifact";
  const added = Array.isArray(given.add) ? given.add.flatMap((entry) => {
    if (!entry || typeof entry !== "object")
      return [];
    const { who, role } = entry;
    if (typeof who !== "string" || !who.trim())
      return [];
    return [
      { who: who.trim(), role: role === "editor" ? "editor" : "viewer" }
    ];
  }) : [];
  const removed = Array.isArray(given.remove) ? given.remove.flatMap((who) => typeof who === "string" && who.trim() ? [who.trim()] : []) : [];
  const visibility = typeof given.visibility === "string" ? given.visibility : undefined;
  const viewers = added.filter((one) => one.role === "viewer").map((one) => one.who);
  const editors = added.filter((one) => one.role === "editor").map((one) => one.who);
  const people = viewers.length > 0 && editors.length > 0 ? listed([
    `${listed(viewers)} as ${viewers.length === 1 ? "a viewer" : "viewers"}`,
    `${listed(editors)} as ${editors.length === 1 ? "an editor" : "editors"}`
  ]) : editors.length > 0 ? `${listed(editors)} as ${editors.length === 1 ? "an editor" : "editors"}` : listed(viewers);
  const clauses = [];
  if (visibility === "public")
    clauses.push(`share ${title} with anyone who has the link`);
  else if (visibility === "organization")
    clauses.push(`share ${title} with your organization`);
  else if (visibility === "private")
    clauses.push(`make ${title} private`);
  if (people)
    clauses.push(clauses.length > 0 ? `share it with ${people}` : `share ${title} with ${people}`);
  if (removed.length > 0)
    clauses.push(clauses.length > 0 ? `take ${listed(removed)} off it` : `take ${listed(removed)} off ${title}`);
  return clauses.length > 0 ? listed(clauses) : `change who can open ${title}`;
}
var ARTIFACT_TOOL_DESCRIPTIONS = {
  [ARTIFACT_CREATE_TOOL]: "Make an artifact: a document, deck, dashboard, sheet, diagram or page the person can open beside the conversation, keep, edit and share, with its own link and version history. Use it only when the person asks to keep, save or share something, asks for a document or a website, or asks you to write or make something significant and self-contained that they are likely to edit, reuse or come back to. Not for an answer to what they wanted found out or worked out, research and analysis included, however long: give that in the conversation, once, in text or drawn. Make one artifact per piece of work and change it afterwards rather than making another. It is private to the person you work for until it is shared. Answers with its id, its version (1) and its link.",
  [ARTIFACT_EDIT_TOOL]: "Change part of an artifact by replacing exact pieces of text. Best for small changes: a sentence, a figure, a heading, a few lines. Each old text must appear exactly once; if one matches nothing or more than once, nothing is changed and you are told which one and how many times it matched, so read the artifact again and send a piece that is unique. Answers with the new version and the link.",
  [ARTIFACT_REWRITE_TOOL]: "Replace an artifact's whole content with new content of the same kind, as a new version. Use it only when most of the artifact changes; for a small change use artifact_edit or artifact_patch. Answers with the new version and the link.",
  [ARTIFACT_PATCH_TOOL]: "Change values inside a deck, dashboard or sheet with JSON Patch, without sending the rest: retitle a slide, add a row, change a widget's chart type. Applies all or none; an operation that can't apply changes nothing and you are told which one. Answers with the new version and the link.",
  [ARTIFACT_RENAME_TOOL]: "Rename an artifact: change the name it is listed and shared under. Its content and versions stay as they are, and no new version is made, so it needs no version from you. Use it when the person asks for a new name, or when what the artifact is about has changed. Answers with the artifact under its new name and the name it had.",
  [ARTIFACT_READ_TOOL]: "Read an artifact's content and its current version, or an earlier version's content. Read before you change an artifact you did not just write, and again whenever you are told it has moved on.",
  [ARTIFACT_LIST_TOOL]: "Find the artifacts the person can open, most recently changed first, by part of a title, by kind, or by the Bot whose conversations they were made in (that Bot's, their pins first). Each names the conversation and message it was made in, and the drawing it was made from, where known. Use it when they refer to something made earlier that is not in this conversation.",
  [ARTIFACT_VERSIONS_TOOL]: "List an artifact's versions, newest first, with who made each one (the person, a Bot for them, or a connected Bot), what changed and when.",
  [ARTIFACT_RESTORE_TOOL]: "Bring back an earlier version of an artifact. It becomes a new version on top, and nothing is lost: restoring version 2 of an artifact at version 5 makes version 6, a copy of 2. Answers with the new version and the link.",
  [ARTIFACT_EXPORT_TOOL]: "Turn an artifact into a real file the person can download, such as a .pptx, .docx, .xlsx or .pdf, and put it in this conversation. Use it only when the person asks for a file; otherwise the artifact itself is the result. Answers with the file.",
  [ARTIFACT_SHARE_TOOL]: "Change who can open an artifact: make it visible to the organization or to anyone with its link, or back to private, and share it with people or teams as viewers or editors, or take them off. OpenBot asks the person before anything changes, so don't ask them first. Answers with who can open it now.",
  [ARTIFACT_PIN_TOOL]: "Pin an artifact for the person you work for, or unpin it with pinned false. A pin is theirs alone: the artifact goes on their Pinned list on the Artifacts page, nobody else sees it pinned, and its content, versions and who can open it stay as they are. Use it only when the person asks to pin or unpin something, never on your own. Answers with the artifact and whether it is pinned now.",
  [ARTIFACT_MANAGE_TOOL]: "Do to a whole artifact what the Artifacts page does, as the person you work for: delete it (its owner only; it goes for everyone it is shared with, with every version and comment), duplicate it as a private copy of theirs, ask its owner for access, list the requests for access to one they can share, or turn one down (the person who asked isn't told; to say yes, share it with them with artifact_share). Use it only when the person asks for that, never on your own. OpenBot asks the person before anything changes, and a delete asks every time, so don't ask them first. Answers with what was done."
};
var ARTIFACT_TOOL_PARAMETERS = {
  [ARTIFACT_CREATE_TOOL]: artifactCreateParameters,
  [ARTIFACT_EDIT_TOOL]: artifactEditParameters,
  [ARTIFACT_REWRITE_TOOL]: artifactRewriteParameters,
  [ARTIFACT_PATCH_TOOL]: artifactPatchParameters,
  [ARTIFACT_RENAME_TOOL]: artifactRenameParameters,
  [ARTIFACT_READ_TOOL]: artifactReadParameters,
  [ARTIFACT_LIST_TOOL]: artifactListParameters,
  [ARTIFACT_VERSIONS_TOOL]: artifactVersionsParameters,
  [ARTIFACT_RESTORE_TOOL]: artifactRestoreParameters,
  [ARTIFACT_EXPORT_TOOL]: artifactExportParameters,
  [ARTIFACT_SHARE_TOOL]: artifactShareParameters,
  [ARTIFACT_PIN_TOOL]: artifactPinParameters,
  [ARTIFACT_MANAGE_TOOL]: artifactManageParameters
};

var READ_BOT_FINDINGS_TOOL = "openbot_read_bot_findings";

var OFFER_CHECK_IN_TOOL = "offer_check_in";

var CURRENT_TIME_TOOL = "openbot_current_time";
var CURRENT_TIME_TOOL_DESCRIPTION = [
  "Returns the exact date and time now, with its UTC offset, in the person's time zone (UTC when theirs is not known).",
  "You have no clock of your own. The note on the person's message gives today's date and the hour this run began: use it for anything by the day (today, this week, 'as of today', a due date, what is late). Don't call this for those.",
  "Call this, rather than running a command, when the answer turns on the time of day ('the last hour', 'this morning', hours or minutes until or since something). On a long job (past the note's hour, or after a wait) call it before such an answer."
].join(" ");
var CLOCK_LINE = `That time is when this run began. For the exact time now, call ${CURRENT_TIME_TOOL}.`;

var CONNECT_APP_MARKER = "[connect-app]";
var REASONS = [
  "connect",
  "reconnect",
  "shared",
  "access",
  "tools"
];
var MAX_PROMPT_ACTIONS = 50;
var MAX_PROMPT_NEED = 200;
var SHOW_APP_ACCESS_TOOL = "show_app_access";
function cleanActions(value) {
  if (!Array.isArray(value))
    return;
  const kept = value.filter((item) => typeof item === "string" && item.trim() !== "" && !/[{}]/.test(item)).slice(0, MAX_PROMPT_ACTIONS);
  return kept.length > 0 ? kept : undefined;
}
function cleanNeed(value) {
  if (typeof value !== "string")
    return;
  const line = value.replace(/[{]/g, "(").replace(/[}]/g, ")").replace(/\s+/g, " ").trim().slice(0, MAX_PROMPT_NEED).trim();
  return line || undefined;
}
function readConnectPrompt(text) {
  if (!text?.startsWith(CONNECT_APP_MARKER))
    return null;
  const rest = text.slice(CONNECT_APP_MARKER.length);
  const end = rest.indexOf("}");
  if (end < 0)
    return null;
  try {
    const parsed = JSON.parse(rest.slice(0, end + 1));
    if (!parsed || typeof parsed !== "object")
      return null;
    const {
      serverId,
      title,
      agentId,
      reason,
      at,
      blocked,
      actions,
      need,
      carriedOn
    } = parsed;
    const keptActions = cleanActions(actions);
    const keptNeed = cleanNeed(need);
    if (typeof serverId !== "string" || typeof title !== "string")
      return null;
    if (!serverId || !title)
      return null;
    return {
      serverId,
      title,
      message: rest.slice(end + 1).trim(),
      ...typeof agentId === "string" && agentId ? { agentId } : {},
      ...REASONS.includes(reason) ? { reason } : {},
      ...typeof at === "string" && !Number.isNaN(Date.parse(at)) ? { at } : {},
      ...typeof blocked === "boolean" ? { blocked } : {},
      ...keptActions ? { actions: keptActions } : {},
      ...keptNeed ? { need: keptNeed } : {},
      ...carriedOn === true ? { carriedOn: true } : {}
    };
  } catch {
    return null;
  }
}
var ANOTHER_ACCOUNT_MARKER = "[connect-another-account]";
function readAnotherAccountPrompt(text) {
  if (!text?.startsWith(ANOTHER_ACCOUNT_MARKER))
    return null;
  const rest = text.slice(ANOTHER_ACCOUNT_MARKER.length);
  const end = rest.indexOf("}");
  if (end < 0)
    return null;
  try {
    const parsed = JSON.parse(rest.slice(0, end + 1));
    if (!parsed || typeof parsed !== "object")
      return null;
    const { serverId, title, agentId, held } = parsed;
    if (typeof serverId !== "string" || typeof title !== "string")
      return null;
    if (!serverId || !title)
      return null;
    return {
      serverId,
      title,
      message: rest.slice(end + 1).trim(),
      ...typeof agentId === "string" && agentId ? { agentId } : {},
      ...typeof held === "number" && Number.isInteger(held) && held >= 0 ? { held } : {}
    };
  } catch {
    return null;
  }
}

var MAX_IMAGE_BYTES = 8 * 1024 * 1024;
var MAX_FILE_BYTES = 1024 * 1024;
var ACCEPTED_FILE_TYPES = [
  { mimeType: "image/png", kind: "image", name: "PNG", extensions: ["png"] },
  {
    mimeType: "image/jpeg",
    kind: "image",
    name: "JPEG",
    extensions: ["jpg", "jpeg"]
  },
  { mimeType: "image/gif", kind: "image", name: "GIF", extensions: ["gif"] },
  { mimeType: "image/webp", kind: "image", name: "WebP", extensions: ["webp"] },
  {
    mimeType: "application/pdf",
    kind: "document",
    name: "PDF",
    extensions: ["pdf"]
  },
  {
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    kind: "document",
    name: "Word document",
    extensions: ["docx"],
    mainPartType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"
  },
  {
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    kind: "document",
    name: "Excel workbook",
    extensions: ["xlsx"],
    mainPartType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"
  },
  {
    mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    kind: "document",
    name: "PowerPoint presentation",
    extensions: ["pptx"],
    mainPartType: "application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"
  },
  {
    mimeType: "text/plain",
    kind: "text",
    name: "text",
    extensions: ["txt", "text", "log", "ini", "cfg", "conf"]
  },
  {
    mimeType: "text/markdown",
    kind: "text",
    name: "Markdown",
    extensions: ["md", "markdown"]
  },
  { mimeType: "text/csv", kind: "text", name: "CSV", extensions: ["csv"] },
  {
    mimeType: "application/json",
    kind: "text",
    name: "JSON",
    extensions: ["json"]
  },
  {
    mimeType: "text/html",
    kind: "text",
    name: "HTML",
    extensions: ["html", "htm"]
  },
  {
    mimeType: "text/x-diff",
    kind: "text",
    name: "diff",
    extensions: ["diff", "patch"]
  },
  {
    mimeType: "text/tab-separated-values",
    kind: "text",
    name: "TSV",
    extensions: ["tsv"]
  },
  {
    mimeType: "text/yaml",
    kind: "text",
    name: "YAML",
    extensions: ["yaml", "yml"]
  },
  {
    mimeType: "application/toml",
    kind: "text",
    name: "TOML",
    extensions: ["toml"]
  },
  { mimeType: "text/plain", kind: "text", name: "XML", extensions: ["xml"] },
  {
    mimeType: "application/x-sql",
    kind: "text",
    name: "SQL",
    extensions: ["sql"]
  },
  {
    mimeType: "text/x-python",
    kind: "text",
    name: "Python",
    extensions: ["py", "pyi"]
  },
  {
    mimeType: "text/plain",
    kind: "text",
    name: "JavaScript",
    extensions: ["js", "jsx", "mjs", "cjs"]
  },
  {
    mimeType: "application/typescript",
    kind: "text",
    name: "TypeScript",
    extensions: ["ts", "tsx", "mts", "cts"]
  },
  { mimeType: "text/x-golang", kind: "text", name: "Go", extensions: ["go"] },
  { mimeType: "text/x-rust", kind: "text", name: "Rust", extensions: ["rs"] },
  {
    mimeType: "text/x-java-source",
    kind: "text",
    name: "Java",
    extensions: ["java"]
  },
  { mimeType: "text/x-ruby", kind: "text", name: "Ruby", extensions: ["rb"] },
  { mimeType: "text/x-c", kind: "text", name: "C", extensions: ["c", "h"] },
  {
    mimeType: "text/x-c++",
    kind: "text",
    name: "C++",
    extensions: ["cpp", "cc", "cxx", "hpp", "hh"]
  },
  { mimeType: "text/x-csharp", kind: "text", name: "C#", extensions: ["cs"] },
  { mimeType: "text/x-php", kind: "text", name: "PHP", extensions: ["php"] },
  {
    mimeType: "application/x-sh",
    kind: "text",
    name: "shell script",
    extensions: ["sh", "bash", "zsh"]
  },
  { mimeType: "text/plain", kind: "text", name: "CSS", extensions: ["css"] }
];
function mimeTypesOf(kind) {
  return [
    ...new Set(ACCEPTED_FILE_TYPES.filter((type) => type.kind === kind).map((type) => type.mimeType))
  ];
}
var ACCEPTED_IMAGE_MIME = mimeTypesOf("image");
var ACCEPTED_TEXT_MIME = mimeTypesOf("text");
var ACCEPTED_DOCUMENT_MIME = mimeTypesOf("document");
function acceptedFileTypeOf(mimeType) {
  const mediaType = mediaTypeOf(mimeType);
  return ACCEPTED_FILE_TYPES.find((type) => type.mimeType === mediaType);
}
var UNSHOWABLE_PICTURE_EXTENSIONS = {
  avif: "image/avif",
  bmp: "image/x-ms-bmp",
  heic: "image/heic",
  heics: "image/heic-sequence",
  heif: "image/heif",
  heifs: "image/heif-sequence",
  ico: "image/x-icon",
  jp2: "image/jp2",
  jpg2: "image/jp2",
  svg: "image/svg+xml",
  svgz: "image/svg+xml",
  tif: "image/tiff",
  tiff: "image/tiff"
};
var UNSHOWABLE_PICTURE_ALIASES = {
  "image/bmp": "image/x-ms-bmp",
  "image/x-bmp": "image/x-ms-bmp",
  "image/vnd.microsoft.icon": "image/x-icon",
  "image/avif-sequence": "image/avif"
};
var UNSHOWABLE_PICTURE_TYPES = new Set([
  ...Object.values(UNSHOWABLE_PICTURE_EXTENSIONS),
  ...Object.keys(UNSHOWABLE_PICTURE_ALIASES)
]);
var UNSHOWABLE_PICTURE_NAMES = {
  "image/avif": "AVIF",
  "image/x-ms-bmp": "BMP",
  "image/heic": "HEIC",
  "image/heic-sequence": "HEIC",
  "image/heif": "HEIF",
  "image/heif-sequence": "HEIF",
  "image/x-icon": "ICO",
  "image/jp2": "JPEG 2000",
  "image/svg+xml": "SVG",
  "image/tiff": "TIFF"
};
function eitherOf(words) {
  return words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} or ${words[words.length - 1]}`;
}
function acceptedImagesInWords() {
  return eitherOf(ACCEPTED_FILE_TYPES.filter((type) => type.kind === "image").map((type) => type.name));
}
function mediaTypeOf(mimeType) {
  const mediaType = mimeType.toLowerCase().split(";")[0].trim();
  return Object.hasOwn(MEDIA_TYPE_ALIASES, mediaType) ? MEDIA_TYPE_ALIASES[mediaType] ?? mediaType : mediaType;
}
var MEDIA_TYPE_ALIASES = {
  "text/x-patch": "text/x-diff"
};
var MIME_NAMES_NOTHING = new Set([
  "application/octet-stream",
  "binary/octet-stream",
  "application/unknown",
  "application/force-download"
]);
function classifyAttachment(mimeType) {
  const mediaType = mediaTypeOf(mimeType);
  if (ACCEPTED_IMAGE_MIME.includes(mediaType)) {
    return "image";
  }
  if (UNSHOWABLE_PICTURE_TYPES.has(mediaType))
    return "unsupported-image";
  if (ACCEPTED_TEXT_MIME.includes(mediaType)) {
    return "text";
  }
  if (ACCEPTED_DOCUMENT_MIME.includes(mediaType)) {
    return "document";
  }
  return "file";
}
function attachmentUrl(attachmentId) {
  return `/api/attachments/${attachmentId}`;
}

var GENERATE_IMAGE_TOOL = "generate_image";
var GENERATE_IMAGE_FAILURES = [
  "no_image_model",
  "unknown_model",
  "refused",
  "needs_verification",
  "limit_reached",
  "too_large",
  "failed"
];
var generatedImage = object({
  attachmentId: string2().min(1),
  name: string2().min(1),
  mimeType: string2().min(1),
  sizeBytes: number2().nonnegative(),
  url: string2().startsWith(attachmentUrl("")),
  width: number2().int().positive().optional(),
  height: number2().int().positive().optional()
});
var made = object({
  ok: literal(true),
  image: generatedImage,
  model: object({
    id: string2().min(1),
    label: string2().min(1),
    vendor: string2()
  }),
  prompt: string2(),
  otherModels: array(object({ id: string2().min(1), label: string2().min(1) })).optional()
});
var notMade = object({
  ok: literal(false),
  reason: string2().transform((reason) => GENERATE_IMAGE_FAILURES.includes(reason) ? reason : "failed"),
  message: string2().min(1),
  fixUrl: unknown().optional(),
  resetsAt: unknown().optional()
});
var isoDateTime = exports_iso.datetime({ offset: true });

var LOAD_SKILL_TOOL = "openbot_load_skill";

var DELEGATE_TOOL = "delegate";
var REACT_TOOL = "react";
var LINK_TOOL = "link_to_thread";
var FOLLOW_UP_TOOL = "follow_up";
var STOP_TOOL = "stop";
var WHICH_JOB_TOOL = "openbot_ask_which_job";
var DELEGATING_GUIDANCE = [
  "You are the person's point of contact, and the work they ask for runs in task threads of your own, so this conversation stays short. Each turn, answer the person in words, in exactly one of these two ways, never both:",
  "- Answer directly only a short ask: a question you can answer in a few sentences from what you know or from this conversation, without a tool of an app, a computer or a search. A greeting, a thank-you or an 'ok' is a short ask too: answer it in a few words of your own, never with only an emoji. A question about whether you can do something is a short ask: answer yes or no from the tools you hold and offer to do it, and until the person says to, start no task and read none of their data. What the person asks for about this conversation itself is yours to do in this reply too, never a task's: a routine, a follow-up or a reminder, or a goal is set up here with the tool for it, so it belongs to this conversation and what it produces arrives here. Draw a component when that answer has a shape, as you always do, and say in a sentence or two what it shows and what stands out: a component goes with the answer's words, never in place of them, and the words never repeat what it shows.",
  `- Hand the other work the person asked for to a task with ${DELEGATE_TOOL}, without waiting to be asked to hand it off: making something (a chart, a table, a sheet, a report, a plan, a document), even from figures they gave you and even when you could make it in one step, working through figures, research, reading or browsing, a comparison, anything in an app or on a website, and every action such as an order, a purchase, a booking or a message. The test is what the work takes: a request that needs an app's tool, a computer, a search, or something made for the person is a task's, however small it looks; you do not do it here. Only what they asked for: never start a task for work nobody asked for, such as the job a question was about. First write one short line saying what you will do ("On it, I'll chart those figures and sum them up."), then call ${DELEGATE_TOOL} in the same reply with a brief that stands on its own: every figure, name, link and constraint from this conversation the work needs. Brief all of what they asked for, never narrowed to what you guess can be reached, such as only what is public: the task asks the person for an app it needs. Give a time window as the person did, counted back from now: "the last day" is the last 24 hours, never "since" yesterday's date, which a search reads as whole calendar days and so takes in older items. Do not do the work yourself as well, and do not wait for it. When it finishes, its result, with every chart, table or card it drew, is posted in this conversation; if it needs the person, this conversation says so with a link to the thread where it waits. Once ${DELEGATE_TOOL} has answered, your reply is finished: the task's card already shows it and the way into its thread, so write nothing more and call nothing else.`,
  `When the person adds to or changes work a task of this conversation already has, or answers what it reported ("tell it to also check the parking", "it should use last year's figures", "ask it to add a chart", "it's private"), pass it on with ${FOLLOW_UP_TOOL}, naming that task by the taskId its ${DELEGATE_TOOL} answer gave: that is the whole of your reply's work, so never start a new task for it and never do it yourself, even when the task has finished. A new piece of work is a new task, even when they ask for it with "also" or "too" while another task runs ("Also write a guide for US customers", "and one for the UK too"): another thing to make or do on its own (another guide, report, chart, search, booking or message) goes to its own task with ${DELEGATE_TOOL}, so they can follow it and stop it on its own, never into a task that is making something else. ${FOLLOW_UP_TOOL} is only for changing or adding to the work a task is already doing. When they ask you to stop one ("stop the Figma one", "never mind the venue", "cancel that"), call ${STOP_TOOL} for it, and only for the task they mean: when the work they name is not one of this conversation's tasks (you did it yourself, or it was never started), stop nothing, never a different task in its place, and tell them so. Either way, first write one short line saying what you did ("I've told it to check the parking too."), then call the tool in the same reply, and once it has answered your reply is finished.`,
  `Only when the person asks for the link to a task's thread, call ${LINK_TOOL} and give them the link as a Markdown link, exactly as it comes back.`
].join(`

`);
var TASK_REPORT_PREFIX = "task-report:";
function readTaskReport(messageId) {
  if (!messageId.startsWith(TASK_REPORT_PREFIX))
    return null;
  const [kind, taskId] = messageId.slice(TASK_REPORT_PREFIX.length).split(":");
  if (kind !== "result" && kind !== "needs" && kind !== "failed" && kind !== "steer")
    return null;
  if (!taskId)
    return null;
  return { kind, taskId };
}
var REPORT_SHAPES = [
  "stop-received",
  "stop",
  "partial",
  "held"
];
function readReportShape(messageId) {
  if (!readTaskReport(messageId))
    return null;
  const once = messageId.slice(TASK_REPORT_PREFIX.length).split(":")[2] ?? "";
  return REPORT_SHAPES.find((shape) => once.startsWith(`${shape}-`)) ?? null;
}
var ACKNOWLEDGED_BY = [["stop-received", "stop"]];
function supersededAcknowledgements(messageIds) {
  const superseded = new Set;
  const waiting = new Map;
  for (const id of messageIds) {
    const report = readTaskReport(id);
    if (!report)
      continue;
    const shape = readReportShape(id);
    for (const [ack, outcome] of ACKNOWLEDGED_BY) {
      const key = `${outcome}:${report.taskId}`;
      if (shape === ack) {
        waiting.set(key, [...waiting.get(key) ?? [], id]);
      } else if (shape === outcome) {
        for (const said of waiting.get(key) ?? [])
          superseded.add(said);
        waiting.delete(key);
      }
    }
  }
  return superseded;
}
function latestSteers(messageIds) {
  const latest = new Map;
  for (const id of messageIds) {
    const report = readTaskReport(id);
    if (report?.kind === "steer")
      latest.set(report.taskId, id);
  }
  return new Set(latest.values());
}
var TOLD_IT = "You told it:";
var BRIEF_FRAME = [
  "This is a task from your conversation with the person, handed into a thread of its own so that conversation stays short. Do the work here with your tools, as you would there, and finish it.",
  "When a component makes the answer clearer or more useful, draw it, as you always do: call the component in a step of its own, once the results it shows have come back and before you write your answer. Never write out what a component already shows: no Markdown table or list of the same rows beside it, and never a component's data as text.",
  "Your last message is your report. It alone is posted back in that conversation, with the components you drew; everything you say before it stays in this thread, where the person can open it. The person reads that conversation, not this thread, so the report must stand on its own: give the answer itself in words, with the facts, figures, dates and quotes they asked for, never only that you found them. A component goes with those words, never in place of them: when you drew one, say in a sentence or two what it shows and what stands out. Size it to the question: what you found, or what you did and its link, in a sentence or two when the ask was simple, then anything you could not confirm, a sentence each. Leave out how you got there: no account of what you searched, read, checked, resolved or chose, no list of steps, and no offer of more work.",
  "Write it to the person: never mention this brief, and never say where a component sits, such as 'the chart above'. Name people and channels the way the person would, never by an app's id or its markup for one.",
  "The task:"
];
var WHOLE_ANSWER_FRAME = [
  BRIEF_FRAME[0],
  "Answer the way you always do: when the answer has structure (figures, a comparison, a list of items, a plan, a record), draw it with a component, and say in words what it shows and what stands out. Never write out what a component already shows: no Markdown table or list of the same rows beside it.",
  "Lead with the result and say plainly anything you could not confirm. Your answer and any components you draw are posted back in that conversation as they are, your words first; what you say while you work stays in this thread. Write it to the person: never mention this brief, and never say where a component sits, such as 'the chart above'.",
  "The task:"
];
var POSTED_BACK = "Lead with the result and say plainly anything you could not confirm. Your answer and any components you draw are posted back in that conversation as they are; what you say while you work stays in this thread.";
var BRIEF_PREFIXES = [
  BRIEF_FRAME,
  [
    BRIEF_FRAME[0],
    "When the answer has structure (figures, a comparison, a list of items, a plan, a record), draw it with a component, as you always do: call the component in a step of its own, once the results it shows have come back and before you write your answer. Never write out what a component already shows: no Markdown table or list of the same rows beside it, and never a component's data as text.",
    ...BRIEF_FRAME.slice(2)
  ],
  WHOLE_ANSWER_FRAME,
  [
    WHOLE_ANSWER_FRAME[0],
    WHOLE_ANSWER_FRAME[1],
    POSTED_BACK,
    WHOLE_ANSWER_FRAME[3]
  ],
  [
    WHOLE_ANSWER_FRAME[0],
    "Answer the way you always do: when the answer has structure (figures, a comparison, a list of items, a plan, a record), draw it with a component rather than writing it out, and say in words what it shows and what stands out.",
    POSTED_BACK,
    WHOLE_ANSWER_FRAME[3]
  ],
  [
    WHOLE_ANSWER_FRAME[0],
    "Answer the way you always do: when the answer has structure (figures, a comparison, a list of items, a plan, a record), draw it with a component rather than writing it out.",
    "Begin your reply with one or two sentences that give the result and say plainly anything you could not confirm. Those sentences and any components you draw are posted back in that conversation; the rest stays in this thread.",
    ...WHOLE_ANSWER_FRAME.slice(3)
  ]
].map((frame) => [...frame, "", ""].join(`
`));

var UPDATE_PLAN_TOOL = "update_plan";

var PLAN_STEP_STATUSES = [
  "pending",
  "in_progress",
  "completed",
  "cancelled"
];
var PLAN_STEP_STATUSES_DRAWN = [
  ...PLAN_STEP_STATUSES,
  "failed"
];
var MAX_PLAN_STEPS = 8;
function planOf(statuses, said) {
  const status = _enum(statuses);
  return object({
    steps: array(object({
      step: string2().trim().min(1).max(120).describe('The step, in a few words the person would use: "Read the customer emails", "Draft a reply to each".'),
      status: said ? status.describe(said) : status
    }).strict()).min(2).max(MAX_PLAN_STEPS).describe("The whole plan, in order, every time: not only what changed.")
  }).strict();
}
var planParameters = planOf(PLAN_STEP_STATUSES, "pending: not started. in_progress: the one you are on. completed: done. cancelled: not done at all; say why in your answer.");
var planAsHeld = planOf(PLAN_STEP_STATUSES_DRAWN, "");
var UPDATE_PLAN_TOOL_DESCRIPTION = [
  "Keep a short checklist of a long job, which the person sees fill in while you work.",
  "Most tasks need no plan: never use it for a question, a lookup, or a task of a few steps, even across several apps. Use it only for a long job of four or more distinct parts, such as working through a list one by one, research across many sources, or building several documents. No filler steps.",
  "Mark the step you are on in_progress, one at a time, and each finished step completed.",
  "Send it only beside a real call, never as a step of its own: with your first calls, then the moment a step is done, never saving the ticks for the end.",
  "A step is done when what it was for is done, even if some of what it covered was missing: mark it completed and say what was missing in your answer. Cancelled is only for a step you did not do at all.",
  "You need not tick the last step: once you have answered, every open step is shown done.",
  "Do not repeat the list in your words: the person can see it."
].join(" ");

var READ_ATTACHMENT_TOOL = "read_attachment";

var READ_GUIDE_TOOL = "read_guide";

var READ_RESULT_PART = "read_result_part";

var RECALL_EARLIER_RESULTS = "recall_earlier_results";

var RUN_PAUSED_TOOL = "openbot_run_paused";

var SEND_FILE_TOOL = "computer_send_file";
function officeExtensionsInWords() {
  return eitherOf(ACCEPTED_FILE_TYPES.filter((type) => ("mainPartType" in type)).map((type) => `.${type.extensions[0]}`));
}
function unshowablePicturesInWords() {
  const names = Object.entries(UNSHOWABLE_PICTURE_EXTENSIONS).map(([extension, type]) => UNSHOWABLE_PICTURE_NAMES[type] ?? extension.toUpperCase());
  return eitherOf([...new Set(names)]);
}
var SENDABLE_FILES = `You can send any file up to the size limit, except a picture OpenBot can't show (${unshowablePicturesInWords()}). If a file is refused, the answer says why and what to do.`;
var SEND_FILE_TOOL_DESCRIPTION = `Send a file from your workspace to the person, into this conversation, where they and everyone in it can open and download it. Use this whenever you made a file for them (a chart, a report, a spreadsheet, a slide deck, a CSV, a PDF) instead of only saying where it is: they cannot reach your computer's files any other way. Give the path relative to your workspace, such as reports/august.pdf. ${SENDABLE_FILES} You are told whether it arrived. It shows in the conversation as a card with its own Download button; to link it in your words, link the url the answer gives, never its path on your computer, which nobody else can open. A file that isn't in your workspace goes with send_file instead, with its contents.`;
var SEND_FILE_CONTENTS_TOOL = "send_file";
var UPLOAD_INSTEAD = "A file on your own machine that your harness uploaded to OpenBot goes by the fileId it was given: pass that fileId instead of its contents. It is sent under the name it was uploaded under, so a name given with it isn't used. The upload is your harness's to make, with a credential you don't hold, so never make the upload yourself.";
var UPLOADED_AS_TEXT = "A file uploaded as text is held to the same rule: text uploaded under such a name, or the base64 of such a file uploaded as text, is refused; have the file itself uploaded.";
function sendFileContentsToolDescription(options) {
  const upload = options.uploads ? ` ${UPLOAD_INSTEAD}` : "";
  const uploadedAsText = options.uploads ? ` ${UPLOADED_AS_TEXT}` : "";
  return `Send a file you made to the person, into this conversation, where they and everyone in it can open and download it. Give its name with its extension, such as report.md or chart.png, and its whole contents: the text itself for a text file (Markdown, plain text, CSV, JSON, HTML), or the bytes in base64 with encoding "base64" for anything else (a PDF, a picture, a spreadsheet, a slide deck). \`content\` is the file itself, never a path or file name: OpenBot can't read your machine.${upload} Contents written as text (encoding "text", the default) are refused under the name of a file that is never text, such as a picture OpenBot shows (${acceptedImagesInWords()}), a PDF, an Office file (${officeExtensionsInWords()}), a sound or video file, or a zip, and, under a name of no type OpenBot reads, when they are the base64 of such a file: send those with encoding "base64".${uploadedAsText} Use this whenever you made a file for them anywhere OpenBot can't reach, such as on your own machine, or wrote one out yourself: the person can't open any path on your machine, so never tell them to pick a file up from one. For a file in your OpenBot computer's workspace, use ${SEND_FILE_TOOL} with its path instead. ${SENDABLE_FILES} You are told whether it arrived. It shows in the conversation as a card with its own Download button; to link it in your words, link the url the answer gives.`;
}
var SEND_FILE_CONTENTS_TOOL_DESCRIPTION = sendFileContentsToolDescription({ uploads: false });

var SUBAGENT_TOOL = "run_subagent";

var NO_BREAK = " ";
var DATE_FIELDS = [
  "dateStyle",
  "weekday",
  "era",
  "year",
  "month",
  "day"
];
var TIME_FIELDS = [
  "timeStyle",
  "dayPeriod",
  "hour",
  "minute",
  "second",
  "fractionalSecondDigits"
];
var TIME_PARTS = new Set([
  "hour",
  "minute",
  "second",
  "fractionalSecond",
  "dayPeriod",
  "timeZoneName"
]);
function unbreakable(text) {
  return text.replace(/\s+/gu, NO_BREAK);
}
function glueParts(parts) {
  const side = (part) => part ? TIME_PARTS.has(part.type) ? "time" : "date" : undefined;
  let text = "";
  parts.forEach((part, index) => {
    if (part.type !== "literal") {
      text += unbreakable(part.value);
      return;
    }
    const before = side(parts.slice(0, index).reverse().find((p) => p.type !== "literal"));
    const after = side(parts.slice(index + 1).find((p) => p.type !== "literal"));
    const between = before && after && before !== after;
    text += between ? part.value : unbreakable(part.value);
  });
  return text;
}
var formatters = new Map;
function formatterFor(locale, options) {
  const key = JSON.stringify([locale ?? null, options]);
  let formatter = formatters.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, options);
    formatters.set(key, formatter);
  }
  return formatter;
}
function has(options, fields) {
  return fields.some((field) => (field in options));
}
function write(at, options, locale) {
  const date = at instanceof Date ? at : new Date(at);
  if (!Number.isFinite(date.getTime()))
    return "";
  return glueParts(formatterFor(locale, options).formatToParts(date));
}
var NUMERIC_DATE = {
  year: "numeric",
  month: "numeric",
  day: "numeric"
};
var NUMERIC_TIME = {
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit"
};
function formatDateTime(at, options = {}, locale) {
  const named = has(options, DATE_FIELDS) || has(options, TIME_FIELDS);
  return write(at, named ? options : { ...NUMERIC_DATE, ...NUMERIC_TIME, ...options }, locale);
}
function formatDate(at, options = {}, locale) {
  return write(at, has(options, DATE_FIELDS) ? options : { ...NUMERIC_DATE, ...options }, locale);
}
function formatTime(at, options = {}, locale) {
  return write(at, has(options, TIME_FIELDS) ? options : { ...NUMERIC_TIME, ...options }, locale);
}

function nameInWords(label) {
  let words = label.toLowerCase().replace(/\bgraph ql\b/g, "graphql").replace(/\bab test/g, "a/b test").replace(/\bsend as\b/g, "send-as").split(/\s+/).filter(Boolean);
  words = withoutFindingByName(words);
  const settings = words[0] === "settings" && words.length > 1;
  if (settings)
    words = words.slice(1);
  if (verbPutLast(words))
    words = [words.at(-1), ...words.slice(0, -1)];
  if (settings)
    words = [...words, "settings"];
  if (words[0] === "stop" && words.length === 2 && TOOL_VERBS.has(words[1] ?? ""))
    words = ["stop", ing(words[1])];
  const said = words.map((word) => NAMES[word] ?? word).join(" ");
  return said.charAt(0).toUpperCase() + said.slice(1);
}
function lowerFirst(name) {
  const first = name.split(" ")[0] ?? "";
  return /^[A-Z][a-z]/.test(name) && !/[A-Z]/.test(first.slice(1)) ? name.charAt(0).toLowerCase() + name.slice(1) : name;
}
function verbPutLast(words) {
  const first = words[0] ?? "";
  return words.length > 1 && TOOL_VERBS.has(words.at(-1) ?? "") && !TOOL_VERBS.has(first) && !LEADS_A_VERB.has(first) && !words.some((word) => GLUE.has(word));
}
var GLUE = new Set([
  "a",
  "an",
  "by",
  "for",
  "from",
  "in",
  "of",
  "on",
  "the",
  "to",
  "with"
]);
function withoutFindingByName(words) {
  const by = words.lastIndexOf("by");
  const tail = words.slice(by + 1);
  if (by < 1 || !/^ids?$/.test(tail.at(-1) ?? "") || tail.length > 2)
    return words;
  const before = words.slice(0, by);
  const whose = tail.length === 2 ? tail[0] : null;
  const thing = before.at(-1) ?? "";
  if (!whose || whose === thing || before.length < 2)
    return before;
  return [
    ...before.slice(0, -1),
    whose,
    thing.endsWith("s") ? thing : `${thing}s`
  ];
}
function ing(verb) {
  return /[^e]e$/.test(verb) ? `${verb.slice(0, -1)}ing` : `${verb}ing`;
}
var NAMES = {
  "a/b": "A/B",
  acl: "ACL",
  ai: "AI",
  api: "API",
  apis: "APIs",
  ci: "CI",
  cms: "CMS",
  crm: "CRM",
  cse: "CSE",
  csv: "CSV",
  dm: "DM",
  dms: "DMs",
  dnd: "DND",
  dns: "DNS",
  gdpr: "GDPR",
  github: "GitHub",
  gitlab: "GitLab",
  gpg: "GPG",
  graphql: "GraphQL",
  html: "HTML",
  i: "I",
  id: "ID",
  idp: "IdP",
  ids: "IDs",
  imap: "IMAP",
  ip: "IP",
  jit: "JIT",
  json: "JSON",
  lfs: "LFS",
  llm: "LLM",
  mime: "MIME",
  oauth: "OAuth",
  oidc: "OIDC",
  pdf: "PDF",
  pdfs: "PDFs",
  pop: "POP",
  pr: "PR",
  prs: "PRs",
  rtm: "RTM",
  saml: "SAML",
  sarif: "SARIF",
  sbom: "SBOM",
  scim: "SCIM",
  sha: "SHA",
  smime: "S/MIME",
  sms: "SMS",
  smtp: "SMTP",
  sql: "SQL",
  ssh: "SSH",
  ssl: "SSL",
  sso: "SSO",
  ui: "UI",
  url: "URL",
  urls: "URLs",
  utc: "UTC",
  uuid: "UUID",
  vcs: "VCS",
  xml: "XML"
};
var TOOL_VERBS = new Set([
  "abort",
  "accept",
  "add",
  "append",
  "apply",
  "approve",
  "archive",
  "assign",
  "block",
  "browse",
  "cancel",
  "change",
  "check",
  "clear",
  "clone",
  "close",
  "commit",
  "compare",
  "complete",
  "configure",
  "connect",
  "convert",
  "copy",
  "create",
  "decline",
  "delete",
  "disable",
  "dismiss",
  "download",
  "duplicate",
  "edit",
  "empty",
  "enable",
  "encrypt",
  "end",
  "execute",
  "export",
  "fetch",
  "finalize",
  "find",
  "follow",
  "force",
  "fork",
  "forward",
  "generate",
  "get",
  "hide",
  "import",
  "insert",
  "invite",
  "join",
  "leave",
  "list",
  "lock",
  "look",
  "lookup",
  "manage",
  "mark",
  "merge",
  "modify",
  "move",
  "open",
  "parse",
  "patch",
  "pause",
  "perform",
  "pin",
  "ping",
  "post",
  "publish",
  "purge",
  "query",
  "read",
  "remove",
  "rename",
  "render",
  "reopen",
  "replace",
  "reply",
  "report",
  "request",
  "rerequest",
  "reserve",
  "reset",
  "restore",
  "restrict",
  "resume",
  "retrieve",
  "return",
  "review",
  "revoke",
  "run",
  "schedule",
  "search",
  "send",
  "set",
  "share",
  "star",
  "start",
  "stop",
  "submit",
  "subscribe",
  "sync",
  "test",
  "transfer",
  "trash",
  "unarchive",
  "unblock",
  "unfollow",
  "unhide",
  "unlock",
  "unpin",
  "unstar",
  "unsubscribe",
  "untrash",
  "update",
  "upload",
  "upsert",
  "validate",
  "verify",
  "watch",
  "write"
]);
var LEADS_A_VERB = new Set(["quick", "re"]);

var SEARCH_TOOLS = "search_tools";
var CALL_FOUND_TOOL = "call_found_tool";

var wholeNames = new Map;
function knowShortenedToolNames(names) {
  for (const [shortened, whole] of Object.entries(names))
    if (typeof whole === "string" && whole)
      wholeNames.set(shortened, whole);
}
function wholeToolName(name) {
  return wholeNames.get(name) ?? name;
}
var toolTitles = new Map;
function knowToolTitles(titles) {
  for (const [name, title] of Object.entries(titles))
    if (typeof title === "string" && title.trim())
      toolTitles.set(name, title);
}
function readToolName(given, running = false) {
  const name = wholeToolName(given);
  const own = ownToolLabel(name, running);
  if (own)
    return { label: own };
  const parts = name.split("__");
  const bare = name.startsWith(OWN_NAMESPACE) ? name.slice(OWN_NAMESPACE.length) : name;
  if (parts.length < 3 || parts[0] !== "mcp")
    return {
      label: wordsOf2(bare).length > 0 ? humanise(bare) : running ? "Using a tool" : "Used a tool"
    };
  const [, rawServer, ...rest] = parts;
  if (rawServer === ROUTINES_APP) {
    const tool = rest.join("__");
    const goal = ownToolLabel(tool, running);
    if (goal)
      return { label: goal };
    const words = Object.hasOwn(ROUTINES_SCREEN_TOOLS, tool) ? ROUTINES_SCREEN_TOOLS[tool] : undefined;
    if (words)
      return { label: running ? words.running : words.done };
  }
  if (rawServer === SETTINGS_APP) {
    const tool = rest.join("__");
    const words = Object.hasOwn(SETTINGS_ELSEWHERE_TOOLS, tool) ? SETTINGS_ELSEWHERE_TOOLS[tool] : Object.hasOwn(SETTINGS_GUIDE_TOOLS, tool) ? SETTINGS_GUIDE_TOOLS[tool] : undefined;
    if (words)
      return { label: running ? words.running : words.done };
  }
  return appToolName(rawServer ?? "", rest.join("__"), toolTitles.get(name));
}
var SETTINGS_GUIDE_TOOLS = {
  how_do_i: {
    running: "Looking up how to do it",
    done: "Looked up how to do it"
  },
  where_do_i_change: {
    running: "Looking up where to change it",
    done: "Looked up where to change it"
  },
  search_openbot_docs: {
    running: "Searching OpenBot's docs",
    done: "Searched OpenBot's docs"
  }
};
var SETTINGS_ELSEWHERE_TOOLS = {
  get_code_from_github: {
    running: "Getting code from GitHub",
    done: "Got code from GitHub"
  },
  save_code_to_github: {
    running: "Saving code to GitHub",
    done: "Saved code to GitHub"
  }
};
var ROUTINES_APP = "routines";
var ROUTINES_SCREEN_TOOLS = {
  run_routine: { running: "Starting a routine", done: "Started a routine" },
  delete_goal: { running: "Deleting a goal", done: "Deleted a goal" },
  list_check_ins: { running: "Checking check-ins", done: "Checked check-ins" },
  update_check_in: {
    running: "Changing a check-in",
    done: "Changed a check-in"
  },
  delete_check_in: {
    running: "Removing a check-in",
    done: "Removed a check-in"
  },
  run_check_in: { running: "Starting a look", done: "Started a look" },
  update_trigger: { running: "Changing a trigger", done: "Changed a trigger" },
  run_trigger_sample: {
    running: "Running a trigger's sample",
    done: "Ran a trigger's sample"
  },
  list_github_event_sources: {
    running: "Checking GitHub repositories",
    done: "Checked GitHub repositories"
  },
  disconnect_github_events: {
    running: "Disconnecting a repository",
    done: "Disconnected a repository"
  }
};
function appToolName(server, tool, title) {
  const given = shownToolTitle(title, tool);
  if (given) {
    const app = connectorName(server);
    return namesApp(given, app) ? { label: given } : { label: given, detail: app };
  }
  const broker = brokeredApp(server);
  const role = researchRoleOfTool(server, tool);
  if (role)
    return { label: RESEARCH_ROLE_LABELS[role] };
  if (broker) {
    const appWords = wordsOf2(broker);
    const toolWords = wordsOf2(tool);
    const brandWords = wordsOf2(connectorName(server));
    let action = toolWords;
    for (const lead of [appWords, brandWords])
      if (action.length > lead.length && lead.every((word, index) => action[index] === word))
        action = action.slice(lead.length);
    return sayingItsApp(nameInWords(humanise(action.join(" "))), server);
  }
  const serverLead = wordsOf2(server);
  const toolLead = wordsOf2(tool);
  if (toolLead.length > serverLead.length && serverLead.every((word, index) => toolLead[index] === word))
    return sayingItsApp(nameInWords(humanise(toolLead.slice(serverLead.length).join(" "))), server);
  const label = humanise(tool);
  const labelWords = label.toLowerCase().split(" ").map(singular);
  const wordsActedOn = labelWords.slice(1);
  const serverWords = wordsOf2(server).map(singular);
  const named = containsPhrase(wordsActedOn, serverWords);
  const said = nameInWords(label);
  return named ? { label: sayingItsApp(said, server).label } : { label: said, detail: connectorName(server) };
}
function sayingItsApp(label, server) {
  const app = connectorName(server);
  if (server === ROUTINES_APP)
    return { label };
  const forms = [wordsOf2(app), wordsOf2(brokeredApp(server) ?? server)].filter((words) => words.length > 0).map((words) => words.map(escaped).join("\\s+"));
  const named = new RegExp(`(?<=\\s)(?:${forms.join("|")})(?=\\s|$)`, "gi");
  const said = label.replace(named, () => app);
  return named.test(label) ? { label: said } : { label, detail: app };
}
function escaped(word) {
  return word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
function connectorName(server) {
  return appName(server);
}
function namedApp(key, titleOf) {
  return appName(key, titleOf?.(key));
}
function approvalPhrase(action, whose, titleOf) {
  const {
    action: words,
    place,
    joiner
  } = approvalParts(action, titleOf, whose);
  if (joiner === null)
    return words;
  return joiner ? `${words} ${joiner} ${place}` : `${words} ${place}`;
}
var SETTINGS_APP = "openbot-settings";
function stopJobsCount(said) {
  if (!said || typeof said !== "object")
    return;
  const held = said;
  const change = held.change && typeof held.change === "object" ? held.change : said;
  const { count, before } = change;
  if (typeof count === "number" && Number.isInteger(count) && count >= 0)
    return count;
  if (before && typeof before === "object" && !Array.isArray(before))
    return Object.keys(before).length;
  return;
}
function settingsAsk(tool, args, target) {
  const asked = args && typeof args === "object" ? args.action : undefined;
  switch (tool) {
    case "update_my_settings":
      return "change your settings";
    case "update_my_bot": {
      const change = target && typeof target === "object" ? target.change : undefined;
      const name = typeof change?.bot?.name === "string" ? change.bot.name.trim() : "";
      return name ? `change ${name}'s settings` : "change a Bot's settings";
    }
    case "update_bot_apps": {
      const change = target && typeof target === "object" ? target.change : undefined;
      const bot = typeof change?.bot?.name === "string" ? change.bot.name.trim() : "";
      const app = typeof change?.app?.name === "string" ? change.app.name.trim() : "";
      const what = `change what ${bot || "a Bot"} can use`;
      return app ? `${what} in ${app}` : what;
    }
    case "set_bot_connector_levels":
    case "add_bot_connector": {
      const change = target && typeof target === "object" ? target.change : undefined;
      const bot = typeof change?.bot?.name === "string" ? change.bot.name.trim() : "";
      const key = args && typeof args === "object" ? args.app : undefined;
      const app = typeof key === "string" && key.trim() ? appName(key) : "";
      if (tool === "add_bot_connector")
        return `add ${app || "a connector"} to ${bot || "a Bot"}`;
      const what = `change what ${bot || "a Bot"} can do`;
      return app ? `${what} in ${app}` : what;
    }
    case "approve_bot_app_request":
    case "decline_bot_app_request": {
      const change = target && typeof target === "object" ? target.change : undefined;
      const bot = typeof change?.bot?.name === "string" ? change.bot.name.trim() : "";
      const key = args && typeof args === "object" ? args.app : undefined;
      const app = typeof key === "string" && key.trim() ? appName(key) : "";
      const verb = tool === "approve_bot_app_request" ? "approve" : "decline";
      return `${verb} the request for ${app || "a connector"} on ${bot || "a Bot"}`;
    }
    case "add_custom_mcp": {
      const change = target && typeof target === "object" ? target.change : undefined;
      const app = typeof change?.app?.name === "string" ? change.app.name.trim() : "";
      return app ? `add ${app} as a connector` : "add an MCP server as a connector";
    }
    case "create_bot":
      return createBotAsk(args, target);
    case "write_skill":
      return writeSkillAsk(target);
    case "save_code_to_github":
      return saveCodeAsk(args, target);
    case "get_code_from_github":
      return "get code from GitHub";
    case "manage_bot":
      return manageBotAsk(asked, botNamed(target), templateNamed(target));
    case "manage_agents":
      return manageAgentsAsk(asked, args, target);
    case "report_a_bug":
      return "send a bug report to OpenBot by CopilotKit";
    case "ask_for_more_time":
      return "ask OpenBot by CopilotKit for more time on your license";
    case "edit_bot_determined_file":
      return determinedFileAsk(asked, args, target);
    case "set_bot_models":
      return `choose which models people can use with ${botAsked(args, target) || "a Bot"}`;
    case "edit_learned_skill":
    case "forget_learned_skill":
    case "move_learned_skill":
      return learnedSkillAsk(tool, args, target);
    case "manage_bot_folders": {
      const bot = botNamed(target);
      return {
        create_folder: "make a folder",
        rename_folder: "rename a folder",
        move_folder: "move a folder",
        delete_folder: "delete a folder",
        move_bot: `move ${bot || "a Bot"} to another folder`
      }[String(asked)] ?? "change your Bot folders";
    }
    case "manage_support_access":
      return {
        turn_on: "turn on support access",
        turn_off: "turn off support access"
      }[String(asked)] ?? "change support access";
    case "share_bot":
      return shareBotAsk(asked, botNamed(target));
    case "manage_bot_model_gateway":
      return modelGatewayAsk(asked, botNamed(target));
    case "manage_bot_sharing": {
      const bot = botNamed(target) || "a Bot";
      return asked === "set_for" ? `change someone's sharing on ${bot}` : `change ${bot === "a Bot" ? "a Bot's" : `${bot}'s`} sharing`;
    }
    case "bot_shared_conversations":
      return {
        join: "join a shared conversation",
        set_private: "change who can see a conversation"
      }[String(asked)] ?? "change a shared conversation";
    case "update_organization_settings":
      return "change your organization's settings";
    case "manage_people":
      return {
        invite: "invite someone to your organization",
        change_role: "change someone's role in your organization",
        remove: "remove someone from your organization",
        cancel_invitation: "cancel an invitation to your organization"
      }[String(asked)] ?? "change people in your organization";
    case "manage_teams":
      return {
        create: "create a team",
        rename: "rename a team",
        move: "move a team",
        add_member: "add someone to a team",
        remove_member: "take someone out of a team",
        leave: "leave a team",
        delete: "delete a team"
      }[String(asked)] ?? "change your organization's teams";
    case "manage_skills": {
      const change = target && typeof target === "object" ? target.change : undefined;
      const bot = typeof change?.bot?.name === "string" ? change.bot.name.trim() : "";
      return {
        give_to_bot: `give ${bot || "a Bot"} a skill`,
        take_from_bot: `take a skill from ${bot || "a Bot"}`,
        set_bots: "choose which Bots offer a skill",
        set_teams: "choose which teams can use a skill",
        delete: "delete a skill",
        save_for_everyone: "write a skill for everyone"
      }[String(asked)] ?? "change skills";
    }
    case "review_learned_skills":
      return {
        approve: "approve and publish a learned skill",
        reject: "reject a proposed skill",
        set_sharing: "change who else's Bots use your skills",
        open_skill: "open a skill to everyone's Bots",
        close_skill: "keep a skill to your own Bots",
        ask_to_share: "ask an admin to share a skill",
        auto_approve: "change how new skills are approved",
        turn_on_learning: "turn on automatic learning",
        turn_off_learning: "turn off automatic learning",
        set_who_approves: "change who approves learned skills",
        approve_sharing: "share a skill with every Bot",
        decline_sharing: "decline sharing a skill",
        learn_now: "look for new skills now"
      }[String(asked)] ?? "change learned skills";
    case "manage_memory": {
      const change = target && typeof target === "object" ? target.change : undefined;
      const bot = typeof change?.bot?.name === "string" ? change.bot.name.trim() : "";
      return {
        update: "change a memory",
        turn_off: "turn off a memory",
        turn_on: "turn on a memory",
        add_source: `let ${bot || "a Bot"} learn from a connector`,
        sync_source: "read a memory source now",
        remove_source: "remove a memory source",
        bring_over: "bring your memory over from another assistant"
      }[String(asked)] ?? "change your memory";
    }
    case "manage_approval_rules": {
      const organization = args && typeof args === "object" ? args.scope === "organization" : false;
      const skip = args && typeof args === "object" ? args.skip : undefined;
      return {
        skip_approvals: skip?.on === true ? "turn on Skip approvals" : skip?.on === false ? "turn off Skip approvals" : "change Skip approvals",
        add: organization ? "add organization approval rules" : "add an approval rule",
        remove: organization ? "remove an organization approval rule" : "remove an approval rule",
        settings: "change your organization's approval settings",
        guidance: "change the guidance for auto-review",
        reset_shared_bot_answers: "make shared Bots ask again",
        remove_conversation_allow: "turn off something you allowed in a conversation"
      }[String(asked)] ?? "change approval rules";
    }
    case "manage_boundaries": {
      const mode = args && typeof args === "object" ? args.mode : undefined;
      return {
        add: "add a boundary",
        remove: "remove a boundary",
        trial_mode: mode === "trial" ? "turn on trial mode for boundaries" : "turn off trial mode for boundaries",
        network_policy: "change where Bot computers can connect"
      }[String(asked)] ?? "change your organization's boundaries";
    }
    case "manage_my_connections": {
      if (asked === "reset_bot_browser" || asked === "sign_out_of_site") {
        const change = target && typeof target === "object" ? target.change : undefined;
        const name = typeof change?.bot?.name === "string" ? change.bot.name.trim() : "";
        if (asked === "sign_out_of_site")
          return name ? `sign ${name} out of a site` : "sign a Bot out of a site";
        return name ? `reset ${name}'s browser` : "reset a Bot's browser";
      }
      return {
        disconnect_app: "disconnect one of your connectors",
        disconnect_account: "disconnect one of your accounts",
        default_account: "change which account your Bots use",
        remove_ai: "remove your own AI",
        default_ai: "change your default AI",
        revoke_api_key: "revoke an API key",
        revoke_vault_key: "remove a key from your Vault",
        delete_saved_login: "delete a saved login",
        disconnect_browser: "disconnect a browser from the Recorder",
        revoke_folder: "take a folder back from a Bot",
        stop_folders: "stop every Bot reading your folders",
        clear_my_browser: "clear your OpenBot browser",
        check_key: "check that a connector's key still works"
      }[String(asked)] ?? "change what you've connected";
    }
    case "manage_my_membership":
      return {
        accept_invitation: "join an organization",
        decline_invitation: "decline an invitation",
        leave_organization: "leave this organization",
        create_organization: "make a new organization"
      }[String(asked)] ?? "change which organizations you're in";
    case "create_my_windows_computer":
      return "create your Windows computer";
    case "manage_chief_of_staff":
      return {
        set_up: "set up your checks across Bots",
        change_coverage: "change which Bots your checks across Bots include",
        change_instructions: "change what matters to you in your checks across Bots",
        reset_instructions: "reset what matters to you in your checks across Bots"
      }[String(asked)] ?? "change your checks across Bots";
    case "manage_tasks_list":
      return {
        mark_done: "mark a task done",
        keep_open: "keep a task open",
        reopen: "reopen a task",
        retry: "try a task again",
        stop: "stop a task",
        dismiss: "dismiss something from review",
        restore: "bring something back to review",
        put_off_request: "save a request for Later",
        bring_back_request: "bring a request back from Later"
      }[String(asked)] ?? "change your Inbox";
    case "stop_jobs": {
      const count = stopJobsCount(target) ?? 0;
      if (count === 1)
        return "stop a job in this conversation";
      return count > 1 ? `stop ${count} jobs in this conversation` : "stop jobs in this conversation";
    }
    case "manage_morning_brief":
      return "change your morning brief";
    case "raise_held_back_item":
      return "raise what your checks across Bots held back";
    case "manage_event_wake_ups":
      return {
        add: "add an event that wakes a proactive check",
        change: "change an event that wakes a proactive check",
        remove: "stop an event waking a proactive check"
      }[String(asked)] ?? "change the events that wake a proactive check";
    case "manage_bot_routines": {
      const bot = botNamed(target) || "a Bot";
      return {
        pause: `pause a routine or trigger on ${bot}`,
        resume: `turn on a routine or trigger on ${bot}`
      }[String(asked)] ?? `change ${bot}'s routines and triggers`;
    }
    case "manage_bot_access": {
      const bot = botNamed(target) || "a Bot";
      return {
        grant: `share ${bot}`,
        remove: `remove someone's access to ${bot}`,
        transfer: `give ${bot} a new owner`
      }[String(asked)] ?? `change who can use ${bot}`;
    }
    case "build_bot_routine": {
      const bot = botNamed(target) || "a Bot";
      return {
        draft: `draft a routine for ${bot}`,
        from_event: `draft a trigger for ${bot} from a connector event`,
        change: `change a routine on ${bot}`,
        test: `test a routine on ${bot}`
      }[String(asked)] ?? `change ${bot}'s routines`;
    }
    case "manage_enterprise_history":
      return {
        sync_now: "sync enterprise history now",
        pause: "pause the hourly enterprise history sync",
        resume: "resume the hourly enterprise history sync",
        disconnect: "disconnect enterprise history"
      }[String(asked)] ?? "change your organization's enterprise history";
    case "manage_conversation":
      return {
        rename: "rename a conversation",
        pin: "pin a conversation to the top of your list",
        unpin: "unpin a conversation",
        delete: "delete a conversation",
        add_person: "add someone to a group conversation",
        remove_person: "take someone out of a group conversation",
        leave: "leave a group conversation"
      }[String(asked)] ?? "change your conversations";
    case "arrange_my_bots":
      return {
        move: "move a Bot in your Bots",
        create_group: "make a group of your Bots",
        rename_group: "rename a group of your Bots",
        fold_group: "fold or unfold a group of your Bots",
        move_group: "move a group of your Bots",
        remove_group: "remove a group of your Bots"
      }[String(asked)] ?? "arrange your Bots";
    case "manage_shared_conversation":
      return {
        start: "start a shared conversation",
        add_person: "add someone to a shared conversation",
        remove_person: "take someone out of a shared conversation",
        add_bot: "add a Bot to a shared conversation",
        remove_bot: "take a Bot out of a shared conversation",
        stop: "stop a Bot's turn",
        answer: "answer a Bot's question",
        approve: "decide what a Bot asked to do"
      }[String(asked)] ?? "change a shared conversation";
    case "manage_app_for_org":
      return {
        approve_request: "approve a request for a connector",
        dismiss_request: "dismiss a request for a connector",
        withdraw_request: "withdraw your request for a connector",
        owner_grants: "change who can give a connector to a Bot",
        every_bot: "change whether every Bot gets a connector",
        account_mode: "change whose account a connector uses",
        turn_off: "turn a connector off for everyone",
        component_bots: "change which Bots can display a component",
        save_component: "save a draft of a component",
        publish_component: "publish or unpublish a component",
        team_grants: "change which teams get a connector"
      }[String(asked)] ?? "change your organization's connectors";
    case "manage_organization":
      return {
        rename: "rename your organization",
        default_ai: "change your organization's default AI",
        revoke_key: "revoke one of your organization's keys",
        reset_computer: "reset a computer",
        update_computer: "update a computer",
        stop_person_computers: "stop someone's computers"
      }[String(asked)] ?? "change your organization";
    default:
      return;
  }
}
function routinesAsk(tool, target) {
  const subject = target && typeof target === "object" ? target.change?.subject : undefined;
  const name = typeof subject?.name === "string" && subject.name.trim() ? `“${subject.name.trim()}”` : null;
  switch (tool) {
    case "run_routine":
      return name ? `run ${name} now` : "run a routine now";
    case "delete_goal":
      return name ? `delete the goal ${name}` : "delete a goal";
    case "update_check_in":
      return name ? `change the check-in ${name}` : "change a check-in";
    case "delete_check_in":
      return name ? `remove the check-in ${name}` : "remove a check-in";
    case "run_check_in":
      return name ? `have ${name} look now` : "have a check-in look now";
    case "update_trigger":
      return name ? `change a trigger on the goal ${name}` : "change a goal's trigger";
    case "run_trigger_sample":
      return name ? `start the goal ${name} with a sample event` : "start a goal with a sample event";
    case "disconnect_github_events":
      return name ? `stop ${name} sending events to your goals` : "stop a repository sending events to your goals";
    default:
      return;
  }
}
function botNamed(target) {
  const change = target && typeof target === "object" ? target.change : undefined;
  return typeof change?.bot?.name === "string" ? change.bot.name.trim() : "";
}
function botAsked(args, target) {
  const named = botNamed(target);
  if (named)
    return named;
  const bot = args && typeof args === "object" ? args.bot : undefined;
  return typeof bot === "string" ? bot.trim() : "";
}
function learnedSkillAsk(tool, args, target) {
  const named = args && typeof args === "object" ? args.skillName : undefined;
  const name = typeof named === "string" ? named.trim() : "";
  const skill = name ? `the learned skill “${name}”` : "a learned skill";
  const bot = botNamed(target);
  const on = bot ? ` on ${bot}` : "";
  if (tool === "edit_learned_skill")
    return `edit ${skill}${on}`;
  if (tool === "move_learned_skill")
    return `move ${skill}${on} to determined/`;
  return `forget ${skill}${on}`;
}
function determinedFileAsk(asked, args, target) {
  const bot = botAsked(args, target);
  const whose = bot ? `${bot}'s` : "a Bot's";
  const path = args && typeof args === "object" ? args.path : undefined;
  if (asked === "delete")
    return `delete a file from ${whose} skills`;
  if (path === "INSTRUCTIONS.md")
    return `change ${whose} instructions`;
  const change = target && typeof target === "object" ? target.change : undefined;
  const skill = typeof path === "string" ? /^skills\/([^/]+)\//.exec(path)?.[1] : undefined;
  const added = change?.before !== undefined && change.before.text === null;
  if (added && typeof path === "string" && path.endsWith("/SKILL.md"))
    return `add a skill to ${bot || "a Bot"}`;
  if (added && skill)
    return `add a file to ${whose} skill ${skill}`;
  return skill ? `change ${whose} skill ${skill}` : `change ${whose} skills`;
}
function manageAgentsAsk(asked, args, target) {
  const change = target && typeof target === "object" ? target.change : undefined;
  const name = typeof change?.before?.name === "string" ? change.before.name.trim() : "";
  const agent = name ? `the agent ${name}` : "an agent";
  const { visibility, mode } = args && typeof args === "object" ? args : { visibility: undefined, mode: undefined };
  switch (asked) {
    case "change":
      return visibility === "public" ? `share ${agent} with everyone's Bots` : `change ${agent}`;
    case "delete":
      return `remove ${agent}`;
    case "set_delegation": {
      const bot = botNamed(target) || "a Bot";
      return mode === "default" ? `put ${bot} back to how it works by default` : `change which agents ${bot} works with`;
    }
    default:
      return "change your agents";
  }
}
function templateNamed(target) {
  const change = target && typeof target === "object" ? target.change : undefined;
  const name = change?.after?.template?.name;
  return typeof name === "string" ? name.trim() : "";
}
function manageBotAsk(action, name, template = "") {
  const bot = name || "a Bot";
  switch (action) {
    case "from_template":
      return template ? `make a new Bot from the ${template} template` : "make a new Bot from a template";
    case "pause":
      return `pause ${bot} for you`;
    case "resume":
      return `start ${bot} again for you`;
    case "pin":
      return `pin ${bot} to your Bots list`;
    case "unpin":
      return `unpin ${bot} from your Bots list`;
    case "hide":
      return `hide ${bot} from your Bots list`;
    case "unhide":
      return `put ${bot} back on your Bots list`;
    case "duplicate":
      return `make your own copy of ${bot}`;
    case "reset":
      return `reset ${bot}`;
    case "delete":
      return `delete ${bot}`;
    case "allow_handoff":
      return `let ${bot} hand work to another Bot`;
    case "stop_handoff":
      return `stop ${bot} handing work to another Bot`;
    case "read_proactivity":
      return `read ${name ? `${name}'s` : "a Bot's"} proactivity`;
    case "teach_proactivity":
      return `teach ${bot} what's worth raising`;
    case "rate_raised":
      return `tell ${bot} whether what it raised was useful`;
    case "turn_proactivity_back_on":
      return `turn ${name ? `${name}'s` : "a Bot's"} proactivity back on`;
    case "stop_handed_work":
      return `stop ${name ? `${name}'s` : "a Bot's"} delegated task`;
    case "restore_computer":
      return `restore ${name ? `${name}'s` : "a Bot's"} computer from a saved copy`;
    case "pause_computer":
      return `pause ${name ? `${name}'s` : "a Bot's"} computer for you`;
    case "resume_computer":
      return `resume ${name ? `${name}'s` : "a Bot's"} computer for you`;
    case "turn_on_computer":
      return `turn on ${name ? `${name}'s` : "a Bot's"} computer`;
    default:
      return `change ${bot}`;
  }
}
function createBotAsk(args, target) {
  const change = target && typeof target === "object" ? target.change : undefined;
  const previewed = change?.after?.bot?.name;
  const asked = args && typeof args === "object" ? args.name : undefined;
  const name = typeof previewed === "string" && previewed.trim() ? previewed.trim() : typeof asked === "string" ? asked.trim() : "";
  return name ? `make a new Bot, ${name}` : "make a new Bot";
}
function writeSkillAsk(target) {
  const change = target && typeof target === "object" ? target.change : undefined;
  const slug = typeof change?.after?.skill?.slug === "string" ? change.after.skill.slug.trim().replace(/^\//, "") : "";
  if (!slug || !change?.before || !("skill" in change.before))
    return "write a skill";
  return change.before.skill ? `change your skill /${slug}` : `write a new skill, /${slug}`;
}
function saveCodeAsk(args, target) {
  const plan = target && typeof target === "object" ? target.change?.after : undefined;
  const asked = args && typeof args === "object" ? args : {};
  const branch = typeof plan?.branch === "string" && plan.branch.trim() ? plan.branch.trim() : typeof asked.branch === "string" ? asked.branch.trim() : "";
  const replaces = plan ? Boolean(plan.replaces) : asked.replaceHistory === true;
  const where = branch ? `save code to ${branch} on GitHub` : "save code to GitHub";
  return replaces ? `${where}, replacing ${branch ? "its" : "a branch's"} history` : where;
}
function shareBotAsk(action, name) {
  const bot = name || "a Bot";
  switch (action) {
    case "publish":
      return `publish ${bot}`;
    case "unpublish":
      return `stop sharing ${bot}`;
    case "assign":
      return `pin ${bot} on a team's Bots lists`;
    case "unassign":
      return `stop pinning ${bot} on a team's Bots lists`;
    default:
      return `change who can use ${bot}`;
  }
}
function modelGatewayAsk(action, name) {
  const bot = name || "a Bot";
  switch (action) {
    case "turn_on":
      return `let ${bot} use this OpenBot's models`;
    case "turn_off":
      return `stop ${bot} using this OpenBot's models`;
    default:
      return `change whether ${bot} uses this OpenBot's models`;
  }
}
var TOOL_TITLE_MAX = 80;
function namesApp(title, app) {
  const words = app.trim().split(/\s+/).filter(Boolean).map(escaped).join("\\s+");
  return words !== "" && new RegExp(`(?:^|\\s)${words}(?=\\s|$)`, "i").test(title);
}
function shownToolTitle(value, name) {
  if (typeof value !== "string")
    return;
  let said = value.replace(/\s+/g, " ").trim();
  if (!said)
    return;
  if (name && said.toLowerCase() === name.toLowerCase())
    return;
  if (!/\s/.test(said) && /[_.]|[a-z]-[a-z]/i.test(said))
    return;
  if (said.length > TOOL_TITLE_MAX) {
    const cut = said.slice(0, TOOL_TITLE_MAX);
    const space = cut.lastIndexOf(" ");
    said = `${(space > TOOL_TITLE_MAX / 2 ? cut.slice(0, space) : cut).trim()}…`;
  }
  return said;
}
function approvalParts(action, titleOf, whose) {
  if (action.toolRef.startsWith(`${SETTINGS_APP}/`)) {
    const ask = settingsAsk(action.toolRef.slice(SETTINGS_APP.length + 1), action.args, action.target);
    if (ask)
      return { action: ask, place: connectorName(SETTINGS_APP), joiner: null };
  }
  if (action.toolRef.startsWith(`${ROUTINES_APP}/`)) {
    const ask = routinesAsk(action.toolRef.slice(ROUTINES_APP.length + 1), action.target);
    if (ask)
      return { action: ask, place: "", joiner: null };
  }
  if (action.toolRef === PRIVATE_SHARE_TOOL_REF) {
    const { audience, handOff } = action.args ?? {};
    if (typeof handOff === "string" && handOff.trim())
      return { action: "hand this to", place: handOff.trim(), joiner: "" };
    const label = typeof audience === "string" ? audience.trim() : "";
    const bot = anotherPersonsBot(action.scope, label);
    if (bot)
      return {
        action: "share your private information with",
        place: bot.said,
        joiner: ""
      };
    const sent = /^([^\s:]+):\s+(.+)$/.exec(label);
    if (sent?.[1] && sent[2])
      return {
        action: `share private information with ${sent[2]}`,
        place: namedApp(sent[1], titleOf),
        joiner: "on"
      };
    return {
      action: "share private information with",
      place: label && !label.includes(":") ? label : "other people",
      joiner: ""
    };
  }
  if (action.toolRef === ARTIFACT_SHARE_TOOL_REF)
    return {
      action: artifactShareAsk(action.args, action.target),
      place: "",
      joiner: null
    };
  if (action.toolRef === ARTIFACT_MANAGE_TOOL_REF)
    return {
      action: artifactManageAsk(action.args, action.target),
      place: "",
      joiner: null
    };
  if (action.toolRef === ARTIFACT_COMMENT_TOOL_REF)
    return {
      action: artifactCommentAsk(action.args, action.target),
      place: "",
      joiner: null
    };
  if (action.toolRef === HANDOFF_TOOL_REF)
    return { action: "ask", place: action.scope, joiner: "" };
  const slash = action.toolRef.indexOf("/");
  const app = action.toolRef.slice(0, slash);
  if (slash > 0 && app === action.scope) {
    const { label, detail } = appToolName(app, action.toolRef.slice(slash + 1), action.toolTitle);
    const words = lowerFirst(label);
    const place = appName(app, titleOf?.(app) ?? action.appTitle);
    const said = detail === undefined && place !== app && label.includes(place);
    return {
      action: action.account ? `${words} from ${action.account}` : words,
      place,
      joiner: said ? null : "on"
    };
  }
  const browser = browserAction(action.toolRef, action.target);
  if (browser)
    return { action: browser, place: action.scope, joiner: "on" };
  const own = ownToolAttempt(action.toolRef.replace(/^host\//, "host_"));
  const words = own ? lowerFirst(own) : action.toolRef.replace(/^computer_|^host\//, "").replaceAll("_", " ");
  if (action.toolRef.startsWith("host/")) {
    const file = folderFile(action.target);
    const folder = folderName(action.target);
    if (file)
      return {
        action: words,
        place: inFolder(file, folder) ?? file,
        joiner: ""
      };
    if (folder)
      return { action: words, place: folder, joiner: "in" };
  }
  const path = computerFile(action.target);
  if (path)
    return { action: words, place: path, joiner: "" };
  if (action.toolRef.startsWith("computer_") && action.scope === "workspace")
    return {
      action: words,
      place: whose ? `${whose}'s computer` : "its computer",
      joiner: "on"
    };
  return { action: words, place: action.scope, joiner: "on" };
}
var INTERNAL_ARGS = new Set([
  "ref",
  "snapshotId",
  "toolCallId",
  "signal",
  "contentDigest"
]);
function internalArg(key) {
  return INTERNAL_ARGS.has(key) || key.startsWith("__");
}
function placeholderArg(key, value) {
  if (typeof value !== "string")
    return false;
  const said = value.trim().toLowerCase();
  const words = keyWords(key).toLowerCase().split(" ");
  if (said === "me" || said === "self" || said === "@me")
    return words.some((word) => ["user", "owner", "account", "person", "sender", "author", "id"].includes(word));
  return said === "primary" && words.includes("calendar");
}
function messageTime(key, value) {
  if (typeof value !== "string" || !/^\d{9,11}\.\d{1,9}$/.test(value.trim()))
    return;
  const last = wordsOf2(key).at(-1);
  if (last !== "ts" && last !== "timestamp")
    return;
  return formatDateTime(Number.parseFloat(value) * 1000, MESSAGE_TIME, "en-US") || undefined;
}
var MESSAGE_TIME = {
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit"
};
var PRIVATE_SHARE_TOOL_REF = "openbot/share_private_information";
var HANDOFF_TOOL_REF = "bot/message_bot";
function anotherPersonsBot(scope, label) {
  if (!scope.startsWith("handoff:") || !label)
    return;
  const named = /^(.+)'s Bot “.+”$/.exec(label);
  if (named?.[1])
    return { said: label, owner: named[1] };
  return { said: `someone else's Bot “${label}”`, owner: undefined };
}
function shareWords(action) {
  if (action.toolRef !== PRIVATE_SHARE_TOOL_REF)
    return;
  const share = action.args ?? {};
  const text = typeof share.preview === "string" && share.preview.trim() ? share.preview : undefined;
  const kind = action.target?.kind;
  const scope = action.scope ?? (kind === "handoff" ? `handoff:${String(action.target.id ?? "")}` : "");
  const label = typeof share.audience === "string" ? share.audience.trim() : "";
  const bot = anotherPersonsBot(scope, label);
  if (!bot)
    return { caption: undefined, text, forBot: false };
  const reader = bot.owner ?? "That Bot's owner";
  const read = `${reader} can read the instructions it gets, which may include things from your private conversations.`;
  const caption = typeof share.handOff === "string" && share.handOff.trim() ? `This hands the work to ${bot.said}. ${read}` : `This asks that Bot to do part of the work for you. ${read}`;
  return { caption, text, forBot: true };
}
function approvalDetails(args) {
  if (!args || typeof args !== "object" || Array.isArray(args))
    return [];
  return Object.entries(args).flatMap(([key, value]) => {
    if (internalArg(key) || value === undefined || value === null || placeholderArg(key, value))
      return [];
    const text = messageTime(key, value) ?? readableValue(value);
    if (!text)
      return [];
    const words = keyWords(key);
    const label = words ? upperFirst(words) : key;
    return [{ label, value: text }];
  });
}
function keyWords(key) {
  return wordsOf2(key).map((word) => ACRONYMS[word] ?? word).join(" ");
}
function upperFirst(text) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
var STRUCTURE_KEYS = new Set(["type", "style", "emoji", "verbatim"]);
function readableValue(value, depth = 0) {
  if (value === undefined || value === null || depth > 6)
    return "";
  if (typeof value === "string")
    return value === CUT ? "" : value;
  if (typeof value === "boolean")
    return value ? "Yes" : "No";
  if (typeof value === "number")
    return String(value);
  if (Array.isArray(value)) {
    if (value.length > 0 && value.every(operationOf))
      return operationLines(value, depth).join(`
`);
    const flat = value.every((entry) => typeof entry !== "object" || entry === null);
    return value.map((entry) => readableValue(entry, depth + 1)).filter(Boolean).join(flat ? ", " : `
`);
  }
  if (typeof value === "object") {
    if (!carriesWords(value, undefined, depth))
      return settingLines(value, depth).join(`
`);
    return Object.entries(value).filter(([key]) => !STRUCTURE_KEYS.has(key) && !internalArg(key)).map(([, entry]) => readableValue(entry, depth + 1)).filter(Boolean).join(`
`);
  }
  return "";
}
var CUT = "…";
function carriesWords(value, key, depth) {
  if (depth > 6)
    return false;
  if (typeof value === "string")
    return /\s/.test(value.trim()) || key !== undefined && value !== CUT && wordsOf2(key).some((word) => MESSAGE_WORDS.has(word) || TITLE_WORDS.has(word));
  if (Array.isArray(value))
    return value.some((entry) => carriesWords(entry, key, depth + 1));
  if (value && typeof value === "object")
    return Object.entries(value).some(([name, entry]) => !STRUCTURE_KEYS.has(name) && !internalArg(name) && carriesWords(entry, name, depth + 1));
  return false;
}
function known(value, depth = 0) {
  if (value === undefined || value === null || depth > 6)
    return false;
  if (typeof value === "string")
    return value !== CUT && value !== "";
  if (Array.isArray(value))
    return value.some((entry) => known(entry, depth + 1));
  if (typeof value === "object")
    return Object.entries(value).some(([key, entry]) => !internalArg(key) && known(entry, depth + 1));
  return true;
}
function codeWords(text) {
  return /^[A-Z][A-Z\d]*(?:_[A-Z\d]+)+$/.test(text) ? wordsOf2(text).join(" ") : text;
}
function namesFields(key) {
  return wordsOf2(key).some((word) => word === "fields" || word === "mask");
}
function fieldNames(text) {
  let flat = text.replace(/\s+/g, "");
  for (let pass = 0;pass < 4 && flat.includes("("); pass++)
    flat = flat.replace(/[\w.]+\(([^()]*)\)/g, "$1");
  if (!/^[A-Za-z*][\w.*]*(?:,[A-Za-z*][\w.*]*)*$/.test(flat))
    return text;
  const names = flat.split(",").map((path) => path.split(".").pop() ?? "").map((leaf) => leaf === "*" ? "everything" : wordsOf2(leaf).join(" ")).filter(Boolean);
  return [...new Set(names)].join(", ");
}
function settingOf(key, value, depth, keepUnknown) {
  if (internalArg(key) || value === undefined || value === null)
    return;
  if (key === "type")
    return typeof value === "string" && known(value) ? { label: codeWords(value), detail: "", nested: false } : undefined;
  if (STRUCTURE_KEYS.has(key))
    return;
  const label = keyWords(key);
  if (!known(value) && !keepUnknown)
    return;
  const leaves = typeof value !== "object" || Object.values(value).every((entry) => typeof entry !== "object" || entry === null);
  if (depth > 6 || leaves && !known(value))
    return { label, detail: "", nested: false };
  if (typeof value === "string")
    return {
      label,
      detail: namesFields(key) ? fieldNames(value) : /\s/.test(value.trim()) ? `“${value.trim()}”` : codeWords(value),
      nested: false
    };
  if (typeof value === "boolean")
    return { label, detail: value ? "yes" : "no", nested: false };
  if (typeof value === "number")
    return { label, detail: String(value), nested: false };
  return {
    label,
    detail: settingsPhrase(value, depth, keepUnknown),
    nested: true
  };
}
function phraseOf(setting) {
  if (!setting)
    return "";
  if (!setting.detail)
    return setting.label;
  if (!setting.label)
    return setting.detail;
  return setting.nested ? `${setting.label} (${setting.detail})` : `${setting.label} ${setting.detail}`;
}
function settingsPhrase(value, depth, keepUnknown) {
  if (depth > 6)
    return "";
  if (Array.isArray(value))
    return value.map((entry) => settingsPhrase(entry, depth + 1, keepUnknown)).filter(Boolean).join("; ");
  if (value && typeof value === "object")
    return Object.entries(value).map(([key, entry]) => phraseOf(settingOf(key, entry, depth + 1, keepUnknown))).filter(Boolean).join(", ");
  if (!known(value))
    return "";
  if (typeof value === "string")
    return codeWords(value);
  if (typeof value === "boolean")
    return value ? "yes" : "no";
  return String(value);
}
function settingLines(value, depth) {
  return Object.entries(value).flatMap(([key, entry]) => {
    const setting = settingOf(key, entry, depth + 1, true);
    if (!setting)
      return [];
    const label = upperFirst(setting.label);
    return [setting.detail ? `${label}: ${setting.detail}` : label];
  });
}
function operationOf(entry) {
  if (!entry || typeof entry !== "object" || Array.isArray(entry))
    return;
  const keys = Object.keys(entry);
  if (keys.length !== 1)
    return;
  const name = keys[0] ?? "";
  const body = entry[name];
  if (wordsOf2(name).length < 2 || !body || typeof body !== "object" || Array.isArray(body))
    return;
  return [name, body];
}
function operationLines(value, depth) {
  const counted = new Map;
  for (const entry of value) {
    const operation = operationOf(entry);
    if (!operation)
      continue;
    const [name, body] = operation;
    const fields = Object.entries(body).find(([key, field]) => namesFields(key) && typeof field === "string");
    const detail = typeof fields?.[1] === "string" ? fieldNames(fields[1]) : settingsPhrase(body, depth + 2, false);
    const line = detail ? `${humanise(name)}: ${detail}` : humanise(name);
    counted.set(line, (counted.get(line) ?? 0) + 1);
  }
  return [...counted].map(([line, times]) => times > 1 ? `${line} (${times} times)` : line);
}
var WHERE_WORDS = new Set([
  "to",
  "cc",
  "bcc",
  "recipient",
  "recipients",
  "attendee",
  "attendees",
  "invitee",
  "invitees",
  "guest",
  "guests",
  "channel",
  "conversation",
  "chat",
  "thread",
  "user",
  "users",
  "email",
  "emails",
  "parent",
  "folder",
  "calendar",
  "spreadsheet",
  "sheet",
  "document",
  "doc",
  "database",
  "page",
  "repo",
  "repository",
  "project",
  "board",
  "list",
  "team",
  "workspace",
  "destination",
  "path"
]);
var MESSAGE_WORDS = new Set([
  "text",
  "message",
  "body",
  "content",
  "markdown",
  "html",
  "comment",
  "blocks"
]);
var TITLE_WORDS = new Set(["subject", "title", "summary", "name"]);
function actionSummary(args) {
  const where = [];
  const title = [];
  const rest = [];
  const messages = [];
  if (!args || typeof args !== "object" || Array.isArray(args))
    return { where, title, message: undefined, rest };
  for (const [key, value] of Object.entries(args)) {
    const [line] = approvalDetails({ [key]: value });
    if (!line)
      continue;
    const words = wordsOf2(key);
    const which = words.at(-1) === "ts" || words.at(-1) === "timestamp";
    if (!which && words.some((word) => MESSAGE_WORDS.has(word)))
      messages.push(plainText(line.value));
    else if (words.some((word) => WHERE_WORDS.has(word)))
      where.push(line);
    else if (words.some((word) => TITLE_WORDS.has(word)))
      title.push(line);
    else
      rest.push(line);
  }
  return {
    where,
    title,
    message: messages.filter(Boolean).join(`

`) || undefined,
    rest
  };
}
function plainText(text) {
  if (!/<\/?[a-z][^>]*>/i.test(text))
    return text;
  return text.replace(/<(br|\/p|\/div|\/li|\/h\d)\s*\/?>/gi, `
`).replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\n{3,}/g, `

`).trim();
}
function isAppToolAction(action) {
  const slash = action.toolRef.indexOf("/");
  return slash > 0 && action.toolRef.slice(0, slash) === action.scope && action.toolRef !== PRIVATE_SHARE_TOOL_REF && !action.toolRef.startsWith(`${SETTINGS_APP}/`);
}
function approvalItemOf(target) {
  if (!target || typeof target !== "object" || Array.isArray(target))
    return;
  const item = target.item;
  return item && typeof item === "object" && !Array.isArray(item) ? item : undefined;
}
var ACRONYMS = {
  url: "URL",
  id: "ID",
  ts: "message"
};
var BROWSER_ACTIONS = {
  computer_navigate: "open a page",
  computer_click: "click",
  computer_type: "fill in a field",
  computer_key: "press a key",
  computer_scroll: "scroll the page"
};
var CONTROL_WORDS = {
  link: "link",
  button: "button",
  checkbox: "checkbox",
  radio: "option",
  option: "option",
  tab: "tab",
  menuitem: "menu item",
  switch: "switch",
  textbox: "field",
  searchbox: "search field",
  combobox: "list"
};
function browserAction(toolRef, target) {
  const own = ownBrowserAction(toolRef, target);
  if (own)
    return own;
  const base = BROWSER_ACTIONS[toolRef];
  if (!base)
    return;
  const element = target && typeof target === "object" ? target.element : undefined;
  const name = typeof element?.name === "string" ? element.name.replace(/\s+/g, " ").trim() : "";
  const role = typeof element?.role === "string" ? CONTROL_WORDS[element.role] : undefined;
  if (toolRef === "computer_click") {
    if (name)
      return `click ${role ? `the ${role} ` : ""}“${clipName(name)}”`;
    return role ? `click ${/^[aeiou]/.test(role) ? "an" : "a"} ${role}` : base;
  }
  if (toolRef === "computer_type" && name)
    return `fill in “${clipName(name)}”`;
  return base;
}
function ownBrowserAction(toolRef, target) {
  if (!toolRef.startsWith("own-browser/"))
    return;
  const action = toolRef.slice("own-browser/".length);
  const element = target && typeof target === "object" ? target.element : undefined;
  const name = typeof element?.name === "string" ? element.name.replace(/\s+/g, " ").trim() : "";
  const role = typeof element?.role === "string" ? CONTROL_WORDS[element.role] : undefined;
  if (action === "click") {
    if (name)
      return `click ${role ? `the ${role} ` : ""}“${clipName(name)}” in your browser`;
    return "click in your browser";
  }
  if (action === "type")
    return name ? `fill in “${clipName(name)}” in your browser` : "type in your browser";
  return "use your browser";
}
function clipName(name) {
  const chars = Array.from(name);
  return chars.length > 60 ? `${chars.slice(0, 59).join("")}…` : name;
}
function computerFile(target) {
  if (!target || typeof target !== "object")
    return;
  const { filePath } = target;
  return typeof filePath === "string" && filePath.trim() ? filePath : undefined;
}
function inFolder(file, folder) {
  if (file && folder)
    return `${file} in ${folder}`;
  if (folder)
    return `in ${folder}`;
  return file || undefined;
}
function folderFile(target) {
  if (!target || typeof target !== "object")
    return;
  const { relativePath } = target;
  return typeof relativePath === "string" && relativePath.trim() && relativePath !== "." ? relativePath : undefined;
}
function folderName(target) {
  if (!target || typeof target !== "object")
    return;
  const { displayName } = target;
  return typeof displayName === "string" && displayName.trim() ? displayName : undefined;
}
function goalTools(names) {
  return {
    [names.create]: { running: "Creating a goal", done: "Created a goal" },
    [names.list]: { running: "Checking goals", done: "Checked goals" },
    [names.update]: { running: "Updating a goal", done: "Updated a goal" },
    [names.report]: {
      running: "Recording progress",
      done: "Recorded progress"
    },
    [names.run]: { running: "Starting a goal", done: "Started a goal" },
    [names.pause]: { running: "Pausing a goal", done: "Paused a goal" },
    [names.resume]: { running: "Resuming a goal", done: "Resumed a goal" },
    [names.complete]: {
      running: "Marking a goal complete",
      done: "Marked a goal complete"
    }
  };
}
var OWN_TOOLS = {
  [SHOW_APP_ACCESS_TOOL]: {
    running: "Checking connector access",
    done: "Checked connector access",
    answersTheModel: true
  },
  [CURRENT_TIME_TOOL]: {
    running: "Checking the time",
    done: "Checked the time",
    answersTheModel: true
  },
  [WEB_FETCH_TOOL]: {
    running: "Reading a web page",
    done: "Read a web page",
    attempted: "Read a web page",
    failed: "Didn't read a web page"
  },
  [READ_GUIDE_TOOL]: {
    running: "Checking how to do this",
    done: "Checked how to do this",
    answersTheModel: true
  },
  [LOAD_SKILL_TOOL]: {
    running: "Using a skill",
    done: "Used a skill",
    answersTheModel: true
  },
  [SEARCH_TOOLS]: {
    running: "Looking for a tool",
    done: "Looked for a tool",
    answersTheModel: true
  },
  openbot_find_tools_to_add: {
    running: "Looking for a connector to add",
    done: "Looked for a connector to add",
    answersTheModel: true
  },
  openbot_deferred_placeholder: {
    running: "Getting a tool ready",
    done: "Got a tool ready",
    attempted: "Use a tool it hadn't loaded",
    failed: "Didn't use a tool it hadn't loaded",
    answersTheModel: true
  },
  [CALL_FOUND_TOOL]: {
    running: "Using a tool it found",
    done: "Used a tool it found",
    attempted: "Use a tool it found",
    failed: "Couldn't use a tool it found",
    answersTheModel: true
  },
  [RECALL_EARLIER_RESULTS]: {
    running: "Rereading an earlier result",
    done: "Reread an earlier result",
    answersTheModel: true
  },
  [READ_ATTACHMENT_TOOL]: {
    running: "Reading an attached file",
    done: "Read an attached file",
    answersTheModel: true
  },
  [READ_RESULT_PART]: {
    running: "Reading the next part of an answer",
    done: "Read the next part of an answer"
  },
  ToolSearch: {
    running: "Looking for a tool",
    done: "Looked for a tool",
    answersTheModel: true
  },
  ask_person: { running: "Asking you", done: "Asked you" },
  message_bot: { running: "Asking another Bot", done: "Asked another Bot" },
  [SUBAGENT_TOOL]: { running: "Working on a subtask", done: "Ran a subtask" },
  [READ_BOT_FINDINGS_TOOL]: {
    running: "Reading what your Bots found",
    done: "Read what your Bots found"
  },
  openbot_read_in_flight: {
    running: "Reading what's under way",
    done: "Read what's under way"
  },
  [DELEGATE_TOOL]: { running: "Starting a task", done: "Started a task" },
  [FOLLOW_UP_TOOL]: {
    running: "Telling a task more",
    done: "Told a task more"
  },
  [STOP_TOOL]: { running: "Stopping a task", done: "Stopped a task" },
  openbot_read_open_jobs: {
    running: "Checking open tasks",
    done: "Checked open tasks"
  },
  [WHICH_JOB_TOOL]: {
    running: "Asking which task you mean",
    done: "Asked which task you mean"
  },
  [REACT_TOOL]: { running: "Reacting", done: "Reacted" },
  [LINK_TOOL]: {
    running: "Finding the task thread",
    done: "Found the task thread"
  },
  ask_agent: { running: "Asking the Bot", done: "Asked the Bot" },
  [ARTIFACT_CREATE_TOOL]: {
    running: "Making an artifact",
    done: "Made an artifact",
    attempted: "Make an artifact",
    failed: "Didn't make an artifact"
  },
  [ARTIFACT_EDIT_TOOL]: {
    running: "Editing an artifact",
    done: "Edited an artifact",
    attempted: "Edit an artifact",
    failed: "Didn't edit the artifact"
  },
  [ARTIFACT_REWRITE_TOOL]: {
    running: "Rewriting an artifact",
    done: "Rewrote an artifact",
    attempted: "Rewrite an artifact",
    failed: "Didn't rewrite the artifact"
  },
  [ARTIFACT_PATCH_TOOL]: {
    running: "Updating an artifact",
    done: "Updated an artifact",
    attempted: "Update an artifact",
    failed: "Didn't update the artifact"
  },
  [ARTIFACT_RENAME_TOOL]: {
    running: "Renaming an artifact",
    done: "Renamed an artifact",
    attempted: "Rename an artifact",
    failed: "Didn't rename the artifact"
  },
  [ARTIFACT_READ_TOOL]: {
    running: "Reading an artifact",
    done: "Read an artifact"
  },
  [ARTIFACT_LIST_TOOL]: {
    running: "Looking through artifacts",
    done: "Looked through artifacts"
  },
  [ARTIFACT_VERSIONS_TOOL]: {
    running: "Checking an artifact's versions",
    done: "Checked an artifact's versions"
  },
  [ARTIFACT_RESTORE_TOOL]: {
    running: "Restoring a version",
    done: "Restored a version",
    attempted: "Restore a version",
    failed: "Didn't restore the version"
  },
  [ARTIFACT_EXPORT_TOOL]: {
    running: "Making a file",
    done: "Made a file",
    attempted: "Make a file",
    failed: "Didn't make the file"
  },
  [ARTIFACT_SHARE_TOOL]: {
    running: "Sharing an artifact",
    done: "Shared an artifact",
    attempted: "Share an artifact",
    failed: "Didn't share the artifact"
  },
  [ARTIFACT_PIN_TOOL]: {
    running: "Pinning an artifact",
    done: "Pinned an artifact",
    attempted: "Pin an artifact",
    failed: "Didn't pin the artifact"
  },
  [ARTIFACT_MANAGE_TOOL]: {
    running: "Working on an artifact",
    done: "Worked on an artifact",
    attempted: "Change an artifact",
    failed: "Didn't change the artifact"
  },
  [ARTIFACT_COMMENTS_READ_TOOL]: {
    running: "Reading comments",
    done: "Read comments"
  },
  [ARTIFACT_COMMENT_REPLY_TOOL]: {
    running: "Replying to a comment",
    done: "Replied to a comment",
    attempted: "Reply to a comment",
    failed: "Didn't reply to the comment"
  },
  [ARTIFACT_COMMENT_RESOLVE_TOOL]: {
    running: "Resolving a comment",
    done: "Resolved a comment",
    attempted: "Resolve a comment",
    failed: "Didn't resolve the comment"
  },
  [ARTIFACT_COMMENT_TOOL]: {
    running: "Commenting on an artifact",
    done: "Commented on an artifact",
    attempted: "Comment on an artifact",
    failed: "Didn't change the comments"
  },
  copilotkit_load_skill: { running: "Using a skill", done: "Used a skill" },
  copilotkit_read_skill_file: {
    running: "Reading a file from a skill",
    done: "Read a file from a skill"
  },
  list_skills: {
    running: "Checking existing skills",
    done: "Checked existing skills"
  },
  read_skill: { running: "Reading a skill", done: "Read a skill" },
  list_skill_tools: {
    running: "Checking available tools",
    done: "Checked available tools"
  },
  save_skill: { running: "Proposing a skill", done: "Proposed a skill" },
  render_ui: {
    running: "Drawing an interface",
    done: "Drew an interface",
    attempted: "Draw an interface",
    failed: "Didn't draw an interface"
  },
  read_ui_guide: {
    running: "Getting ready to draw",
    done: "Got ready to draw",
    answersTheModel: true
  },
  list_bots: {
    running: "Checking existing Bots",
    done: "Checked existing Bots"
  },
  read_bot: {
    running: "Reading a Bot's instructions",
    done: "Read a Bot's instructions"
  },
  list_bot_skills: {
    running: "Checking available skills",
    done: "Checked available skills"
  },
  save_bot: { running: "Proposing a new Bot", done: "Proposed a new Bot" },
  recall_personal_memory: {
    running: "Checking its memory of you",
    done: "Checked its memory of you"
  },
  remember_personal_fact: {
    running: "Saving a memory",
    done: "Saved a memory"
  },
  save_observed_memory: {
    running: "Noting something about you",
    done: "Noted something about you"
  },
  form_memory: {
    running: "Noting something about you",
    done: "Noted something about you"
  },
  forget_personal_memory: {
    running: "Forgetting a memory",
    done: "Forgot a memory"
  },
  schedule_follow_up: {
    running: "Scheduling a follow-up",
    done: "Scheduled a follow-up"
  },
  list_follow_ups: {
    running: "Checking follow-ups",
    done: "Checked follow-ups"
  },
  cancel_follow_up: {
    running: "Cancelling a follow-up",
    done: "Cancelled a follow-up"
  },
  [OFFER_CHECK_IN_TOOL]: {
    running: "Offering a check-in",
    done: "Offered a check-in"
  },
  suggest_next_step: {
    running: "Suggesting a next step",
    done: "Suggested a next step"
  },
  clear_next_step: {
    running: "Clearing a next step",
    done: "Cleared a next step"
  },
  openbot_hold_back_next_step: {
    running: "Holding back a next step",
    done: "Held back a next step"
  },
  openbot_post_morning_brief: {
    running: "Writing the morning brief",
    done: "Wrote the morning brief"
  },
  openbot_morning_brief: {
    running: "Posting the morning brief",
    done: "Morning brief"
  },
  [RUN_PAUSED_TOOL]: {
    running: "Pausing to check with you",
    done: "Paused to check with you"
  },
  openbot_look_raised: {
    running: "Posting what the look found",
    done: "What the look found"
  },
  ...goalTools({
    create: "create_goal",
    list: "list_goals",
    update: "update_goal",
    report: "report_goal_progress",
    run: "run_goal",
    pause: "pause_goal",
    resume: "resume_goal",
    complete: "complete_goal"
  }),
  ...goalTools({
    create: "create_responsibility",
    list: "list_responsibilities",
    update: "update_responsibility",
    report: "report_responsibility_progress",
    run: "run_responsibility",
    pause: "pause_responsibility",
    resume: "resume_responsibility",
    complete: "complete_responsibility"
  }),
  computer_navigate: { running: "Opening page", done: "Opened page" },
  computer_read: { running: "Reading page", done: "Read page" },
  computer_snapshot: { running: "Inspecting page", done: "Inspected page" },
  computer_click: { running: "Clicking on page", done: "Clicked on page" },
  computer_type: { running: "Filling in field", done: "Filled in field" },
  computer_key: { running: "Pressing key", done: "Pressed key" },
  computer_scroll: { running: "Scrolling page", done: "Scrolled page" },
  computer_screenshot: {
    running: "Taking a screenshot",
    done: "Took a screenshot"
  },
  openbot_browser_console_messages: {
    running: "Reading the page's console",
    done: "Read the page's console"
  },
  openbot_browser_network_requests: {
    running: "Checking the page's requests",
    done: "Checked the page's requests"
  },
  openbot_browser_network_request: {
    running: "Reading a request",
    done: "Read a request"
  },
  openbot_own_browser_open: {
    running: "Opening a page in your browser",
    done: "Opened a page in your browser",
    attempted: "Open a page in your browser",
    failed: "Didn't open a page in your browser"
  },
  openbot_own_browser_read: {
    running: "Reading a page in your browser",
    done: "Read a page in your browser",
    attempted: "Read a page in your browser",
    failed: "Didn't read a page in your browser"
  },
  openbot_own_browser_click: {
    running: "Clicking in your browser",
    done: "Clicked in your browser",
    attempted: "Click in your browser",
    failed: "Didn't click in your browser"
  },
  openbot_own_browser_type: {
    running: "Typing in your browser",
    done: "Typed in your browser",
    attempted: "Type in your browser",
    failed: "Didn't type in your browser"
  },
  desktop_list_windows: {
    running: "Listing windows",
    done: "Listed windows",
    attempted: "List windows",
    failed: "Didn't list windows"
  },
  desktop_snapshot: {
    running: "Inspecting window",
    done: "Inspected window",
    attempted: "Inspect window",
    failed: "Didn't inspect window"
  },
  desktop_screenshot: {
    running: "Taking a screenshot",
    done: "Took a screenshot",
    attempted: "Take a screenshot",
    failed: "Didn't take a screenshot"
  },
  desktop_launch_app: {
    running: "Opening program",
    done: "Opened program",
    attempted: "Open program",
    failed: "Didn't open program"
  },
  desktop_focus_window: {
    running: "Switching window",
    done: "Switched window",
    attempted: "Switch window",
    failed: "Didn't switch window"
  },
  desktop_click: {
    running: "Clicking in window",
    done: "Clicked in window",
    attempted: "Click in window",
    failed: "Didn't click in window"
  },
  desktop_type: {
    running: "Filling in field",
    done: "Filled in field",
    attempted: "Fill in field",
    failed: "Didn't fill in field"
  },
  desktop_key: {
    running: "Pressing key",
    done: "Pressed key",
    attempted: "Press key",
    failed: "Didn't press key"
  },
  desktop_scroll: {
    running: "Scrolling window",
    done: "Scrolled window",
    attempted: "Scroll window",
    failed: "Didn't scroll window"
  },
  computer_list_files: {
    running: "Listing files",
    done: "Listed files",
    attempted: "List files"
  },
  computer_read_file: {
    running: "Reading a file",
    done: "Read a file",
    attempted: "Read a file",
    subject: "path"
  },
  computer_write_file: {
    running: "Saving a file",
    done: "Saved a file",
    attempted: "Save a file",
    subject: "path"
  },
  computer_send_file: {
    running: "Sending a file",
    done: "Sent a file",
    attempted: "Send a file",
    subject: "path"
  },
  [SEND_FILE_CONTENTS_TOOL]: {
    running: "Sending a file",
    done: "Sent a file",
    attempted: "Send a file",
    failed: "Didn't send a file"
  },
  [UPDATE_PLAN_TOOL]: {
    running: "Updating the plan",
    done: "Updated the plan",
    answersTheModel: true
  },
  [GENERATE_IMAGE_TOOL]: {
    running: "Making an image",
    done: "Made an image",
    attempted: "Make an image",
    failed: "Didn't make an image"
  },
  computer_run_command: {
    running: "Running a command",
    done: "Ran a command",
    attempted: "Run a command"
  },
  host_list_folders: {
    running: "Checking your folders",
    done: "Checked your folders",
    attempted: "Check your folders"
  },
  host_list_files: {
    running: "Listing files",
    done: "Listed files",
    attempted: "List files"
  },
  host_read_file: {
    running: "Reading a file",
    done: "Read a file",
    attempted: "Read a file",
    subject: "path"
  },
  host_write_file: {
    running: "Saving a file",
    done: "Saved a file",
    attempted: "Save a file",
    subject: "path"
  },
  host_run_command: {
    running: "Running a command",
    done: "Ran a command",
    attempted: "Run a command"
  },
  computer_request_help: {
    running: "Asking you for help",
    done: "Asked you for help"
  },
  computer_request_secret: {
    running: "Waiting for you to fill in a field",
    done: "Asked you to fill in a field"
  },
  computer_request_sign_in: {
    running: "Waiting for you to sign in",
    done: "Asked you to sign in"
  },
  report_refusal: {
    running: "Noting a declined request",
    done: "Noted a declined request"
  }
};
var OWN_TOOL_NAMES = Object.keys(OWN_TOOLS);
var OWN_NAMESPACE = "openbot_";
function ownToolLabel(name, running = false) {
  const own = Object.hasOwn(OWN_TOOLS, name) ? OWN_TOOLS[name] : undefined;
  if (!own)
    return null;
  return running ? own.running : own.done;
}
function ownToolAttempt(name) {
  const own = Object.hasOwn(OWN_TOOLS, name) ? OWN_TOOLS[name] : undefined;
  return own?.attempted ?? null;
}
function ownToolFailedLabel(name) {
  const own = Object.hasOwn(OWN_TOOLS, name) ? OWN_TOOLS[name] : undefined;
  return own?.failed ?? null;
}
function singular(word) {
  return word.endsWith("s") ? word.slice(0, -1) : word;
}
function humanise(tool) {
  const words = wordsOf2(tool).join(" ");
  if (words.length === 0)
    return tool;
  return words.charAt(0).toUpperCase() + words.slice(1);
}
function wordsOf2(text) {
  return text.replace(/[_-]+/g, " ").replace(/([a-z\d])([A-Z])/g, "$1 $2").replace(/([A-Z]+)(?![A-Z]s(?![a-z]))([A-Z][a-z])/g, "$1 $2").trim().toLowerCase().split(" ").filter((word) => word.length > 0);
}
function containsPhrase(haystack, needle) {
  if (needle.length === 0)
    return false;
  for (let start = 0;start + needle.length <= haystack.length; start++) {
    if (needle.every((word, offset) => haystack[start + offset] === word))
      return true;
  }
  return false;
}
var ALREADY_FETCHED_OPENING = "Already fetched earlier in this run";
var STEER_MARK = "[OpenBot: you are repeating yourself]";
var UNSEEN_CARD_OPENING = "No card is shown to the person for this.";
var SHOWN_CARD_OPENING = "Shown to the person as a card above your reply:";
var GUIDE_TOOLS_OPENING = "The tools this answer names are not among the tools you can call directly:";
var ALREADY_FETCHED = /^\s*Already fetched earlier in this run\b[^\n]*\n*/;
var GUIDE_TOOLS_NOTE = /\n+The tools this answer names are not among the tools you can call directly:[\s\S]*$/;
var STEER_NOTE = /\s*\[OpenBot: you are repeating yourself\][^\n]*\s*$/;
var UNSEEN_CARD_NOTE = /\s*No card is shown to the person for this\.[^\n]*\s*$/;
var SHOWN_CARD_ON_OUTCOME = /^((?:Ran|Partly ran|Already done): [^\n]*?) Shown to the person as a card above your reply:[^\n]*/;
var SHOWN_CARD_NOTE = /\s*Shown to the person as a card above your reply:[^\n]*\s*$/;
var NOTE_FIELD = "openbot_note";
function withoutNotes(text, card = true) {
  const outer = text.replace(ALREADY_FETCHED, "").replace(STEER_NOTE, "").replace(GUIDE_TOOLS_NOTE, "");
  if (!card)
    return outer;
  return withoutNoteField(outer) ?? outer.replace(SHOWN_CARD_ON_OUTCOME, "$1").replace(SHOWN_CARD_NOTE, "").replace(UNSEEN_CARD_NOTE, "");
}
function withoutNoteField(text) {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{"))
    return;
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    return;
  const { [NOTE_FIELD]: note, ...answer } = parsed;
  return typeof note === "string" && (note.startsWith(UNSEEN_CARD_OPENING) || note.startsWith(SHOWN_CARD_OPENING)) ? JSON.stringify(answer) : text;
}
function encodedString(text) {
  const trimmed = text.trim();
  if (!trimmed.startsWith('"'))
    return;
  try {
    const parsed = JSON.parse(trimmed);
    return typeof parsed === "string" ? parsed : undefined;
  } catch {
    return;
  }
}
function withoutOpenBotNotes(text) {
  if (!text.includes(ALREADY_FETCHED_OPENING) && !text.includes(STEER_MARK) && !text.includes(UNSEEN_CARD_OPENING) && !text.includes(SHOWN_CARD_OPENING) && !text.includes(GUIDE_TOOLS_OPENING))
    return text;
  const whole = encodedString(text);
  if (whole !== undefined) {
    const inner = withoutNotes(whole);
    return inner === whole ? text : JSON.stringify(inner);
  }
  const outer = withoutNotes(text, false);
  const after = encodedString(outer);
  if (after === undefined)
    return withoutNotes(outer);
  const inner = withoutNotes(after);
  return inner === after ? outer : JSON.stringify(inner);
}

function desktopStepEnding(name, answer) {
  if (!name.startsWith("desktop_") || answer === undefined)
    return null;
  const said = withoutOpenBotNotes(answer).trim();
  if (said.startsWith("Error: "))
    return "failed";
  let parsed;
  try {
    parsed = JSON.parse(said);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object")
    return null;
  const outcome = parsed;
  if (outcome.ok !== false)
    return null;
  if (outcome.outcome === "unknown")
    return "unknown";
  return outcome.starting === true ? "starting" : "failed";
}
var SOURCES = {
  github: "GitHub",
  linear: "Linear",
  sentry: "Sentry",
  pagerduty: "PagerDuty",
  slack: "Slack",
  email: "Email",
  webhook: "Webhook",
  manual: "Manual",
  schedule: "Schedule"
};
var OWN_EVENTS = {
  github: {
    "check_run.completed": "A GitHub check finishes",
    "check_suite.completed": "GitHub checks finish",
    "workflow_run.completed": "A GitHub workflow run finishes",
    "issues.opened": "A GitHub issue opens",
    "issues.closed": "A GitHub issue closes",
    "issues.reopened": "A GitHub issue reopens",
    "issues.labeled": "A GitHub issue is labeled",
    "issues.assigned": "A GitHub issue is assigned",
    "issue_comment.created": "Someone comments on GitHub",
    "pull_request.opened": "A GitHub pull request opens",
    "pull_request.closed": "A GitHub pull request closes",
    "pull_request.reopened": "A GitHub pull request reopens",
    "pull_request.ready_for_review": "A GitHub pull request is ready for review",
    "pull_request.review_requested": "Someone asks for a GitHub review",
    "pull_request_review.submitted": "Someone reviews a GitHub pull request",
    push: "Someone pushes to GitHub",
    "release.published": "A GitHub release is published"
  },
  slack: {
    message: "A Slack message arrives",
    app_mention: "Someone mentions the Bot in Slack",
    reaction_added: "Someone reacts in Slack"
  },
  linear: {
    "Issue.create": "A Linear issue is created",
    "Issue.update": "A Linear issue changes",
    "Comment.create": "Someone comments in Linear"
  },
  sentry: {
    "issue.created": "Sentry finds a new issue",
    "issue.resolved": "A Sentry issue is resolved",
    "error.created": "Sentry records an error"
  },
  pagerduty: {
    "incident.triggered": "A PagerDuty incident starts",
    "incident.acknowledged": "A PagerDuty incident is acknowledged",
    "incident.resolved": "A PagerDuty incident is resolved"
  },
  email: { received: "An email arrives" },
  manual: { requested: "You ask" }
};
var APP_EVENTS = {
  GMAIL_NEW_GMAIL_MESSAGE: "A new email arrives in Gmail",
  GMAIL_EMAIL_SENT_TRIGGER: "An email is sent from Gmail",
  OUTLOOK_MESSAGE_TRIGGER: "A new email arrives in Outlook",
  OUTLOOK_SENT_MESSAGE_TRIGGER: "An email is sent from Outlook",
  OUTLOOK_EVENT_TRIGGER: "An event is added to the Outlook calendar",
  SLACK_RECEIVE_MESSAGE: "A new message arrives in Slack",
  SLACK_CHANNEL_MESSAGE_RECEIVED: "A message is posted in a Slack channel",
  SLACK_DIRECT_MESSAGE_RECEIVED: "Someone sends a direct message in Slack",
  SLACK_REACTION_ADDED: "Someone reacts to a message in Slack",
  GOOGLECALENDAR_GOOGLE_CALENDAR_EVENT_CREATED_TRIGGER: "An event is added to Google Calendar",
  GOOGLECALENDAR_GOOGLE_CALENDAR_EVENT_UPDATED_TRIGGER: "An event changes in Google Calendar",
  GOOGLECALENDAR_EVENT_STARTING_SOON_TRIGGER: "An event is about to start in Google Calendar",
  GOOGLECALENDAR_EVENT_CANCELED_DELETED_TRIGGER: "An event is canceled in Google Calendar",
  GOOGLECALENDAR_ATTENDEE_RESPONSE_CHANGED_TRIGGER: "Someone answers an invitation in Google Calendar",
  GOOGLEDRIVE_FILE_CREATED_TRIGGER: "A new file is added to Google Drive",
  GOOGLEDRIVE_FILE_UPDATED_TRIGGER: "A file changes in Google Drive",
  GOOGLEDRIVE_COMMENT_ADDED_TRIGGER: "Someone comments on a file in Google Drive",
  GOOGLESHEETS_NEW_ROWS_TRIGGER: "New rows are added in Google Sheets",
  GITHUB_ISSUE_COMMENT_CREATED_TRIGGER: "Someone comments on a GitHub issue",
  GITHUB_ISSUE_CREATED_TRIGGER: "A GitHub issue opens",
  GITHUB_ISSUE_ASSIGNED_TO_ME_TRIGGER: "A GitHub issue is assigned to you",
  GITHUB_PULL_REQUEST_CREATED: "A GitHub pull request opens",
  GITHUB_PULL_REQUEST_REVIEW_SUBMITTED_TRIGGER: "Someone reviews a GitHub pull request",
  GITHUB_COMMIT_EVENT: "Someone pushes a commit to GitHub",
  HUBSPOT_CONTACT_CREATED_TRIGGER: "A new contact is added in HubSpot",
  HUBSPOT_DEAL_STAGE_UPDATED_TRIGGER: "A deal moves stage in HubSpot",
  LINEAR_ISSUE_CREATED_TRIGGER: "A Linear issue is created",
  LINEAR_ISSUE_UPDATED_TRIGGER: "A Linear issue changes",
  LINEAR_COMMENT_EVENT_TRIGGER: "Someone comments in Linear",
  JIRA_ISSUE_CREATED: "A Jira issue is created",
  JIRA_ISSUE_UPDATED: "A Jira issue changes",
  JIRA_COMMENT_CREATED: "Someone comments in Jira",
  NOTION_PAGE_CREATED: "A page is created in Notion",
  NOTION_COMMENT_CREATED: "Someone comments in Notion",
  ASANA_TASK_CREATED: "A new task is created in Asana",
  ASANA_TASK_COMMENT_ADDED: "Someone comments on a task in Asana"
};
var TRIGGER_SLUG = /^[A-Z0-9]+(_[A-Z0-9]+)+$/;
var squashed = (text) => text.toLowerCase().replace(/[^a-z0-9]/g, "");
function appOf(from, slug) {
  const words = slug.split("_");
  const wanted = from ? squashed(from) : null;
  let taken = 1;
  if (wanted) {
    for (let count = 1;count <= words.length; count += 1)
      if (squashed(words.slice(0, count).join("")) === wanted) {
        taken = count;
        break;
      }
  }
  const key = from && !/[A-Z\s]/.test(from) ? from : (words[0] ?? "").toLowerCase();
  const name = from && /[A-Z\s]/.test(from) ? from : vendorName(from ?? key);
  return { name, rest: words.slice(taken) };
}
var keepsCase = (word) => /[A-Z].*[A-Z]/.test(word) || /\d/.test(word) || word.includes("/");
var BRAND_WORDS = new Set([
  "google",
  "microsoft",
  "gmail",
  "outlook",
  "slack"
]);
var ABBREVIATIONS = new Set([
  "pr",
  "readme",
  "sms",
  "cql",
  "url",
  "hris",
  "api",
  "ci",
  "crm"
]);
function sentence(words) {
  return words.map((word, index) => {
    const lower = word.toLowerCase();
    const previous = (words[index - 1] ?? "").toLowerCase();
    if (ABBREVIATIONS.has(lower))
      return word.toUpperCase();
    const plain = keepsCase(word) || BRAND_WORDS.has(lower) || previous === "google" || previous === "microsoft" ? word.charAt(0).toUpperCase() + word.slice(1) : lower;
    return index === 0 ? plain.charAt(0).toUpperCase() + plain.slice(1) : plain;
  }).join(" ");
}
function withoutApp(words, app) {
  const named = app.split(/\s+/).map(squashed);
  const out = [];
  for (let index = 0;index < words.length; ) {
    const run = words.slice(index, index + named.length).map(squashed);
    const singular = run.map((word) => word.replace(/s$/, ""));
    const same = (list) => list.length === named.length && list.every((word, at) => word === named[at] || word === named[at]?.replace(/s$/, ""));
    if (same(run) || same(singular))
      index += named.length;
    else {
      out.push(words[index]);
      index += 1;
    }
  }
  return out;
}
function appEvent(from, slug, published) {
  const { name: app, rest } = appOf(from, slug);
  const given = published?.trim() ?? "";
  let words = given && !TRIGGER_SLUG.test(given) ? given.replace(/\s*trigger$/i, "").split(/\s+/) : rest.filter((word) => word !== "TRIGGER").map((word) => word.toLowerCase());
  words = withoutApp(words.filter((word) => !/^(composio|trigger)$/i.test(word)), app);
  if (words.length > 1 && /^event$/i.test(words.at(-1)))
    words.pop();
  while (words.length > 0 && /^(in|on|to|from|for|at)$/i.test(words.at(-1)))
    words.pop();
  if (words.length === 0)
    return `An event in ${app}`;
  return `${sentence(words)} in ${app}`;
}
function eventName(from, eventType, published) {
  const type = eventType.trim();
  const origin = from && !/^(app|connector)$/i.test(from) ? from : null;
  if (Object.hasOwn(APP_EVENTS, type))
    return APP_EVENTS[type];
  if (TRIGGER_SLUG.test(type))
    return appEvent(origin, type, published ?? undefined);
  if (!origin)
    return !type || type === "*" ? "Any event from a connector" : "An event from a connector";
  const source = squashed(origin);
  const name = SOURCES[source] ?? vendorName(origin);
  if (!type || type === "*")
    return `Any ${name} event arrives`;
  const own = OWN_EVENTS[source]?.[type];
  if (own)
    return own;
  return `${/^[AEIOU]/i.test(name) ? "An" : "A"} ${name} event arrives`;
}
function eventWords(from, stored) {
  return /\s/.test(stored.trim()) ? stored : eventName(from, stored);
}
var LIVE_CHECK_IN_FRAME = [
  "This is a check-in your person just asked for, and they are watching this conversation now.",
  "Do the check-in in this turn. What you raise with suggest_next_step appears here as cards they can start with one press."
];
var PREFIX = [...LIVE_CHECK_IN_FRAME, "", ""].join(`
`);
function readLiveCheckIn(text) {
  if (!text.startsWith(PREFIX))
    return null;
  return text.slice(PREFIX.length);
}
var CHIEF_OF_STAFF_DEFAULT = {
  briefTime: "08:00",
  briefWeekdays: [1, 2, 3, 4, 5],
  intervalMinutes: 240
};
var CHIEF_OF_STAFF_SCHEDULES = [
  { minutes: 60, label: "Every hour" },
  { minutes: 240, label: "Every 4 hours" },
  { minutes: 720, label: "Twice a day" },
  { minutes: 1440, label: "Once a day" }
];
function scheduleWords(minutes) {
  const known = CHIEF_OF_STAFF_SCHEDULES.find((schedule) => schedule.minutes === minutes);
  if (known)
    return known.label.toLowerCase();
  if (minutes % 60 === 0)
    return `every ${minutes / 60} hours`;
  return `every ${minutes} minutes`;
}
function clockWords(time) {
  const [hours = "0", minutes = "00"] = time.split(":");
  return `${Number(hours)}:${minutes}`;
}
var DAY_NAMES = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday"
];
function daysWords(weekdays) {
  const days = [...weekdays].sort().join(",");
  if (days === "1,2,3,4,5")
    return "on weekdays";
  if (days === "1,2,3,4,5,6,7")
    return "every day";
  return `on ${weekdays.map((day) => DAY_NAMES[day - 1]).join(", ")}`;
}
var CHIEF_OF_STAFF_DEFAULT_WORDS = `a morning brief at ${clockWords(CHIEF_OF_STAFF_DEFAULT.briefTime)} your time ${daysWords(CHIEF_OF_STAFF_DEFAULT.briefWeekdays)}, then ${scheduleWords(CHIEF_OF_STAFF_DEFAULT.intervalMinutes)}`;
var CHIEF_OF_STAFF_WHAT_IT_IS = `One Bot that hears from all your Bots and brings you what needs you: ${CHIEF_OF_STAFF_DEFAULT_WORDS}, or on the schedule you choose.`;
function scheduleChoiceLabel(minutes) {
  const label = CHIEF_OF_STAFF_SCHEDULES.find((schedule) => schedule.minutes === minutes)?.label ?? `Every ${minutes} minutes`;
  return minutes === CHIEF_OF_STAFF_DEFAULT.intervalMinutes ? `${label} (default)` : label;
}
function namesWords(names) {
  if (names.length <= 1)
    return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}
function looksCount(count) {
  if (count === 0)
    return "No looks";
  return count === 1 ? "1 look" : `${count} looks`;
}
var pressed = (look) => look.chiefOfStaff === false ? "Run now" : "Look now";
function eventPhrase(event) {
  const words = eventWords(event.app, event.name);
  const app = appName(event.app);
  return words.includes(app) ? `an event: ${words}` : `an event in ${app}: ${words}`;
}
function lookWakeSentence(look) {
  const { wake } = look;
  if (look.kind === "event_check")
    return wake.event ? `Checked ${eventPhrase(wake.event)}.` : "Checked an event in one of your connectors.";
  switch (wake.source) {
    case "schedule":
      return "Looked on its schedule.";
    case "brief":
      return "Looked for your morning brief.";
    case "run_now":
      return `Looked because you pressed ${pressed(look)}.`;
    case "event":
      return wake.event ? `Looked for ${eventPhrase(wake.event)}.` : "Looked for an event in one of your connectors.";
    case "bot_report": {
      const names = (wake.fromBots ?? []).map((bot) => bot.name);
      return names.length > 0 ? `Looked because ${namesWords(names)} reported something.` : "Looked because a Bot reported something.";
    }
    case "in_flight": {
      const title = wake.inFlight?.title?.trim();
      return title ? `Looked because something under way changed: ${title}.` : "Looked because something under way changed.";
    }
    default:
      return "Looked.";
  }
}
var items = (count) => count === 1 ? "1 item" : `${count} items`;
function lookReadSentence(look) {
  if (look.kind === "event_check")
    return null;
  const { reads } = look;
  if (reads.apps.length > 0) {
    const [first, ...rest] = reads.apps;
    const parts = [
      `${items(first?.count ?? 0)} from ${first?.app ?? ""}`,
      ...rest.map((app) => `${app.count} from ${app.app}`)
    ];
    return `Read ${namesWords(parts)}.`;
  }
  return reads.total > 0 ? `Read ${items(reads.total)}.` : null;
}
function lookCostSentence(look) {
  if (look.round && !look.round.lead)
    return "Cost no look. It was part of its Chief of Staff's round.";
  if (look.looks === 0)
    return "Cost no look.";
  if (look.runNow)
    return look.looks === 1 ? `Counted as 1 look for ${pressed(look)}, not a scheduled one.` : `Counted as ${look.looks} looks for ${pressed(look)}, not scheduled ones.`;
  return `Counted as ${looksCount(look.looks).toLowerCase()}.`;
}
function lookSentences(look) {
  return [
    lookWakeSentence(look),
    lookReadSentence(look),
    lookCostSentence(look)
  ].filter(Boolean).join(" ");
}
var timezone_default = {
  version: {
    _number: "$Revision$"
  },
  keyword: {
    u: {
      tz: {
        _description: "Time zone key",
        _alias: "timezone",
        adalv: {
          _description: "Andorra",
          _alias: "Europe/Andorra"
        },
        aedxb: {
          _description: "Dubai, United Arab Emirates",
          _alias: "Asia/Dubai"
        },
        afkbl: {
          _description: "Kabul, Afghanistan",
          _alias: "Asia/Kabul"
        },
        aganu: {
          _description: "Antigua",
          _alias: "America/Antigua"
        },
        aiaxa: {
          _description: "Anguilla",
          _alias: "America/Anguilla"
        },
        altia: {
          _description: "Tirane, Albania",
          _alias: "Europe/Tirane"
        },
        amevn: {
          _description: "Yerevan, Armenia",
          _alias: "Asia/Yerevan"
        },
        ancur: {
          _description: "Curaçao",
          _alias: "America/Curacao",
          _region: "CW"
        },
        aolad: {
          _description: "Luanda, Angola",
          _alias: "Africa/Luanda"
        },
        aqams: {
          _deprecated: true,
          _description: "Amundsen-Scott Station, South Pole",
          _preferred: "aqmcm"
        },
        aqcas: {
          _description: "Casey Station, Bailey Peninsula",
          _alias: "Antarctica/Casey"
        },
        aqdav: {
          _description: "Davis Station, Vestfold Hills",
          _alias: "Antarctica/Davis"
        },
        aqddu: {
          _description: "Dumont d'Urville Station, Terre Adélie",
          _alias: "Antarctica/DumontDUrville"
        },
        aqmaw: {
          _description: "Mawson Station, Holme Bay",
          _alias: "Antarctica/Mawson"
        },
        aqmcm: {
          _description: "McMurdo Station, Ross Island",
          _alias: "Antarctica/McMurdo Antarctica/South_Pole"
        },
        aqplm: {
          _description: "Palmer Station, Anvers Island",
          _alias: "Antarctica/Palmer"
        },
        aqrot: {
          _description: "Rothera Station, Adelaide Island",
          _alias: "Antarctica/Rothera"
        },
        aqsyw: {
          _description: "Syowa Station, East Ongul Island",
          _alias: "Antarctica/Syowa"
        },
        aqtrl: {
          _description: "Troll Station, Queen Maud Land",
          _alias: "Antarctica/Troll",
          _since: "26"
        },
        aqvos: {
          _description: "Vostok Station, Lake Vostok",
          _alias: "Antarctica/Vostok"
        },
        arbue: {
          _description: "Buenos Aires, Argentina",
          _alias: "America/Buenos_Aires America/Argentina/Buenos_Aires",
          _iana: "America/Argentina/Buenos_Aires"
        },
        arcor: {
          _description: "Córdoba, Argentina",
          _alias: "America/Cordoba America/Argentina/Cordoba America/Rosario",
          _iana: "America/Argentina/Cordoba"
        },
        arctc: {
          _description: "Catamarca, Argentina",
          _alias: "America/Catamarca America/Argentina/Catamarca America/Argentina/ComodRivadavia",
          _iana: "America/Argentina/Catamarca"
        },
        arirj: {
          _description: "La Rioja, Argentina",
          _alias: "America/Argentina/La_Rioja"
        },
        arjuj: {
          _description: "Jujuy, Argentina",
          _alias: "America/Jujuy America/Argentina/Jujuy",
          _iana: "America/Argentina/Jujuy"
        },
        arluq: {
          _description: "San Luis, Argentina",
          _alias: "America/Argentina/San_Luis"
        },
        armdz: {
          _description: "Mendoza, Argentina",
          _alias: "America/Mendoza America/Argentina/Mendoza",
          _iana: "America/Argentina/Mendoza"
        },
        arrgl: {
          _description: "Río Gallegos, Argentina",
          _alias: "America/Argentina/Rio_Gallegos"
        },
        arsla: {
          _description: "Salta, Argentina",
          _alias: "America/Argentina/Salta"
        },
        artuc: {
          _description: "Tucumán, Argentina",
          _alias: "America/Argentina/Tucuman"
        },
        aruaq: {
          _description: "San Juan, Argentina",
          _alias: "America/Argentina/San_Juan"
        },
        arush: {
          _description: "Ushuaia, Argentina",
          _alias: "America/Argentina/Ushuaia"
        },
        asppg: {
          _description: "Pago Pago, American Samoa",
          _alias: "Pacific/Pago_Pago Pacific/Samoa US/Samoa"
        },
        atvie: {
          _description: "Vienna, Austria",
          _alias: "Europe/Vienna"
        },
        auadl: {
          _description: "Adelaide, Australia",
          _alias: "Australia/Adelaide Australia/South"
        },
        aubhq: {
          _description: "Broken Hill, Australia",
          _alias: "Australia/Broken_Hill Australia/Yancowinna"
        },
        aubne: {
          _description: "Brisbane, Australia",
          _alias: "Australia/Brisbane Australia/Queensland"
        },
        audrw: {
          _description: "Darwin, Australia",
          _alias: "Australia/Darwin Australia/North"
        },
        aueuc: {
          _description: "Eucla, Australia",
          _alias: "Australia/Eucla"
        },
        auhba: {
          _description: "Hobart, Australia",
          _alias: "Australia/Hobart Australia/Tasmania Australia/Currie"
        },
        aukns: {
          _deprecated: true,
          _description: "Currie, Australia",
          _preferred: "auhba"
        },
        auldc: {
          _description: "Lindeman Island, Australia",
          _alias: "Australia/Lindeman"
        },
        auldh: {
          _description: "Lord Howe Island, Australia",
          _alias: "Australia/Lord_Howe Australia/LHI"
        },
        aumel: {
          _description: "Melbourne, Australia",
          _alias: "Australia/Melbourne Australia/Victoria"
        },
        aumqi: {
          _description: "Macquarie Island Station, Macquarie Island",
          _alias: "Antarctica/Macquarie",
          _since: "1.8.1"
        },
        auper: {
          _description: "Perth, Australia",
          _alias: "Australia/Perth Australia/West"
        },
        ausyd: {
          _description: "Sydney, Australia",
          _alias: "Australia/Sydney Australia/ACT Australia/Canberra Australia/NSW"
        },
        awaua: {
          _description: "Aruba",
          _alias: "America/Aruba"
        },
        azbak: {
          _description: "Baku, Azerbaijan",
          _alias: "Asia/Baku"
        },
        basjj: {
          _description: "Sarajevo, Bosnia and Herzegovina",
          _alias: "Europe/Sarajevo"
        },
        bbbgi: {
          _description: "Barbados",
          _alias: "America/Barbados"
        },
        bddac: {
          _description: "Dhaka, Bangladesh",
          _alias: "Asia/Dhaka Asia/Dacca"
        },
        bebru: {
          _description: "Brussels, Belgium",
          _alias: "Europe/Brussels CET MET"
        },
        bfoua: {
          _description: "Ouagadougou, Burkina Faso",
          _alias: "Africa/Ouagadougou"
        },
        bgsof: {
          _description: "Sofia, Bulgaria",
          _alias: "Europe/Sofia"
        },
        bhbah: {
          _description: "Bahrain",
          _alias: "Asia/Bahrain"
        },
        bibjm: {
          _description: "Bujumbura, Burundi",
          _alias: "Africa/Bujumbura"
        },
        bjptn: {
          _description: "Porto-Novo, Benin",
          _alias: "Africa/Porto-Novo"
        },
        bmbda: {
          _description: "Bermuda",
          _alias: "Atlantic/Bermuda"
        },
        bnbwn: {
          _description: "Brunei",
          _alias: "Asia/Brunei"
        },
        bolpb: {
          _description: "La Paz, Bolivia",
          _alias: "America/La_Paz"
        },
        bqkra: {
          _description: "Bonaire, Sint Estatius and Saba",
          _alias: "America/Kralendijk",
          _since: "21"
        },
        braux: {
          _description: "Araguaína, Brazil",
          _alias: "America/Araguaina"
        },
        brbel: {
          _description: "Belém, Brazil",
          _alias: "America/Belem"
        },
        brbvb: {
          _description: "Boa Vista, Brazil",
          _alias: "America/Boa_Vista"
        },
        brcgb: {
          _description: "Cuiabá, Brazil",
          _alias: "America/Cuiaba"
        },
        brcgr: {
          _description: "Campo Grande, Brazil",
          _alias: "America/Campo_Grande"
        },
        brern: {
          _description: "Eirunepé, Brazil",
          _alias: "America/Eirunepe"
        },
        brfen: {
          _description: "Fernando de Noronha, Brazil",
          _alias: "America/Noronha Brazil/DeNoronha"
        },
        brfor: {
          _description: "Fortaleza, Brazil",
          _alias: "America/Fortaleza"
        },
        brmao: {
          _description: "Manaus, Brazil",
          _alias: "America/Manaus Brazil/West"
        },
        brmcz: {
          _description: "Maceió, Brazil",
          _alias: "America/Maceio"
        },
        brpvh: {
          _description: "Porto Velho, Brazil",
          _alias: "America/Porto_Velho"
        },
        brrbr: {
          _description: "Rio Branco, Brazil",
          _alias: "America/Rio_Branco America/Porto_Acre Brazil/Acre"
        },
        brrec: {
          _description: "Recife, Brazil",
          _alias: "America/Recife"
        },
        brsao: {
          _description: "São Paulo, Brazil",
          _alias: "America/Sao_Paulo Brazil/East"
        },
        brssa: {
          _description: "Bahia, Brazil",
          _alias: "America/Bahia"
        },
        brstm: {
          _description: "Santarém, Brazil",
          _alias: "America/Santarem"
        },
        bsnas: {
          _description: "Nassau, Bahamas",
          _alias: "America/Nassau"
        },
        btthi: {
          _description: "Thimphu, Bhutan",
          _alias: "Asia/Thimphu Asia/Thimbu"
        },
        bwgbe: {
          _description: "Gaborone, Botswana",
          _alias: "Africa/Gaborone"
        },
        bymsq: {
          _description: "Minsk, Belarus",
          _alias: "Europe/Minsk"
        },
        bzbze: {
          _description: "Belize",
          _alias: "America/Belize"
        },
        cacfq: {
          _description: "Creston, Canada",
          _alias: "America/Creston",
          _since: "21.0.1"
        },
        caedm: {
          _description: "Edmonton, Canada",
          _alias: "America/Edmonton Canada/Mountain America/Yellowknife"
        },
        caffs: {
          _deprecated: true,
          _description: "Rainy River, Canada",
          _preferred: "cawnp"
        },
        cafne: {
          _description: "Fort Nelson, Canada",
          _alias: "America/Fort_Nelson",
          _since: "29"
        },
        caglb: {
          _description: "Glace Bay, Canada",
          _alias: "America/Glace_Bay"
        },
        cagoo: {
          _description: "Goose Bay, Canada",
          _alias: "America/Goose_Bay"
        },
        cahal: {
          _description: "Halifax, Canada",
          _alias: "America/Halifax Canada/Atlantic"
        },
        caiql: {
          _description: "Iqaluit, Canada",
          _alias: "America/Iqaluit America/Pangnirtung"
        },
        camon: {
          _description: "Moncton, Canada",
          _alias: "America/Moncton"
        },
        camtr: {
          _deprecated: true,
          _description: "Montreal, Canada",
          _preferred: "cator"
        },
        canpg: {
          _deprecated: true,
          _description: "Nipigon, Canada",
          _preferred: "cator"
        },
        capnt: {
          _deprecated: true,
          _description: "Pangnirtung, Canada",
          _preferred: "caiql"
        },
        careb: {
          _description: "Resolute, Canada",
          _alias: "America/Resolute"
        },
        careg: {
          _description: "Regina, Canada",
          _alias: "America/Regina Canada/East-Saskatchewan Canada/Saskatchewan"
        },
        casjf: {
          _description: "St. John's, Canada",
          _alias: "America/St_Johns Canada/Newfoundland"
        },
        cathu: {
          _deprecated: true,
          _description: "Thunder Bay, Canada",
          _preferred: "cator"
        },
        cator: {
          _description: "Toronto, Canada",
          _alias: "America/Toronto America/Montreal Canada/Eastern America/Nipigon America/Thunder_Bay"
        },
        cavan: {
          _description: "Vancouver, Canada",
          _alias: "America/Vancouver Canada/Pacific"
        },
        cawnp: {
          _description: "Winnipeg, Canada",
          _alias: "America/Winnipeg Canada/Central America/Rainy_River"
        },
        caybx: {
          _description: "Blanc-Sablon, Canada",
          _alias: "America/Blanc-Sablon"
        },
        caycb: {
          _description: "Cambridge Bay, Canada",
          _alias: "America/Cambridge_Bay"
        },
        cayda: {
          _description: "Dawson, Canada",
          _alias: "America/Dawson"
        },
        caydq: {
          _description: "Dawson Creek, Canada",
          _alias: "America/Dawson_Creek"
        },
        cayek: {
          _description: "Rankin Inlet, Canada",
          _alias: "America/Rankin_Inlet"
        },
        cayev: {
          _description: "Inuvik, Canada",
          _alias: "America/Inuvik"
        },
        cayxy: {
          _description: "Whitehorse, Canada",
          _alias: "America/Whitehorse Canada/Yukon"
        },
        cayyn: {
          _description: "Swift Current, Canada",
          _alias: "America/Swift_Current"
        },
        cayzf: {
          _deprecated: true,
          _description: "Yellowknife, Canada",
          _preferred: "caedm"
        },
        cayzs: {
          _description: "Atikokan, Canada",
          _alias: "America/Coral_Harbour America/Atikokan",
          _iana: "America/Atikokan"
        },
        cccck: {
          _description: "Cocos (Keeling) Islands",
          _alias: "Indian/Cocos"
        },
        cdfbm: {
          _description: "Lubumbashi, Democratic Republic of the Congo",
          _alias: "Africa/Lubumbashi"
        },
        cdfih: {
          _description: "Kinshasa, Democratic Republic of the Congo",
          _alias: "Africa/Kinshasa"
        },
        cfbgf: {
          _description: "Bangui, Central African Republic",
          _alias: "Africa/Bangui"
        },
        cgbzv: {
          _description: "Brazzaville, Republic of the Congo",
          _alias: "Africa/Brazzaville"
        },
        chzrh: {
          _description: "Zurich, Switzerland",
          _alias: "Europe/Zurich"
        },
        ciabj: {
          _description: "Abidjan, Côte d'Ivoire",
          _alias: "Africa/Abidjan"
        },
        ckrar: {
          _description: "Rarotonga, Cook Islands",
          _alias: "Pacific/Rarotonga"
        },
        clcxq: {
          _description: "Aysén Region, Chile",
          _alias: "America/Coyhaique",
          _since: "48"
        },
        clipc: {
          _description: "Easter Island, Chile",
          _alias: "Pacific/Easter Chile/EasterIsland"
        },
        clpuq: {
          _description: "Punta Arenas, Chile",
          _alias: "America/Punta_Arenas",
          _since: "31"
        },
        clscl: {
          _description: "Santiago, Chile",
          _alias: "America/Santiago Chile/Continental"
        },
        cmdla: {
          _description: "Douala, Cameroon",
          _alias: "Africa/Douala"
        },
        cnckg: {
          _deprecated: true,
          _description: "Chongqing, China",
          _preferred: "cnsha"
        },
        cnhrb: {
          _deprecated: true,
          _description: "Harbin, China",
          _preferred: "cnsha"
        },
        cnkhg: {
          _deprecated: true,
          _description: "Kashgar, China",
          _preferred: "cnurc"
        },
        cnsha: {
          _description: "Shanghai, China",
          _alias: "Asia/Shanghai Asia/Chongqing Asia/Chungking Asia/Harbin PRC"
        },
        cnurc: {
          _description: "Ürümqi, China",
          _alias: "Asia/Urumqi Asia/Kashgar"
        },
        cobog: {
          _description: "Bogotá, Colombia",
          _alias: "America/Bogota"
        },
        crsjo: {
          _description: "Costa Rica",
          _alias: "America/Costa_Rica"
        },
        cst6cdt: {
          _description: "POSIX style time zone for US Central Time with daylight saving time",
          _alias: "CST6CDT"
        },
        cuhav: {
          _description: "Havana, Cuba",
          _alias: "America/Havana Cuba"
        },
        cvrai: {
          _description: "Cape Verde",
          _alias: "Atlantic/Cape_Verde"
        },
        cxxch: {
          _description: "Christmas Island",
          _alias: "Indian/Christmas"
        },
        cyfmg: {
          _description: "Famagusta, Cyprus",
          _alias: "Asia/Famagusta",
          _since: "31"
        },
        cynic: {
          _description: "Nicosia, Cyprus",
          _alias: "Asia/Nicosia Europe/Nicosia"
        },
        czprg: {
          _description: "Prague, Czech Republic",
          _alias: "Europe/Prague"
        },
        deber: {
          _description: "Berlin, Germany",
          _alias: "Europe/Berlin"
        },
        debsngn: {
          _description: "Busingen, Germany",
          _alias: "Europe/Busingen",
          _region: "DE",
          _since: "23"
        },
        djjib: {
          _description: "Djibouti",
          _alias: "Africa/Djibouti"
        },
        dkcph: {
          _description: "Copenhagen, Denmark",
          _alias: "Europe/Copenhagen"
        },
        dmdom: {
          _description: "Dominica",
          _alias: "America/Dominica"
        },
        dosdq: {
          _description: "Santo Domingo, Dominican Republic",
          _alias: "America/Santo_Domingo"
        },
        dzalg: {
          _description: "Algiers, Algeria",
          _alias: "Africa/Algiers"
        },
        ecgps: {
          _description: "Galápagos Islands, Ecuador",
          _alias: "Pacific/Galapagos"
        },
        ecgye: {
          _description: "Guayaquil, Ecuador",
          _alias: "America/Guayaquil"
        },
        eetll: {
          _description: "Tallinn, Estonia",
          _alias: "Europe/Tallinn"
        },
        egcai: {
          _description: "Cairo, Egypt",
          _alias: "Africa/Cairo Egypt"
        },
        eheai: {
          _description: "El Aaiún, Western Sahara",
          _alias: "Africa/El_Aaiun"
        },
        erasm: {
          _description: "Asmara, Eritrea",
          _alias: "Africa/Asmera Africa/Asmara",
          _iana: "Africa/Asmara"
        },
        esceu: {
          _description: "Ceuta, Spain",
          _alias: "Africa/Ceuta"
        },
        eslpa: {
          _description: "Canary Islands, Spain",
          _alias: "Atlantic/Canary"
        },
        esmad: {
          _description: "Madrid, Spain",
          _alias: "Europe/Madrid"
        },
        est5edt: {
          _description: "POSIX style time zone for US Eastern Time with daylight saving time",
          _alias: "EST5EDT"
        },
        etadd: {
          _description: "Addis Ababa, Ethiopia",
          _alias: "Africa/Addis_Ababa"
        },
        fihel: {
          _description: "Helsinki, Finland",
          _alias: "Europe/Helsinki"
        },
        fimhq: {
          _description: "Mariehamn, Åland, Finland",
          _alias: "Europe/Mariehamn",
          _region: "AX"
        },
        fjsuv: {
          _description: "Fiji",
          _alias: "Pacific/Fiji"
        },
        fkpsy: {
          _description: "Stanley, Falkland Islands",
          _alias: "Atlantic/Stanley"
        },
        fmksa: {
          _description: "Kosrae, Micronesia",
          _alias: "Pacific/Kosrae"
        },
        fmpni: {
          _description: "Pohnpei, Micronesia",
          _alias: "Pacific/Ponape Pacific/Pohnpei",
          _iana: "Pacific/Pohnpei"
        },
        fmtkk: {
          _description: "Chuuk, Micronesia",
          _alias: "Pacific/Truk Pacific/Chuuk Pacific/Yap",
          _iana: "Pacific/Chuuk"
        },
        fotho: {
          _description: "Faroe Islands",
          _alias: "Atlantic/Faeroe Atlantic/Faroe",
          _iana: "Atlantic/Faroe"
        },
        frpar: {
          _description: "Paris, France",
          _alias: "Europe/Paris"
        },
        galbv: {
          _description: "Libreville, Gabon",
          _alias: "Africa/Libreville"
        },
        gaza: {
          _deprecated: true,
          _description: "Gaza Strip, Palestinian Territories",
          _preferred: "gazastrp"
        },
        gazastrp: {
          _description: "Gaza Strip, Palestinian Territories",
          _alias: "Asia/Gaza",
          _region: "PS",
          _since: "40"
        },
        gblon: {
          _description: "London, United Kingdom",
          _alias: "Europe/London Europe/Belfast GB GB-Eire"
        },
        gdgnd: {
          _description: "Grenada",
          _alias: "America/Grenada"
        },
        getbs: {
          _description: "Tbilisi, Georgia",
          _alias: "Asia/Tbilisi"
        },
        gfcay: {
          _description: "Cayenne, French Guiana",
          _alias: "America/Cayenne"
        },
        gggci: {
          _description: "Guernsey",
          _alias: "Europe/Guernsey"
        },
        ghacc: {
          _description: "Accra, Ghana",
          _alias: "Africa/Accra"
        },
        gigib: {
          _description: "Gibraltar",
          _alias: "Europe/Gibraltar"
        },
        gldkshvn: {
          _description: "Danmarkshavn, Greenland",
          _alias: "America/Danmarkshavn",
          _region: "GL"
        },
        glgoh: {
          _description: "Nuuk (Godthåb), Greenland",
          _alias: "America/Godthab America/Nuuk",
          _iana: "America/Nuuk"
        },
        globy: {
          _description: "Ittoqqortoormiit (Scoresbysund), Greenland",
          _alias: "America/Scoresbysund"
        },
        glthu: {
          _description: "Qaanaaq (Thule), Greenland",
          _alias: "America/Thule"
        },
        gmbjl: {
          _description: "Banjul, Gambia",
          _alias: "Africa/Banjul"
        },
        gmt: {
          _description: "Greenwich Mean Time",
          _alias: "Etc/GMT Etc/GMT+0 Etc/GMT-0 Etc/GMT0 Etc/Greenwich GMT GMT+0 GMT-0 GMT0 Greenwich",
          _since: "31"
        },
        gncky: {
          _description: "Conakry, Guinea",
          _alias: "Africa/Conakry"
        },
        gpbbr: {
          _description: "Guadeloupe",
          _alias: "America/Guadeloupe"
        },
        gpmsb: {
          _description: "Marigot, Saint Martin",
          _alias: "America/Marigot",
          _region: "MF"
        },
        gpsbh: {
          _description: "Saint Barthélemy",
          _alias: "America/St_Barthelemy",
          _region: "BL"
        },
        gqssg: {
          _description: "Malabo, Equatorial Guinea",
          _alias: "Africa/Malabo"
        },
        grath: {
          _description: "Athens, Greece",
          _alias: "Europe/Athens EET"
        },
        gsgrv: {
          _description: "South Georgia and the South Sandwich Islands",
          _alias: "Atlantic/South_Georgia"
        },
        gtgua: {
          _description: "Guatemala",
          _alias: "America/Guatemala"
        },
        gugum: {
          _description: "Guam",
          _alias: "Pacific/Guam"
        },
        gwoxb: {
          _description: "Bissau, Guinea-Bissau",
          _alias: "Africa/Bissau"
        },
        gygeo: {
          _description: "Guyana",
          _alias: "America/Guyana"
        },
        hebron: {
          _description: "West Bank, Palestinian Territories",
          _alias: "Asia/Hebron",
          _region: "PS",
          _since: "21"
        },
        hkhkg: {
          _description: "Hong Kong SAR China",
          _alias: "Asia/Hong_Kong Hongkong"
        },
        hntgu: {
          _description: "Tegucigalpa, Honduras",
          _alias: "America/Tegucigalpa"
        },
        hrzag: {
          _description: "Zagreb, Croatia",
          _alias: "Europe/Zagreb"
        },
        htpap: {
          _description: "Port-au-Prince, Haiti",
          _alias: "America/Port-au-Prince"
        },
        hubud: {
          _description: "Budapest, Hungary",
          _alias: "Europe/Budapest"
        },
        iddjj: {
          _description: "Jayapura, Indonesia",
          _alias: "Asia/Jayapura"
        },
        idjkt: {
          _description: "Jakarta, Indonesia",
          _alias: "Asia/Jakarta"
        },
        idmak: {
          _description: "Makassar, Indonesia",
          _alias: "Asia/Makassar Asia/Ujung_Pandang"
        },
        idpnk: {
          _description: "Pontianak, Indonesia",
          _alias: "Asia/Pontianak"
        },
        iedub: {
          _description: "Dublin, Ireland",
          _alias: "Europe/Dublin Eire"
        },
        imdgs: {
          _description: "Isle of Man",
          _alias: "Europe/Isle_of_Man"
        },
        inccu: {
          _description: "Kolkata, India",
          _alias: "Asia/Calcutta Asia/Kolkata",
          _iana: "Asia/Kolkata"
        },
        iodga: {
          _description: "Chagos Archipelago",
          _alias: "Indian/Chagos"
        },
        iqbgw: {
          _description: "Baghdad, Iraq",
          _alias: "Asia/Baghdad"
        },
        irthr: {
          _description: "Tehran, Iran",
          _alias: "Asia/Tehran Iran"
        },
        isrey: {
          _description: "Reykjavik, Iceland",
          _alias: "Atlantic/Reykjavik Iceland"
        },
        itrom: {
          _description: "Rome, Italy",
          _alias: "Europe/Rome"
        },
        jeruslm: {
          _description: "Jerusalem",
          _alias: "Asia/Jerusalem Asia/Tel_Aviv Israel",
          _region: "IL"
        },
        jesth: {
          _description: "Jersey",
          _alias: "Europe/Jersey"
        },
        jmkin: {
          _description: "Jamaica",
          _alias: "America/Jamaica Jamaica"
        },
        joamm: {
          _description: "Amman, Jordan",
          _alias: "Asia/Amman"
        },
        jptyo: {
          _description: "Tokyo, Japan",
          _alias: "Asia/Tokyo Japan"
        },
        kenbo: {
          _description: "Nairobi, Kenya",
          _alias: "Africa/Nairobi"
        },
        kgfru: {
          _description: "Bishkek, Kyrgyzstan",
          _alias: "Asia/Bishkek"
        },
        khpnh: {
          _description: "Phnom Penh, Cambodia",
          _alias: "Asia/Phnom_Penh"
        },
        kicxi: {
          _description: "Kiritimati, Kiribati",
          _alias: "Pacific/Kiritimati"
        },
        kipho: {
          _description: "Enderbury Island, Kiribati",
          _alias: "Pacific/Enderbury Pacific/Kanton",
          _iana: "Pacific/Kanton"
        },
        kitrw: {
          _description: "Tarawa, Kiribati",
          _alias: "Pacific/Tarawa"
        },
        kmyva: {
          _description: "Comoros",
          _alias: "Indian/Comoro"
        },
        knbas: {
          _description: "Saint Kitts",
          _alias: "America/St_Kitts"
        },
        kpfnj: {
          _description: "Pyongyang, North Korea",
          _alias: "Asia/Pyongyang"
        },
        krsel: {
          _description: "Seoul, South Korea",
          _alias: "Asia/Seoul ROK"
        },
        kwkwi: {
          _description: "Kuwait",
          _alias: "Asia/Kuwait"
        },
        kygec: {
          _description: "Cayman Islands",
          _alias: "America/Cayman"
        },
        kzaau: {
          _description: "Aqtau, Kazakhstan",
          _alias: "Asia/Aqtau"
        },
        kzakx: {
          _description: "Aqtobe, Kazakhstan",
          _alias: "Asia/Aqtobe"
        },
        kzala: {
          _description: "Almaty, Kazakhstan",
          _alias: "Asia/Almaty"
        },
        kzguw: {
          _description: "Atyrau (Guryev), Kazakhstan",
          _alias: "Asia/Atyrau",
          _since: "31"
        },
        kzksn: {
          _description: "Qostanay (Kostanay), Kazakhstan",
          _alias: "Asia/Qostanay",
          _since: "35"
        },
        kzkzo: {
          _description: "Kyzylorda, Kazakhstan",
          _alias: "Asia/Qyzylorda"
        },
        kzura: {
          _description: "Oral, Kazakhstan",
          _alias: "Asia/Oral"
        },
        lavte: {
          _description: "Vientiane, Laos",
          _alias: "Asia/Vientiane"
        },
        lbbey: {
          _description: "Beirut, Lebanon",
          _alias: "Asia/Beirut"
        },
        lccas: {
          _description: "Saint Lucia",
          _alias: "America/St_Lucia"
        },
        livdz: {
          _description: "Vaduz, Liechtenstein",
          _alias: "Europe/Vaduz"
        },
        lkcmb: {
          _description: "Colombo, Sri Lanka",
          _alias: "Asia/Colombo"
        },
        lrmlw: {
          _description: "Monrovia, Liberia",
          _alias: "Africa/Monrovia"
        },
        lsmsu: {
          _description: "Maseru, Lesotho",
          _alias: "Africa/Maseru"
        },
        ltvno: {
          _description: "Vilnius, Lithuania",
          _alias: "Europe/Vilnius"
        },
        lulux: {
          _description: "Luxembourg",
          _alias: "Europe/Luxembourg"
        },
        lvrix: {
          _description: "Riga, Latvia",
          _alias: "Europe/Riga"
        },
        lytip: {
          _description: "Tripoli, Libya",
          _alias: "Africa/Tripoli Libya"
        },
        macas: {
          _description: "Casablanca, Morocco",
          _alias: "Africa/Casablanca"
        },
        mcmon: {
          _description: "Monaco",
          _alias: "Europe/Monaco"
        },
        mdkiv: {
          _description: "Chişinău, Moldova",
          _alias: "Europe/Chisinau Europe/Tiraspol"
        },
        metgd: {
          _description: "Podgorica, Montenegro",
          _alias: "Europe/Podgorica"
        },
        mgtnr: {
          _description: "Antananarivo, Madagascar",
          _alias: "Indian/Antananarivo"
        },
        mhkwa: {
          _description: "Kwajalein, Marshall Islands",
          _alias: "Pacific/Kwajalein Kwajalein"
        },
        mhmaj: {
          _description: "Majuro, Marshall Islands",
          _alias: "Pacific/Majuro"
        },
        mkskp: {
          _description: "Skopje, Macedonia",
          _alias: "Europe/Skopje"
        },
        mlbko: {
          _description: "Bamako, Mali",
          _alias: "Africa/Bamako Africa/Timbuktu"
        },
        mmrgn: {
          _description: "Yangon (Rangoon), Burma",
          _alias: "Asia/Rangoon Asia/Yangon",
          _iana: "Asia/Yangon"
        },
        mncoq: {
          _deprecated: true,
          _description: "Choibalsan, Mongolia",
          _preferred: "mnuln"
        },
        mnhvd: {
          _description: "Khovd (Hovd), Mongolia",
          _alias: "Asia/Hovd"
        },
        mnuln: {
          _description: "Ulaanbaatar (Ulan Bator), Mongolia",
          _alias: "Asia/Ulaanbaatar Asia/Ulan_Bator Asia/Choibalsan"
        },
        momfm: {
          _description: "Macau SAR China",
          _alias: "Asia/Macau Asia/Macao"
        },
        mpspn: {
          _description: "Saipan, Northern Mariana Islands",
          _alias: "Pacific/Saipan"
        },
        mqfdf: {
          _description: "Martinique",
          _alias: "America/Martinique"
        },
        mrnkc: {
          _description: "Nouakchott, Mauritania",
          _alias: "Africa/Nouakchott"
        },
        msmni: {
          _description: "Montserrat",
          _alias: "America/Montserrat"
        },
        mst7mdt: {
          _description: "POSIX style time zone for US Mountain Time with daylight saving time",
          _alias: "MST7MDT"
        },
        mtmla: {
          _description: "Malta",
          _alias: "Europe/Malta"
        },
        muplu: {
          _description: "Mauritius",
          _alias: "Indian/Mauritius"
        },
        mvmle: {
          _description: "Maldives",
          _alias: "Indian/Maldives"
        },
        mwblz: {
          _description: "Blantyre, Malawi",
          _alias: "Africa/Blantyre"
        },
        mxchi: {
          _description: "Chihuahua, Mexico",
          _alias: "America/Chihuahua"
        },
        mxcjs: {
          _description: "Ciudad Juárez, Mexico",
          _alias: "America/Ciudad_Juarez",
          _since: "43"
        },
        mxcun: {
          _description: "Cancún, Mexico",
          _alias: "America/Cancun"
        },
        mxhmo: {
          _description: "Hermosillo, Mexico",
          _alias: "America/Hermosillo"
        },
        mxmam: {
          _description: "Matamoros, Mexico",
          _alias: "America/Matamoros"
        },
        mxmex: {
          _description: "Mexico City, Mexico",
          _alias: "America/Mexico_City Mexico/General"
        },
        mxmid: {
          _description: "Mérida, Mexico",
          _alias: "America/Merida"
        },
        mxmty: {
          _description: "Monterrey, Mexico",
          _alias: "America/Monterrey"
        },
        mxmzt: {
          _description: "Mazatlán, Mexico",
          _alias: "America/Mazatlan Mexico/BajaSur"
        },
        mxoji: {
          _description: "Ojinaga, Mexico",
          _alias: "America/Ojinaga"
        },
        mxpvr: {
          _description: "Bahía de Banderas, Mexico",
          _alias: "America/Bahia_Banderas",
          _since: "1.9"
        },
        mxstis: {
          _deprecated: true,
          _description: "Santa Isabel (Baja California), Mexico",
          _preferred: "mxtij"
        },
        mxtij: {
          _description: "Tijuana, Mexico",
          _alias: "America/Tijuana America/Ensenada Mexico/BajaNorte America/Santa_Isabel"
        },
        mykch: {
          _description: "Kuching, Malaysia",
          _alias: "Asia/Kuching"
        },
        mykul: {
          _description: "Kuala Lumpur, Malaysia",
          _alias: "Asia/Kuala_Lumpur"
        },
        mzmpm: {
          _description: "Maputo, Mozambique",
          _alias: "Africa/Maputo"
        },
        nawdh: {
          _description: "Windhoek, Namibia",
          _alias: "Africa/Windhoek"
        },
        ncnou: {
          _description: "Noumea, New Caledonia",
          _alias: "Pacific/Noumea"
        },
        nenim: {
          _description: "Niamey, Niger",
          _alias: "Africa/Niamey"
        },
        nfnlk: {
          _description: "Norfolk Island",
          _alias: "Pacific/Norfolk"
        },
        nglos: {
          _description: "Lagos, Nigeria",
          _alias: "Africa/Lagos"
        },
        nimga: {
          _description: "Managua, Nicaragua",
          _alias: "America/Managua"
        },
        nlams: {
          _description: "Amsterdam, Netherlands",
          _alias: "Europe/Amsterdam"
        },
        noosl: {
          _description: "Oslo, Norway",
          _alias: "Europe/Oslo"
        },
        npktm: {
          _description: "Kathmandu, Nepal",
          _alias: "Asia/Katmandu Asia/Kathmandu",
          _iana: "Asia/Kathmandu"
        },
        nrinu: {
          _description: "Nauru",
          _alias: "Pacific/Nauru"
        },
        nuiue: {
          _description: "Niue",
          _alias: "Pacific/Niue"
        },
        nzakl: {
          _description: "Auckland, New Zealand",
          _alias: "Pacific/Auckland NZ"
        },
        nzcht: {
          _description: "Chatham Islands, New Zealand",
          _alias: "Pacific/Chatham NZ-CHAT"
        },
        ommct: {
          _description: "Muscat, Oman",
          _alias: "Asia/Muscat"
        },
        papty: {
          _description: "Panama",
          _alias: "America/Panama EST"
        },
        pelim: {
          _description: "Lima, Peru",
          _alias: "America/Lima"
        },
        pfgmr: {
          _description: "Gambiera Islands, French Polynesia",
          _alias: "Pacific/Gambier"
        },
        pfnhv: {
          _description: "Marquesas Islands, French Polynesia",
          _alias: "Pacific/Marquesas"
        },
        pfppt: {
          _description: "Tahiti, French Polynesia",
          _alias: "Pacific/Tahiti"
        },
        pgpom: {
          _description: "Port Moresby, Papua New Guinea",
          _alias: "Pacific/Port_Moresby"
        },
        pgraw: {
          _description: "Bougainville, Papua New Guinea",
          _alias: "Pacific/Bougainville",
          _since: "27"
        },
        phmnl: {
          _description: "Manila, Philippines",
          _alias: "Asia/Manila"
        },
        pkkhi: {
          _description: "Karachi, Pakistan",
          _alias: "Asia/Karachi"
        },
        plwaw: {
          _description: "Warsaw, Poland",
          _alias: "Europe/Warsaw Poland"
        },
        pmmqc: {
          _description: "Saint Pierre and Miquelon",
          _alias: "America/Miquelon"
        },
        pnpcn: {
          _description: "Pitcairn Islands",
          _alias: "Pacific/Pitcairn"
        },
        prsju: {
          _description: "Puerto Rico",
          _alias: "America/Puerto_Rico"
        },
        pst8pdt: {
          _description: "POSIX style time zone for US Pacific Time with daylight saving time",
          _alias: "PST8PDT"
        },
        ptfnc: {
          _description: "Madeira, Portugal",
          _alias: "Atlantic/Madeira"
        },
        ptlis: {
          _description: "Lisbon, Portugal",
          _alias: "Europe/Lisbon Portugal WET"
        },
        ptpdl: {
          _description: "Azores, Portugal",
          _alias: "Atlantic/Azores"
        },
        pwror: {
          _description: "Palau",
          _alias: "Pacific/Palau"
        },
        pyasu: {
          _description: "Asunción, Paraguay",
          _alias: "America/Asuncion"
        },
        qadoh: {
          _description: "Qatar",
          _alias: "Asia/Qatar"
        },
        rereu: {
          _description: "Réunion",
          _alias: "Indian/Reunion"
        },
        robuh: {
          _description: "Bucharest, Romania",
          _alias: "Europe/Bucharest"
        },
        rsbeg: {
          _description: "Belgrade, Serbia",
          _alias: "Europe/Belgrade"
        },
        ruasf: {
          _description: "Astrakhan, Russia",
          _alias: "Europe/Astrakhan",
          _since: "30"
        },
        rubax: {
          _description: "Barnaul, Russia",
          _alias: "Asia/Barnaul",
          _since: "30"
        },
        ruchita: {
          _description: "Chita Zabaykalsky, Russia",
          _alias: "Asia/Chita",
          _region: "RU",
          _since: "26"
        },
        rudyr: {
          _description: "Anadyr, Russia",
          _alias: "Asia/Anadyr"
        },
        rugdx: {
          _description: "Magadan, Russia",
          _alias: "Asia/Magadan"
        },
        ruikt: {
          _description: "Irkutsk, Russia",
          _alias: "Asia/Irkutsk"
        },
        rukgd: {
          _description: "Kaliningrad, Russia",
          _alias: "Europe/Kaliningrad"
        },
        rukhndg: {
          _description: "Khandyga Tomponsky, Russia",
          _alias: "Asia/Khandyga",
          _region: "RU",
          _since: "23"
        },
        rukra: {
          _description: "Krasnoyarsk, Russia",
          _alias: "Asia/Krasnoyarsk"
        },
        rukuf: {
          _description: "Samara, Russia",
          _alias: "Europe/Samara"
        },
        rukvx: {
          _description: "Kirov, Russia",
          _alias: "Europe/Kirov",
          _since: "30"
        },
        rumow: {
          _description: "Moscow, Russia",
          _alias: "Europe/Moscow W-SU"
        },
        runoz: {
          _description: "Novokuznetsk, Russia",
          _alias: "Asia/Novokuznetsk"
        },
        ruoms: {
          _description: "Omsk, Russia",
          _alias: "Asia/Omsk"
        },
        ruovb: {
          _description: "Novosibirsk, Russia",
          _alias: "Asia/Novosibirsk"
        },
        rupkc: {
          _description: "Kamchatka Peninsula, Russia",
          _alias: "Asia/Kamchatka"
        },
        rurtw: {
          _description: "Saratov, Russia",
          _alias: "Europe/Saratov",
          _since: "31"
        },
        rusred: {
          _description: "Srednekolymsk, Russia",
          _alias: "Asia/Srednekolymsk",
          _region: "RU",
          _since: "26"
        },
        rutof: {
          _description: "Tomsk, Russia",
          _alias: "Asia/Tomsk",
          _since: "30"
        },
        ruuly: {
          _description: "Ulyanovsk, Russia",
          _alias: "Europe/Ulyanovsk",
          _since: "30"
        },
        ruunera: {
          _description: "Ust-Nera Oymyakonsky, Russia",
          _alias: "Asia/Ust-Nera",
          _region: "RU",
          _since: "23"
        },
        ruuus: {
          _description: "Sakhalin, Russia",
          _alias: "Asia/Sakhalin"
        },
        ruvog: {
          _description: "Volgograd, Russia",
          _alias: "Europe/Volgograd"
        },
        ruvvo: {
          _description: "Vladivostok, Russia",
          _alias: "Asia/Vladivostok"
        },
        ruyek: {
          _description: "Yekaterinburg, Russia",
          _alias: "Asia/Yekaterinburg"
        },
        ruyks: {
          _description: "Yakutsk, Russia",
          _alias: "Asia/Yakutsk"
        },
        rwkgl: {
          _description: "Kigali, Rwanda",
          _alias: "Africa/Kigali"
        },
        saruh: {
          _description: "Riyadh, Saudi Arabia",
          _alias: "Asia/Riyadh"
        },
        sbhir: {
          _description: "Guadalcanal, Solomon Islands",
          _alias: "Pacific/Guadalcanal"
        },
        scmaw: {
          _description: "Mahé, Seychelles",
          _alias: "Indian/Mahe"
        },
        sdkrt: {
          _description: "Khartoum, Sudan",
          _alias: "Africa/Khartoum"
        },
        sesto: {
          _description: "Stockholm, Sweden",
          _alias: "Europe/Stockholm"
        },
        sgsin: {
          _description: "Singapore",
          _alias: "Asia/Singapore Singapore"
        },
        shshn: {
          _description: "Saint Helena",
          _alias: "Atlantic/St_Helena"
        },
        silju: {
          _description: "Ljubljana, Slovenia",
          _alias: "Europe/Ljubljana"
        },
        sjlyr: {
          _description: "Longyearbyen, Svalbard",
          _alias: "Arctic/Longyearbyen Atlantic/Jan_Mayen"
        },
        skbts: {
          _description: "Bratislava, Slovakia",
          _alias: "Europe/Bratislava"
        },
        slfna: {
          _description: "Freetown, Sierra Leone",
          _alias: "Africa/Freetown"
        },
        smsai: {
          _description: "San Marino",
          _alias: "Europe/San_Marino"
        },
        sndkr: {
          _description: "Dakar, Senegal",
          _alias: "Africa/Dakar"
        },
        somgq: {
          _description: "Mogadishu, Somalia",
          _alias: "Africa/Mogadishu"
        },
        srpbm: {
          _description: "Paramaribo, Suriname",
          _alias: "America/Paramaribo"
        },
        ssjub: {
          _description: "Juba, South Sudan",
          _alias: "Africa/Juba",
          _since: "21"
        },
        sttms: {
          _description: "São Tomé, São Tomé and Príncipe",
          _alias: "Africa/Sao_Tome"
        },
        svsal: {
          _description: "El Salvador",
          _alias: "America/El_Salvador"
        },
        sxphi: {
          _description: "Sint Maarten",
          _alias: "America/Lower_Princes",
          _since: "21"
        },
        sydam: {
          _description: "Damascus, Syria",
          _alias: "Asia/Damascus"
        },
        szqmn: {
          _description: "Mbabane, Swaziland",
          _alias: "Africa/Mbabane"
        },
        tcgdt: {
          _description: "Grand Turk, Turks and Caicos Islands",
          _alias: "America/Grand_Turk"
        },
        tdndj: {
          _description: "N'Djamena, Chad",
          _alias: "Africa/Ndjamena"
        },
        tfpfr: {
          _description: "Kerguelen Islands, French Southern Territories",
          _alias: "Indian/Kerguelen"
        },
        tglfw: {
          _description: "Lomé, Togo",
          _alias: "Africa/Lome"
        },
        thbkk: {
          _description: "Bangkok, Thailand",
          _alias: "Asia/Bangkok"
        },
        tjdyu: {
          _description: "Dushanbe, Tajikistan",
          _alias: "Asia/Dushanbe"
        },
        tkfko: {
          _description: "Fakaofo, Tokelau",
          _alias: "Pacific/Fakaofo"
        },
        tldil: {
          _description: "Dili, East Timor",
          _alias: "Asia/Dili"
        },
        tmasb: {
          _description: "Ashgabat, Turkmenistan",
          _alias: "Asia/Ashgabat Asia/Ashkhabad"
        },
        tntun: {
          _description: "Tunis, Tunisia",
          _alias: "Africa/Tunis"
        },
        totbu: {
          _description: "Tongatapu, Tonga",
          _alias: "Pacific/Tongatapu"
        },
        trist: {
          _description: "Istanbul, Türkiye",
          _alias: "Europe/Istanbul Asia/Istanbul Turkey"
        },
        ttpos: {
          _description: "Port of Spain, Trinidad and Tobago",
          _alias: "America/Port_of_Spain"
        },
        tvfun: {
          _description: "Funafuti, Tuvalu",
          _alias: "Pacific/Funafuti"
        },
        twtpe: {
          _description: "Taipei, Taiwan",
          _alias: "Asia/Taipei ROC"
        },
        tzdar: {
          _description: "Dar es Salaam, Tanzania",
          _alias: "Africa/Dar_es_Salaam"
        },
        uaiev: {
          _description: "Kyiv, Ukraine",
          _alias: "Europe/Kiev Europe/Kyiv Europe/Zaporozhye Europe/Uzhgorod",
          _iana: "Europe/Kyiv"
        },
        uaozh: {
          _deprecated: true,
          _description: "Zaporizhia (Zaporozhye), Ukraine",
          _preferred: "uaiev"
        },
        uasip: {
          _description: "Simferopol, Ukraine",
          _alias: "Europe/Simferopol"
        },
        uauzh: {
          _deprecated: true,
          _description: "Uzhhorod (Uzhgorod), Ukraine",
          _preferred: "uaiev"
        },
        ugkla: {
          _description: "Kampala, Uganda",
          _alias: "Africa/Kampala"
        },
        umawk: {
          _description: "Wake Island, U.S. Minor Outlying Islands",
          _alias: "Pacific/Wake"
        },
        umjon: {
          _deprecated: true,
          _description: "Johnston Atoll, U.S. Minor Outlying Islands",
          _preferred: "ushnl"
        },
        ummdy: {
          _description: "Midway Islands, U.S. Minor Outlying Islands",
          _alias: "Pacific/Midway"
        },
        unk: {
          _description: "Unknown time zone",
          _alias: "Etc/Unknown Factory"
        },
        usadk: {
          _description: "Adak (Alaska), United States",
          _alias: "America/Adak America/Atka US/Aleutian"
        },
        usaeg: {
          _description: "Marengo (Indiana), United States",
          _alias: "America/Indiana/Marengo"
        },
        usanc: {
          _description: "Anchorage, United States",
          _alias: "America/Anchorage US/Alaska"
        },
        usboi: {
          _description: "Boise (Idaho), United States",
          _alias: "America/Boise"
        },
        uschi: {
          _description: "Chicago, United States",
          _alias: "America/Chicago US/Central"
        },
        usden: {
          _description: "Denver, United States",
          _alias: "America/Denver America/Shiprock Navajo US/Mountain"
        },
        usdet: {
          _description: "Detroit, United States",
          _alias: "America/Detroit US/Michigan"
        },
        ushnl: {
          _description: "Honolulu, United States",
          _alias: "Pacific/Honolulu US/Hawaii Pacific/Johnston HST"
        },
        usind: {
          _description: "Indianapolis, United States",
          _alias: "America/Indianapolis America/Fort_Wayne America/Indiana/Indianapolis US/East-Indiana",
          _iana: "America/Indiana/Indianapolis"
        },
        usinvev: {
          _description: "Vevay (Indiana), United States",
          _alias: "America/Indiana/Vevay",
          _region: "US"
        },
        usjnu: {
          _description: "Juneau (Alaska), United States",
          _alias: "America/Juneau"
        },
        usknx: {
          _description: "Knox (Indiana), United States",
          _alias: "America/Indiana/Knox America/Knox_IN US/Indiana-Starke"
        },
        uslax: {
          _description: "Los Angeles, United States",
          _alias: "America/Los_Angeles US/Pacific US/Pacific-New"
        },
        uslui: {
          _description: "Louisville (Kentucky), United States",
          _alias: "America/Louisville America/Kentucky/Louisville",
          _iana: "America/Kentucky/Louisville"
        },
        usmnm: {
          _description: "Menominee (Michigan), United States",
          _alias: "America/Menominee"
        },
        usmoc: {
          _description: "Monticello (Kentucky), United States",
          _alias: "America/Kentucky/Monticello"
        },
        usmtm: {
          _description: "Metlakatla (Alaska), United States",
          _alias: "America/Metlakatla",
          _since: "1.9.1"
        },
        usnavajo: {
          _deprecated: true,
          _description: "Shiprock (Navajo), United States",
          _preferred: "usden"
        },
        usndcnt: {
          _description: "Center (North Dakota), United States",
          _alias: "America/North_Dakota/Center",
          _region: "US"
        },
        usndnsl: {
          _description: "New Salem (North Dakota), United States",
          _alias: "America/North_Dakota/New_Salem",
          _region: "US"
        },
        usnyc: {
          _description: "New York, United States",
          _alias: "America/New_York US/Eastern"
        },
        usoea: {
          _description: "Vincennes (Indiana), United States",
          _alias: "America/Indiana/Vincennes"
        },
        usome: {
          _description: "Nome (Alaska), United States",
          _alias: "America/Nome"
        },
        usphx: {
          _description: "Phoenix, United States",
          _alias: "America/Phoenix US/Arizona MST"
        },
        ussit: {
          _description: "Sitka (Alaska), United States",
          _alias: "America/Sitka",
          _since: "1.9.1"
        },
        ustel: {
          _description: "Tell City (Indiana), United States",
          _alias: "America/Indiana/Tell_City"
        },
        uswlz: {
          _description: "Winamac (Indiana), United States",
          _alias: "America/Indiana/Winamac"
        },
        uswsq: {
          _description: "Petersburg (Indiana), United States",
          _alias: "America/Indiana/Petersburg"
        },
        usxul: {
          _description: "Beulah (North Dakota), United States",
          _alias: "America/North_Dakota/Beulah",
          _since: "1.9.1"
        },
        usyak: {
          _description: "Yakutat (Alaska), United States",
          _alias: "America/Yakutat"
        },
        utc: {
          _description: "UTC (Coordinated Universal Time)",
          _alias: "Etc/UTC Etc/UCT Etc/Universal Etc/Zulu UCT UTC Universal Zulu"
        },
        utce01: {
          _description: "1 hour ahead of UTC",
          _alias: "Etc/GMT-1"
        },
        utce02: {
          _description: "2 hours ahead of UTC",
          _alias: "Etc/GMT-2"
        },
        utce03: {
          _description: "3 hours ahead of UTC",
          _alias: "Etc/GMT-3"
        },
        utce04: {
          _description: "4 hours ahead of UTC",
          _alias: "Etc/GMT-4"
        },
        utce05: {
          _description: "5 hours ahead of UTC",
          _alias: "Etc/GMT-5"
        },
        utce06: {
          _description: "6 hours ahead of UTC",
          _alias: "Etc/GMT-6"
        },
        utce07: {
          _description: "7 hours ahead of UTC",
          _alias: "Etc/GMT-7"
        },
        utce08: {
          _description: "8 hours ahead of UTC",
          _alias: "Etc/GMT-8"
        },
        utce09: {
          _description: "9 hours ahead of UTC",
          _alias: "Etc/GMT-9"
        },
        utce10: {
          _description: "10 hours ahead of UTC",
          _alias: "Etc/GMT-10"
        },
        utce11: {
          _description: "11 hours ahead of UTC",
          _alias: "Etc/GMT-11"
        },
        utce12: {
          _description: "12 hours ahead of UTC",
          _alias: "Etc/GMT-12"
        },
        utce13: {
          _description: "13 hours ahead of UTC",
          _alias: "Etc/GMT-13"
        },
        utce14: {
          _description: "14 hours ahead of UTC",
          _alias: "Etc/GMT-14"
        },
        utcw01: {
          _description: "1 hour behind UTC",
          _alias: "Etc/GMT+1"
        },
        utcw02: {
          _description: "2 hours behind UTC",
          _alias: "Etc/GMT+2"
        },
        utcw03: {
          _description: "3 hours behind UTC",
          _alias: "Etc/GMT+3"
        },
        utcw04: {
          _description: "4 hours behind UTC",
          _alias: "Etc/GMT+4"
        },
        utcw05: {
          _description: "5 hours behind UTC",
          _alias: "Etc/GMT+5"
        },
        utcw06: {
          _description: "6 hours behind UTC",
          _alias: "Etc/GMT+6"
        },
        utcw07: {
          _description: "7 hours behind UTC",
          _alias: "Etc/GMT+7"
        },
        utcw08: {
          _description: "8 hours behind UTC",
          _alias: "Etc/GMT+8"
        },
        utcw09: {
          _description: "9 hours behind UTC",
          _alias: "Etc/GMT+9"
        },
        utcw10: {
          _description: "10 hours behind UTC",
          _alias: "Etc/GMT+10"
        },
        utcw11: {
          _description: "11 hours behind UTC",
          _alias: "Etc/GMT+11"
        },
        utcw12: {
          _description: "12 hours behind UTC",
          _alias: "Etc/GMT+12"
        },
        uymvd: {
          _description: "Montevideo, Uruguay",
          _alias: "America/Montevideo"
        },
        uzskd: {
          _description: "Samarkand, Uzbekistan",
          _alias: "Asia/Samarkand"
        },
        uztas: {
          _description: "Tashkent, Uzbekistan",
          _alias: "Asia/Tashkent"
        },
        vavat: {
          _description: "Vatican City",
          _alias: "Europe/Vatican"
        },
        vcsvd: {
          _description: "Saint Vincent, Saint Vincent and the Grenadines",
          _alias: "America/St_Vincent"
        },
        veccs: {
          _description: "Caracas, Venezuela",
          _alias: "America/Caracas"
        },
        vgtov: {
          _description: "Tortola, British Virgin Islands",
          _alias: "America/Tortola"
        },
        vistt: {
          _description: "Saint Thomas, U.S. Virgin Islands",
          _alias: "America/St_Thomas America/Virgin"
        },
        vnsgn: {
          _description: "Ho Chi Minh City, Vietnam",
          _alias: "Asia/Saigon Asia/Ho_Chi_Minh",
          _iana: "Asia/Ho_Chi_Minh"
        },
        vuvli: {
          _description: "Efate, Vanuatu",
          _alias: "Pacific/Efate"
        },
        wfmau: {
          _description: "Wallis Islands, Wallis and Futuna",
          _alias: "Pacific/Wallis"
        },
        wsapw: {
          _description: "Apia, Samoa",
          _alias: "Pacific/Apia"
        },
        yeade: {
          _description: "Aden, Yemen",
          _alias: "Asia/Aden"
        },
        ytmam: {
          _description: "Mayotte",
          _alias: "Indian/Mayotte"
        },
        zajnb: {
          _description: "Johannesburg, South Africa",
          _alias: "Africa/Johannesburg"
        },
        zmlun: {
          _description: "Lusaka, Zambia",
          _alias: "Africa/Lusaka"
        },
        zwhre: {
          _description: "Harare, Zimbabwe",
          _alias: "Africa/Harare"
        }
      }
    }
  }
};

var TIME_ZONE_HEADER = "OpenBot-Time-Zone";
var MAX_TIME_ZONE_LENGTH = 64;
var IANA_TIME_ZONE_NAME = /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/;
function intlZone(zone) {
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: zone
    }).resolvedOptions().timeZone;
  } catch {
    return;
  }
}
var CURRENT_ZONE_NAMES = (() => {
  const names = new Map;
  const zones = timezone_default.keyword.u.tz;
  for (const zone of Object.values(zones)) {
    if (typeof zone !== "object" || zone === null)
      continue;
    const { _alias: alias, _iana: iana } = zone;
    if (typeof alias !== "string")
      continue;
    const all = alias.split(" ");
    const current = typeof iana === "string" ? iana : all[0];
    if (!current)
      continue;
    for (const name of all)
      names.set(name, current);
  }
  for (const [old, current] of [
    ["EST5EDT", "America/New_York"],
    ["CST6CDT", "America/Chicago"],
    ["MST7MDT", "America/Denver"],
    ["PST8PDT", "America/Los_Angeles"]
  ])
    names.set(old, current);
  return names;
})();
function currentZoneName(zone) {
  const current = CURRENT_ZONE_NAMES.get(zone) ?? zone;
  if (current === "Etc/UTC")
    return "UTC";
  return current === zone || intlZone(current) ? current : zone;
}
function personTimeZone(value) {
  if (typeof value !== "string")
    return;
  const zone = value.trim();
  if (zone.length === 0 || zone.length > MAX_TIME_ZONE_LENGTH || !IANA_TIME_ZONE_NAME.test(zone))
    return;
  const known = intlZone(zone);
  if (known !== undefined)
    return currentZoneName(known);
  const current = CURRENT_ZONE_NAMES.get(zone);
  return current !== undefined && intlZone(current) !== undefined ? currentZoneName(current) : undefined;
}
function offsetAt(zone, at) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  }).formatToParts(at);
  const get = (type) => Number(parts.find((part) => part.type === type)?.value);
  const wall = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"));
  return Math.round((wall - Math.floor(at.getTime() / 60000) * 60000) / 60000);
}
function deviceZoneDiffers(kept, device, now = new Date) {
  const a = personTimeZone(kept);
  const b = personTimeZone(device);
  if (!a || !b || a === b)
    return false;
  const year = now.getUTCFullYear();
  try {
    return [
      now,
      new Date(Date.UTC(year, 0, 15)),
      new Date(Date.UTC(year, 6, 15))
    ].some((at) => offsetAt(a, at) !== offsetAt(b, at));
  } catch {
    return false;
  }
}
function zoneName(zone, locale) {
  if (/^(Etc\/)?(UTC|UCT|GMT|Universal|Zulu)$/.test(zone))
    return "UTC";
  try {
    const name = new Intl.DateTimeFormat(locale, {
      timeZone: zone,
      timeZoneName: "longGeneric"
    }).formatToParts(new Date).find((part) => part.type === "timeZoneName")?.value;
    if (name && !/^GMT[+-]/.test(name))
      return name;
  } catch {}
  return zone.replace(/_/g, " ");
}
function deviceTimeZone() {
  try {
    return personTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone);
  } catch {
    return;
  }
}
var CAPABILITIES_HEADER = "OpenBot-Capabilities";
function resolve(clock = {}) {
  const now = clock.now ?? new Date;
  const device = clock.device === undefined ? deviceTimeZone() : clock.device ?? undefined;
  const kept = personTimeZone(clock.zone);
  const zone = kept ?? personTimeZone(device);
  const named = kept && deviceZoneDiffers(kept, device, now) ? zoneName(kept, clock.locale) : null;
  return { zone, named, now, locale: clock.locale };
}
function scheduleZoneNamed(clock = {}) {
  return resolve(clock).named;
}
function parse4(iso) {
  if (!iso)
    return;
  const at = new Date(iso);
  return Number.isFinite(at.getTime()) ? at : undefined;
}
function dayNumber(at, zone) {
  const parts = new Intl.DateTimeFormat("en-US", {
    ...zone ? { timeZone: zone } : {},
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(at);
  const get = (type) => Number(parts.find((part) => part.type === type)?.value);
  return Math.round(Date.UTC(get("year"), get("month") - 1, get("day")) / 86400000);
}
function daysAhead(at, { zone, now }) {
  return dayNumber(at, zone) - dayNumber(now, zone);
}
function timeOf(at, { zone, locale }) {
  return formatTime(at, { ...zone ? { timeZone: zone } : {}, hour: "numeric", minute: "2-digit" }, locale);
}
function weekdayOf(at, { zone, locale }, weekday) {
  return formatDate(at, { ...zone ? { timeZone: zone } : {}, weekday }, locale);
}
function dateOf(at, resolved) {
  const { zone, locale, now } = resolved;
  const year = (d) => new Intl.DateTimeFormat("en-US", {
    ...zone ? { timeZone: zone } : {},
    year: "numeric"
  }).format(d);
  return formatDate(at, {
    ...zone ? { timeZone: zone } : {},
    month: "short",
    day: "numeric",
    ...year(at) === year(now) ? {} : { year: "numeric" }
  }, locale);
}
function clockOf(at, resolved) {
  const time = timeOf(at, resolved);
  return resolved.named ? `${time} ${resolved.named}` : time;
}
function sayNext(iso, clock = {}) {
  const at = parse4(iso);
  if (!at)
    return iso;
  const resolved = resolve(clock);
  if (at.getTime() <= resolved.now.getTime())
    return "Due now";
  const time = clockOf(at, resolved);
  const days = daysAhead(at, resolved);
  if (days <= 0)
    return `Today at ${time}`;
  if (days === 1)
    return `Tomorrow at ${time}`;
  if (days < 7)
    return `${weekdayOf(at, resolved, "long")} at ${time}`;
  return `${dateOf(at, resolved)} at ${time}`;
}
function sayClock(iso, clock = {}) {
  const at = parse4(iso);
  if (!at)
    return iso;
  const resolved = resolve(clock);
  const time = clockOf(at, resolved);
  return daysAhead(at, resolved) === 0 ? time : `${weekdayOf(at, resolved, "short")}${NO_BREAK}${time}`;
}
function sayTimeOfDay(iso, clock = {}) {
  const at = parse4(iso);
  return at ? clockOf(at, resolve(clock)) : "";
}
function sayMoment(iso, clock = {}) {
  const at = parse4(iso);
  if (!at)
    return "";
  const resolved = resolve(clock);
  const days = daysAhead(at, resolved);
  const day = days === 0 ? "Today" : days === -1 ? "Yesterday" : days === 1 ? "Tomorrow" : Math.abs(days) < 7 ? weekdayOf(at, resolved, "long") : dateOf(at, resolved);
  return `${day}, ${clockOf(at, resolved)}`;
}
function sayDay(iso, clock = {}) {
  const at = parse4(iso);
  if (!at)
    return iso;
  const resolved = resolve(clock);
  const days = daysAhead(at, resolved);
  if (days <= 0)
    return "today";
  if (days === 1)
    return "tomorrow";
  if (days < 7)
    return weekdayOf(at, resolved, "long");
  return dateOf(at, resolved);
}
function sayScheduleIn(schedule, clock = {}) {
  const named = scheduleZoneNamed(clock);
  return named ? `${schedule} · ${named}` : schedule;
}
function botLookingState({
  on,
  offForAll,
  paused
}) {
  if (!on)
    return "off";
  if (offForAll)
    return "off-for-all";
  if (paused)
    return "paused";
  return "on";
}
function botLookingBadge(state) {
  switch (state) {
    case "on":
      return { label: "Proactivity on", tone: "on" };
    case "paused":
      return { label: "Proactivity paused", tone: "paused" };
    case "off":
      return { label: "Proactivity off", tone: "off" };
    case "off-for-all":
      return null;
  }
}
function lookWaitsOnYou(run) {
  return run?.outcome === "running" && Boolean(run.pausedRunId);
}
function lookRunning(run) {
  return run?.outcome === "running" && !run.pausedRunId;
}
function activityLookRun(look) {
  return {
    outcome: look.outcome.state,
    pausedRunId: look.outcome.pausedRunId ?? null
  };
}
function fileSize(bytes) {
  if (bytes < 1024)
    return `${bytes} ${bytes === 1 ? "byte" : "bytes"}`;
  const kilobytes = bytes / 1024;
  if (kilobytes < 1024)
    return `${Math.round(kilobytes)} KB`;
  const megabytes = kilobytes / 1024;
  return `${megabytes < 10 ? megabytes.toFixed(1) : Math.round(megabytes)} MB`;
}
function kindLabel(mimeType, name) {
  const type = acceptedFileTypeOf(mimeType);
  if (type?.kind === "image")
    return `${type.name} image`;
  if (type && type.mimeType !== "text/plain")
    return type.name.charAt(0).toUpperCase() + type.name.slice(1);
  const dot = name.lastIndexOf(".");
  const extension = dot === -1 ? "" : name.slice(dot + 1);
  if (/^[A-Za-z0-9+_-]{1,32}$/.test(extension))
    return `${extension.toUpperCase()} file`;
  return classifyAttachment(mimeType) === "text" ? "Text file" : "File";
}
function fileWords(file) {
  return `${kindLabel(file.mimeType, file.name)} · ${fileSize(file.sizeBytes)}`;
}

var WORD = /[\p{L}\p{N}]+/gu;
function wordsOf3(text) {
  return [...text.matchAll(WORD)].map((match) => ({
    text: match[0].toLocaleLowerCase(),
    start: match.index ?? 0,
    end: (match.index ?? 0) + match[0].length
  }));
}
var SAID = /[.!?:;—–]/;
function withoutTitle(title, line) {
  const heading = wordsOf3(title);
  if (heading.length === 0)
    return line;
  const words = wordsOf3(line);
  if (words.length < heading.length)
    return line;
  for (let at = 0;at < heading.length; at++)
    if (words[at]?.text !== heading[at]?.text)
      return line;
  const last = words[heading.length - 1];
  if (!last)
    return line;
  const next = words[heading.length];
  if (!next)
    return "";
  const between = line.slice(last.end, next.start);
  if (!SAID.test(between))
    return line;
  const opener = /[“"'‘([]\s*$/u.exec(between)?.[0].trim() ?? "";
  const kept = `${opener}${line.slice(next.start).trim()}`;
  return kept.charAt(0).toLocaleUpperCase() + kept.slice(1);
}

var AFFECTED_EFFECTS = {
  gains: "Gains",
  loses: "Loses",
  changes: "Changes",
  joins: "Joins",
  leaves: "Leaves"
};
var RUN_ROUTINE_REF = "routines/run_routine";
function affectedOf(value) {
  if (typeof value === "string")
    return value;
  if (!value || typeof value !== "object")
    return;
  const { summary, count, people } = value;
  if (typeof summary !== "string")
    return;
  const listed = Array.isArray(people) ? people.flatMap((person) => {
    if (!person || typeof person !== "object")
      return [];
    const { name, email, effect } = person;
    if (typeof name !== "string")
      return [];
    return [
      {
        name,
        email: typeof email === "string" ? email : "",
        ...typeof effect === "string" && effect in AFFECTED_EFFECTS ? { effect } : {}
      }
    ];
  }) : [];
  return {
    summary,
    count: typeof count === "number" ? count : listed.length,
    people: listed
  };
}
function settingsChangeOf(value) {
  if (!value || typeof value !== "object")
    return null;
  const change = value;
  if (typeof change.summary !== "string")
    return null;
  const rows = Array.isArray(change.changes) ? change.changes.flatMap((row) => {
    if (!row || typeof row !== "object")
      return [];
    const { label, before, after } = row;
    if (typeof label !== "string")
      return [];
    return [
      {
        label,
        before: typeof before === "string" ? before : null,
        after: typeof after === "string" ? after : null
      }
    ];
  }) : undefined;
  const affected = affectedOf(change.affected);
  return {
    summary: change.summary,
    before: change.before,
    after: change.after,
    ...rows ? { changes: rows } : {},
    ...affected ? { affected } : {},
    ...change.protection !== undefined ? { protection: change.protection } : {}
  };
}
function approvalChangeOf(action) {
  const change = settingsChangeOf(action.target && typeof action.target === "object" ? action.target.change : undefined);
  if (!change)
    return null;
  return {
    ...change,
    summary: withoutTitle(approvalPhrase(action), change.summary)
  };
}
function labelOf(key) {
  const words = key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
function inWords(value) {
  if (value === null || value === undefined || value === "")
    return null;
  if (typeof value === "boolean")
    return value ? "On" : "Off";
  if (typeof value === "string" || typeof value === "number")
    return String(value);
  if (Array.isArray(value))
    return value.length === 0 ? null : value.map(inWords).join(", ");
  return JSON.stringify(value);
}
function changeRows(change) {
  if (change.changes && change.changes.length > 0)
    return change.changes;
  const before = change.before && typeof change.before === "object" ? change.before : {};
  const after = change.after && typeof change.after === "object" ? change.after : {};
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((key) => inWords(before[key]) !== inWords(after[key])).map((key) => ({
    label: labelOf(key),
    before: inWords(before[key]),
    after: inWords(after[key])
  }));
}
function commandOf(action) {
  if (!/^(computer_|host[/_])/.test(action.toolRef))
    return null;
  const command = action.args && typeof action.args === "object" ? action.args.command : undefined;
  return typeof command === "string" && command.trim() ? command : null;
}
function shareFilesOf(args) {
  const value = args && typeof args === "object" ? args.files : undefined;
  if (!Array.isArray(value))
    return [];
  return value.flatMap((file) => {
    const { id, name, mimeType, sizeBytes } = file ?? {};
    return typeof id === "string" && id && typeof name === "string" && typeof mimeType === "string" && typeof sizeBytes === "number" ? [
      {
        id,
        name,
        mimeType,
        sizeBytes,
        said: fileWords({ name, mimeType, sizeBytes })
      }
    ] : [];
  });
}
function withoutPictureNames(lines, pictures) {
  if (!pictures?.length)
    return [...lines];
  return lines.filter((line) => {
    let left = line.value;
    for (const { id } of pictures)
      left = left.replaceAll(id, "");
    return left === line.value || /[\p{L}\p{N}]/u.test(left);
  });
}
function once(lines) {
  return lines.filter((line, index, all) => all.findIndex((other) => other.label === line.label) === index);
}
function actionBody(action) {
  const described = actionSummary(approvalItemOf(action.target));
  const called = actionSummary(action.args);
  const lines = once(withoutPictureNames([
    ...described.where,
    ...described.title,
    ...described.rest,
    ...called.where,
    ...called.title,
    ...called.rest
  ], action.pictures));
  const message = called.message ?? described.message;
  if (lines.length === 0 && !message)
    return { kind: "none" };
  return {
    kind: "action",
    lines,
    message,
    preview: !called.message && Boolean(message)
  };
}
function approvalBodyOf(action) {
  const change = approvalChangeOf(action);
  if (change) {
    if (action.toolRef === RUN_ROUTINE_REF)
      return {
        kind: "change",
        change,
        rows: (change.changes ?? []).filter((row) => row.after?.trim()),
        values: true
      };
    return { kind: "change", change, rows: changeRows(change), values: false };
  }
  const share = shareWords(action);
  if (share) {
    const files = shareFilesOf(action.args);
    if (!share.text && files.length === 0)
      return { kind: "none" };
    return {
      kind: "share",
      item: approvalDetails(approvalItemOf(action.target)),
      text: share.text,
      forBot: share.forBot,
      files
    };
  }
  const command = commandOf(action);
  if (command)
    return { kind: "command", command };
  if (isAppToolAction(action))
    return actionBody(action);
  const lines = once(withoutPictureNames([
    ...approvalDetails(approvalItemOf(action.target)),
    ...approvalDetails(action.args)
  ], action.pictures));
  return lines.length ? { kind: "details", lines } : { kind: "none" };
}
export {
  AFFECTED_EFFECTS,
  CAPABILITIES_HEADER,
  CHIEF_OF_STAFF_DEFAULT,
  CHIEF_OF_STAFF_DEFAULT_WORDS,
  CHIEF_OF_STAFF_SCHEDULES,
  CHIEF_OF_STAFF_WHAT_IT_IS,
  SHOW_APP_ACCESS_TOOL,
  TIME_ZONE_HEADER,
  TOLD_IT,
  activityLookRun,
  appName,
  approvalBodyOf,
  approvalPhrase,
  botLookingBadge,
  botLookingState,
  desktopStepEnding,
  deviceTimeZone,
  deviceZoneDiffers,
  eventName,
  eventWords,
  formatDate,
  formatDateTime,
  formatTime,
  knowShortenedToolNames,
  knowToolTitles,
  latestSteers,
  lookRunning,
  lookSentences,
  lookWaitsOnYou,
  lookWakeSentence,
  ownToolAttempt,
  ownToolFailedLabel,
  readAnotherAccountPrompt,
  readConnectPrompt,
  readLiveCheckIn,
  readTaskReport,
  readToolName,
  researchRoleOfToolName,
  routinesAsk,
  sayClock,
  sayDay,
  sayMoment,
  sayNext,
  sayScheduleIn,
  sayTimeOfDay,
  scheduleChoiceLabel,
  scheduleZoneNamed,
  settingsAsk,
  shareWords,
  supersededAcknowledgements,
  unbreakable,
  withoutOpenBotNotes,
  zoneName
};
