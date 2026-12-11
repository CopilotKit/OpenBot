/**
 * Written by scripts/generate-mobile-shared.ts from shared/tool-name.ts, shared/app-name.ts, shared/event-name.ts, shared/research.ts, shared/connect-prompt.ts, shared/live-check-in.ts, shared/chief-of-staff-schedule.ts, shared/proactivity-look-words.ts, shared/person-time-zone.ts, shared/scheduled-time.ts, shared/openbot-notes.ts, shared/time-text.ts and shared/bot-looking.ts. Do not edit: change shared/ and run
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

// node_modules/.bun/zod@4.4.3/node_modules/zod/v4/classic/iso.js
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

var ARTIFACT_COMMENTS_READ_TOOL = "artifact_comments_read";
var ARTIFACT_COMMENT_REPLY_TOOL = "artifact_comment_reply";
var ARTIFACT_COMMENT_RESOLVE_TOOL = "artifact_comment_resolve";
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
  ].join(" ")
};

// node_modules/.bun/zod@4.4.3/node_modules/zod/v4/core/core.js
var _a;
function $constructor(name, initializer, params) {
  function init(inst, def) {
    if (!inst._zod) {
      Object.defineProperty(inst, "_zod", {
        value: {
          def,
          constr: _,
          traits: new Set
        },
        enumerable: false
      });
    }
    if (inst._zod.traits.has(name)) {
      return;
    }
    inst._zod.traits.add(name);
    initializer(inst, def);
    const proto = _.prototype;
    const keys = Object.keys(proto);
    for (let i = 0;i < keys.length; i++) {
      const k = keys[i];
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
    var _a;
    const inst = params?.Parent ? new Definition : this;
    init(inst, def);
    (_a = inst._zod).deferred ?? (_a.deferred = []);
    for (const fn of inst._zod.deferred) {
      fn();
    }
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
var $brand = Symbol("zod_brand");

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
// node_modules/.bun/zod@4.4.3/node_modules/zod/v4/core/util.js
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
function cached(getter) {
  const set = false;
  return {
    get value() {
      if (!set) {
        const value = getter();
        Object.defineProperty(this, "value", { value });
        return value;
      }
      throw new Error("cached value already set");
    }
  };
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
  const tolerance = Number.EPSILON * Math.max(Math.abs(ratio), 1);
  if (Math.abs(ratio - roundedRatio) < tolerance)
    return 0;
  return ratio - roundedRatio;
}
var EVALUATING = /* @__PURE__ */ Symbol("evaluating");
function defineLazy(object, key, getter) {
  let value = undefined;
  Object.defineProperty(object, key, {
    get() {
      if (value === EVALUATING) {
        return;
      }
      if (value === undefined) {
        value = EVALUATING;
        value = getter();
      }
      return value;
    },
    set(v) {
      Object.defineProperty(object, key, {
        value: v
      });
    },
    configurable: true
  });
}
function assignProp(target, prop, value) {
  Object.defineProperty(target, prop, {
    value,
    writable: true,
    enumerable: true,
    configurable: true
  });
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
    return shape[k]._zod.optin === "optional" && shape[k]._zod.optout === "optional";
  });
}
var NUMBER_FORMAT_RANGES = {
  safeint: [Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
  int32: [-2147483648, 2147483647],
  uint32: [0, 4294967295],
  float32: [-340282346638528860000000000000000000000, 340282346638528860000000000000000000000],
  float64: [-Number.MAX_VALUE, Number.MAX_VALUE]
};
function pick(schema, mask) {
  const currDef = schema._zod.def;
  const checks = currDef.checks;
  const hasChecks = checks && checks.length > 0;
  if (hasChecks) {
    throw new Error(".pick() cannot be used on object schemas containing refinements");
  }
  const def = mergeDefs(schema._zod.def, {
    get shape() {
      const newShape = {};
      for (const key in mask) {
        if (!(key in currDef.shape)) {
          throw new Error(`Unrecognized key: "${key}"`);
        }
        if (!mask[key])
          continue;
        newShape[key] = currDef.shape[key];
      }
      assignProp(this, "shape", newShape);
      return newShape;
    },
    checks: []
  });
  return clone(schema, def);
}
function omit(schema, mask) {
  const currDef = schema._zod.def;
  const checks = currDef.checks;
  const hasChecks = checks && checks.length > 0;
  if (hasChecks) {
    throw new Error(".omit() cannot be used on object schemas containing refinements");
  }
  const def = mergeDefs(schema._zod.def, {
    get shape() {
      const newShape = { ...schema._zod.def.shape };
      for (const key in mask) {
        if (!(key in currDef.shape)) {
          throw new Error(`Unrecognized key: "${key}"`);
        }
        if (!mask[key])
          continue;
        delete newShape[key];
      }
      assignProp(this, "shape", newShape);
      return newShape;
    },
    checks: []
  });
  return clone(schema, def);
}
function extend(schema, shape) {
  if (!isPlainObject(shape)) {
    throw new Error("Invalid input to extend: expected a plain object");
  }
  const checks = schema._zod.def.checks;
  const hasChecks = checks && checks.length > 0;
  if (hasChecks) {
    const existingShape = schema._zod.def.shape;
    for (const key in shape) {
      if (Object.getOwnPropertyDescriptor(existingShape, key) !== undefined) {
        throw new Error("Cannot overwrite keys on object schemas containing refinements. Use `.safeExtend()` instead.");
      }
    }
  }
  const def = mergeDefs(schema._zod.def, {
    get shape() {
      const _shape = { ...schema._zod.def.shape, ...shape };
      assignProp(this, "shape", _shape);
      return _shape;
    }
  });
  return clone(schema, def);
}
function safeExtend(schema, shape) {
  if (!isPlainObject(shape)) {
    throw new Error("Invalid input to safeExtend: expected a plain object");
  }
  const def = mergeDefs(schema._zod.def, {
    get shape() {
      const _shape = { ...schema._zod.def.shape, ...shape };
      assignProp(this, "shape", _shape);
      return _shape;
    }
  });
  return clone(schema, def);
}
function merge(a, b) {
  if (a._zod.def.checks?.length) {
    throw new Error(".merge() cannot be used on object schemas containing refinements. Use .safeExtend() instead.");
  }
  const def = mergeDefs(a._zod.def, {
    get shape() {
      const _shape = { ...a._zod.def.shape, ...b._zod.def.shape };
      assignProp(this, "shape", _shape);
      return _shape;
    },
    get catchall() {
      return b._zod.def.catchall;
    },
    checks: b._zod.def.checks ?? []
  });
  return clone(a, def);
}
function partial(Class, schema, mask) {
  const currDef = schema._zod.def;
  const checks = currDef.checks;
  const hasChecks = checks && checks.length > 0;
  if (hasChecks) {
    throw new Error(".partial() cannot be used on object schemas containing refinements");
  }
  const def = mergeDefs(schema._zod.def, {
    get shape() {
      const oldShape = schema._zod.def.shape;
      const shape = { ...oldShape };
      if (mask) {
        for (const key in mask) {
          if (!(key in oldShape)) {
            throw new Error(`Unrecognized key: "${key}"`);
          }
          if (!mask[key])
            continue;
          shape[key] = Class ? new Class({
            type: "optional",
            innerType: oldShape[key]
          }) : oldShape[key];
        }
      } else {
        for (const key in oldShape) {
          shape[key] = Class ? new Class({
            type: "optional",
            innerType: oldShape[key]
          }) : oldShape[key];
        }
      }
      assignProp(this, "shape", shape);
      return shape;
    },
    checks: []
  });
  return clone(schema, def);
}
function required(Class, schema, mask) {
  const def = mergeDefs(schema._zod.def, {
    get shape() {
      const oldShape = schema._zod.def.shape;
      const shape = { ...oldShape };
      if (mask) {
        for (const key in mask) {
          if (!(key in shape)) {
            throw new Error(`Unrecognized key: "${key}"`);
          }
          if (!mask[key])
            continue;
          shape[key] = new Class({
            type: "nonoptional",
            innerType: oldShape[key]
          });
        }
      } else {
        for (const key in oldShape) {
          shape[key] = new Class({
            type: "nonoptional",
            innerType: oldShape[key]
          });
        }
      }
      assignProp(this, "shape", shape);
      return shape;
    }
  });
  return clone(schema, def);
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
function finalizeIssue(iss, ctx, config) {
  const message = iss.message ? iss.message : unwrapMessage(iss.inst?._zod.def?.error?.(iss)) ?? unwrapMessage(ctx?.error?.(iss)) ?? unwrapMessage(config.customError?.(iss)) ?? unwrapMessage(config.localeError?.(iss)) ?? "Invalid input";
  const { inst: _inst, continue: _continue, input: _input, ...rest } = iss;
  rest.path ?? (rest.path = []);
  rest.message = message;
  if (ctx?.reportInput) {
    rest.input = _input;
  }
  return rest;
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

// node_modules/.bun/zod@4.4.3/node_modules/zod/v4/core/errors.js
var initializer = (inst, def) => {
  inst.name = "$ZodError";
  Object.defineProperty(inst, "_zod", {
    value: inst._zod,
    enumerable: false
  });
  Object.defineProperty(inst, "issues", {
    value: def,
    enumerable: false
  });
  inst.message = JSON.stringify(def, jsonStringifyReplacer, 2);
  Object.defineProperty(inst, "toString", {
    value: () => inst.message,
    enumerable: false
  });
};
var $ZodError = $constructor("$ZodError", initializer);
var $ZodRealError = $constructor("$ZodError", initializer, { Parent: Error });
function flattenError(error, mapper = (issue) => issue.message) {
  const fieldErrors = {};
  const formErrors = [];
  for (const sub of error.issues) {
    if (sub.path.length > 0) {
      fieldErrors[sub.path[0]] = fieldErrors[sub.path[0]] || [];
      fieldErrors[sub.path[0]].push(mapper(sub));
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
            if (!terminal) {
              curr[el] = curr[el] || { _errors: [] };
            } else {
              curr[el] = curr[el] || { _errors: [] };
              curr[el]._errors.push(mapper(issue));
            }
            curr = curr[el];
            i++;
          }
        }
      }
    }
  };
  processError(error);
  return fieldErrors;
}

// node_modules/.bun/zod@4.4.3/node_modules/zod/v4/core/parse.js
var _parse = (_Err) => (schema, value, _ctx, _params) => {
  const ctx = _ctx ? { ..._ctx, async: false } : { async: false };
  const result = schema._zod.run({ value, issues: [] }, ctx);
  if (result instanceof Promise) {
    throw new $ZodAsyncError;
  }
  if (result.issues.length) {
    const e = new (_params?.Err ?? _Err)(result.issues.map((iss) => finalizeIssue(iss, ctx, config())));
    captureStackTrace(e, _params?.callee);
    throw e;
  }
  return result.value;
};
var _parseAsync = (_Err) => async (schema, value, _ctx, params) => {
  const ctx = _ctx ? { ..._ctx, async: true } : { async: true };
  let result = schema._zod.run({ value, issues: [] }, ctx);
  if (result instanceof Promise)
    result = await result;
  if (result.issues.length) {
    const e = new (params?.Err ?? _Err)(result.issues.map((iss) => finalizeIssue(iss, ctx, config())));
    captureStackTrace(e, params?.callee);
    throw e;
  }
  return result.value;
};
var _safeParse = (_Err) => (schema, value, _ctx) => {
  const ctx = _ctx ? { ..._ctx, async: false } : { async: false };
  const result = schema._zod.run({ value, issues: [] }, ctx);
  if (result instanceof Promise) {
    throw new $ZodAsyncError;
  }
  return result.issues.length ? {
    success: false,
    error: new (_Err ?? $ZodError)(result.issues.map((iss) => finalizeIssue(iss, ctx, config())))
  } : { success: true, data: result.value };
};
var safeParse = /* @__PURE__ */ _safeParse($ZodRealError);
var _safeParseAsync = (_Err) => async (schema, value, _ctx) => {
  const ctx = _ctx ? { ..._ctx, async: true } : { async: true };
  let result = schema._zod.run({ value, issues: [] }, ctx);
  if (result instanceof Promise)
    result = await result;
  return result.issues.length ? {
    success: false,
    error: new _Err(result.issues.map((iss) => finalizeIssue(iss, ctx, config())))
  } : { success: true, data: result.value };
};
var safeParseAsync = /* @__PURE__ */ _safeParseAsync($ZodRealError);
var _encode = (_Err) => (schema, value, _ctx) => {
  const ctx = _ctx ? { ..._ctx, direction: "backward" } : { direction: "backward" };
  return _parse(_Err)(schema, value, ctx);
};
var _decode = (_Err) => (schema, value, _ctx) => {
  return _parse(_Err)(schema, value, _ctx);
};
var _encodeAsync = (_Err) => async (schema, value, _ctx) => {
  const ctx = _ctx ? { ..._ctx, direction: "backward" } : { direction: "backward" };
  return _parseAsync(_Err)(schema, value, ctx);
};
var _decodeAsync = (_Err) => async (schema, value, _ctx) => {
  return _parseAsync(_Err)(schema, value, _ctx);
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
// node_modules/.bun/zod@4.4.3/node_modules/zod/v4/core/regexes.js
var cuid = /^[cC][0-9a-z]{6,}$/;
var cuid2 = /^[0-9a-z]+$/;
var ulid = /^[0-9A-HJKMNP-TV-Za-hjkmnp-tv-z]{26}$/;
var xid = /^[0-9a-vA-V]{20}$/;
var ksuid = /^[A-Za-z0-9]{27}$/;
var nanoid = /^[a-zA-Z0-9_-]{21}$/;
var duration = /^P(?:(\d+W)|(?!.*W)(?=\d|T\d)(\d+Y)?(\d+M)?(\d+D)?(T(?=\d)(\d+H)?(\d+M)?(\d+([.,]\d+)?S)?)?)$/;
var guid = /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$/;
var uuid = (version) => {
  if (!version)
    return /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/;
  return new RegExp(`^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-${version}[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12})$`);
};
var email = /^(?!\.)(?!.*\.\.)([A-Za-z0-9_'+\-\.]*)[A-Za-z0-9_+-]@([A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$/;
var _emoji = `^(\\p{Extended_Pictographic}|\\p{Emoji_Component})+$`;
function emoji() {
  return new RegExp(_emoji, "u");
}
var ipv4 = /^(?:(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\.){3}(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])$/;
var ipv6 = /^(([0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,7}:|([0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,5}(:[0-9a-fA-F]{1,4}){1,2}|([0-9a-fA-F]{1,4}:){1,4}(:[0-9a-fA-F]{1,4}){1,3}|([0-9a-fA-F]{1,4}:){1,3}(:[0-9a-fA-F]{1,4}){1,4}|([0-9a-fA-F]{1,4}:){1,2}(:[0-9a-fA-F]{1,4}){1,5}|[0-9a-fA-F]{1,4}:((:[0-9a-fA-F]{1,4}){1,6})|:((:[0-9a-fA-F]{1,4}){1,7}|:))$/;
var cidrv4 = /^((25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\.){3}(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\/([0-9]|[1-2][0-9]|3[0-2])$/;
var cidrv6 = /^(([0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}|::|([0-9a-fA-F]{1,4})?::([0-9a-fA-F]{1,4}:?){0,6})\/(12[0-8]|1[01][0-9]|[1-9]?[0-9])$/;
var base64 = /^$|^(?:[0-9a-zA-Z+/]{4})*(?:(?:[0-9a-zA-Z+/]{2}==)|(?:[0-9a-zA-Z+/]{3}=))?$/;
var base64url = /^[A-Za-z0-9_-]*$/;
var httpProtocol = /^https?$/;
var e164 = /^\+[1-9]\d{6,14}$/;
var dateSource = `(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))`;
var date = /* @__PURE__ */ new RegExp(`^${dateSource}$`);
function timeSource(args) {
  const hhmm = `(?:[01]\\d|2[0-3]):[0-5]\\d`;
  const regex = typeof args.precision === "number" ? args.precision === -1 ? `${hhmm}` : args.precision === 0 ? `${hhmm}:[0-5]\\d` : `${hhmm}:[0-5]\\d\\.\\d{${args.precision}}` : `${hhmm}(?::[0-5]\\d(?:\\.\\d+)?)?`;
  return regex;
}
function time(args) {
  return new RegExp(`^${timeSource(args)}$`);
}
function datetime(args) {
  const time = timeSource({ precision: args.precision });
  const opts = ["Z"];
  if (args.local)
    opts.push("");
  if (args.offset)
    opts.push(`([+-](?:[01]\\d|2[0-3]):[0-5]\\d)`);
  const timeRegex = `${time}(?:${opts.join("|")})`;
  return new RegExp(`^${dateSource}T(?:${timeRegex})$`);
}
var string = (params) => {
  const regex = params ? `[\\s\\S]{${params?.minimum ?? 0},${params?.maximum ?? ""}}` : `[\\s\\S]*`;
  return new RegExp(`^${regex}$`);
};
var integer = /^-?\d+$/;
var number = /^-?\d+(?:\.\d+)?$/;
var boolean = /^(?:true|false)$/i;
var lowercase = /^[^A-Z]*$/;
var uppercase = /^[^a-z]*$/;

// node_modules/.bun/zod@4.4.3/node_modules/zod/v4/core/checks.js
var $ZodCheck = /* @__PURE__ */ $constructor("$ZodCheck", (inst, def) => {
  var _a;
  inst._zod ?? (inst._zod = {});
  inst._zod.def = def;
  (_a = inst._zod).onattach ?? (_a.onattach = []);
});
var numericOriginMap = {
  number: "number",
  bigint: "bigint",
  object: "date"
};
var $ZodCheckLessThan = /* @__PURE__ */ $constructor("$ZodCheckLessThan", (inst, def) => {
  $ZodCheck.init(inst, def);
  const origin = numericOriginMap[typeof def.value];
  inst._zod.onattach.push((inst) => {
    const bag = inst._zod.bag;
    const curr = (def.inclusive ? bag.maximum : bag.exclusiveMaximum) ?? Number.POSITIVE_INFINITY;
    if (def.value < curr) {
      if (def.inclusive)
        bag.maximum = def.value;
      else
        bag.exclusiveMaximum = def.value;
    }
  });
  inst._zod.check = (payload) => {
    if (def.inclusive ? payload.value <= def.value : payload.value < def.value) {
      return;
    }
    payload.issues.push({
      origin,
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
  inst._zod.onattach.push((inst) => {
    const bag = inst._zod.bag;
    const curr = (def.inclusive ? bag.minimum : bag.exclusiveMinimum) ?? Number.NEGATIVE_INFINITY;
    if (def.value > curr) {
      if (def.inclusive)
        bag.minimum = def.value;
      else
        bag.exclusiveMinimum = def.value;
    }
  });
  inst._zod.check = (payload) => {
    if (def.inclusive ? payload.value >= def.value : payload.value > def.value) {
      return;
    }
    payload.issues.push({
      origin,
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
  inst._zod.onattach.push((inst) => {
    var _a;
    (_a = inst._zod.bag).multipleOf ?? (_a.multipleOf = def.value);
  });
  inst._zod.check = (payload) => {
    if (typeof payload.value !== typeof def.value)
      throw new Error("Cannot mix number and bigint in multiple_of check.");
    const isMultiple = typeof payload.value === "bigint" ? payload.value % def.value === BigInt(0) : floatSafeRemainder(payload.value, def.value) === 0;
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
  inst._zod.onattach.push((inst) => {
    const bag = inst._zod.bag;
    bag.format = def.format;
    bag.minimum = minimum;
    bag.maximum = maximum;
    if (isInt)
      bag.pattern = integer;
  });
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
  (_a = inst._zod.def).when ?? (_a.when = (payload) => {
    const val = payload.value;
    return !nullish(val) && val.length !== undefined;
  });
  inst._zod.onattach.push((inst) => {
    const curr = inst._zod.bag.maximum ?? Number.POSITIVE_INFINITY;
    if (def.maximum < curr)
      inst._zod.bag.maximum = def.maximum;
  });
  inst._zod.check = (payload) => {
    const input = payload.value;
    const length = input.length;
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
  (_a = inst._zod.def).when ?? (_a.when = (payload) => {
    const val = payload.value;
    return !nullish(val) && val.length !== undefined;
  });
  inst._zod.onattach.push((inst) => {
    const curr = inst._zod.bag.minimum ?? Number.NEGATIVE_INFINITY;
    if (def.minimum > curr)
      inst._zod.bag.minimum = def.minimum;
  });
  inst._zod.check = (payload) => {
    const input = payload.value;
    const length = input.length;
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
  (_a = inst._zod.def).when ?? (_a.when = (payload) => {
    const val = payload.value;
    return !nullish(val) && val.length !== undefined;
  });
  inst._zod.onattach.push((inst) => {
    const bag = inst._zod.bag;
    bag.minimum = def.length;
    bag.maximum = def.length;
    bag.length = def.length;
  });
  inst._zod.check = (payload) => {
    const input = payload.value;
    const length = input.length;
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
  inst._zod.onattach.push((inst) => {
    const bag = inst._zod.bag;
    bag.format = def.format;
    if (def.pattern) {
      bag.patterns ?? (bag.patterns = new Set);
      bag.patterns.add(def.pattern);
    }
  });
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
  const pattern = new RegExp(typeof def.position === "number" ? `^.{${def.position}}${escapedRegex}` : escapedRegex);
  def.pattern = pattern;
  inst._zod.onattach.push((inst) => {
    const bag = inst._zod.bag;
    bag.patterns ?? (bag.patterns = new Set);
    bag.patterns.add(pattern);
  });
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
  inst._zod.onattach.push((inst) => {
    const bag = inst._zod.bag;
    bag.patterns ?? (bag.patterns = new Set);
    bag.patterns.add(pattern);
  });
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
  inst._zod.onattach.push((inst) => {
    const bag = inst._zod.bag;
    bag.patterns ?? (bag.patterns = new Set);
    bag.patterns.add(pattern);
  });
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

// node_modules/.bun/zod@4.4.3/node_modules/zod/v4/core/doc.js
class Doc {
  constructor(args = []) {
    this.content = [];
    this.indent = 0;
    if (this)
      this.args = args;
  }
  indented(fn) {
    this.indent += 1;
    fn(this);
    this.indent -= 1;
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
    const args = this?.args;
    const content = this?.content ?? [``];
    const lines = [...content.map((x) => `  ${x}`)];
    return new F(...args, lines.join(`
`));
  }
}

// node_modules/.bun/zod@4.4.3/node_modules/zod/v4/core/versions.js
var version = {
  major: 4,
  minor: 4,
  patch: 3
};

// node_modules/.bun/zod@4.4.3/node_modules/zod/v4/core/schemas.js
var $ZodType = /* @__PURE__ */ $constructor("$ZodType", (inst, def) => {
  var _a;
  inst ?? (inst = {});
  inst._zod.def = def;
  inst._zod.bag = inst._zod.bag || {};
  inst._zod.version = version;
  const checks = [...inst._zod.def.checks ?? []];
  if (inst._zod.traits.has("$ZodCheck")) {
    checks.unshift(inst);
  }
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
            if (!isAborted)
              isAborted = aborted(payload, currLen);
          });
        } else {
          const nextLen = payload.issues.length;
          if (nextLen === currLen)
            continue;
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
  defineLazy(inst, "~standard", () => ({
    validate: (value) => {
      try {
        const r = safeParse(inst, value);
        return r.success ? { value: r.data } : { issues: r.error?.issues };
      } catch (_) {
        return safeParseAsync(inst, value).then((r) => r.success ? { value: r.data } : { issues: r.error?.issues });
      }
    },
    vendor: "zod",
    version: 1
  }));
});
var $ZodString = /* @__PURE__ */ $constructor("$ZodString", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.pattern = [...inst?._zod.bag?.patterns ?? []].pop() ?? string(inst._zod.bag);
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
var $ZodURL = /* @__PURE__ */ $constructor("$ZodURL", (inst, def) => {
  $ZodStringFormat.init(inst, def);
  inst._zod.check = (payload) => {
    try {
      const trimmed = payload.value.trim();
      if (!def.normalize && def.protocol?.source === httpProtocol.source) {
        if (!/^https?:\/\//i.test(trimmed)) {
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
      }
      const url = new URL(trimmed);
      if (def.hostname) {
        def.hostname.lastIndex = 0;
        if (!def.hostname.test(url.hostname)) {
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
      }
      if (def.protocol) {
        def.protocol.lastIndex = 0;
        if (!def.protocol.test(url.protocol.endsWith(":") ? url.protocol.slice(0, -1) : url.protocol)) {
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
      }
      if (def.normalize) {
        payload.value = url.href;
      } else {
        payload.value = trimmed;
      }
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
  def.pattern ?? (def.pattern = nanoid);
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
  inst._zod.bag.format = `ipv4`;
});
var $ZodIPv6 = /* @__PURE__ */ $constructor("$ZodIPv6", (inst, def) => {
  def.pattern ?? (def.pattern = ipv6);
  $ZodStringFormat.init(inst, def);
  inst._zod.bag.format = `ipv6`;
  inst._zod.check = (payload) => {
    try {
      new URL(`http://[${payload.value}]`);
    } catch {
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
var $ZodCIDRv6 = /* @__PURE__ */ $constructor("$ZodCIDRv6", (inst, def) => {
  def.pattern ?? (def.pattern = cidrv6);
  $ZodStringFormat.init(inst, def);
  inst._zod.check = (payload) => {
    const parts = payload.value.split("/");
    try {
      if (parts.length !== 2)
        throw new Error;
      const [address, prefix] = parts;
      if (!prefix)
        throw new Error;
      const prefixNum = Number(prefix);
      if (`${prefixNum}` !== prefix)
        throw new Error;
      if (prefixNum < 0 || prefixNum > 128)
        throw new Error;
      new URL(`http://[${address}]`);
    } catch {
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
var $ZodBase64 = /* @__PURE__ */ $constructor("$ZodBase64", (inst, def) => {
  def.pattern ?? (def.pattern = base64);
  $ZodStringFormat.init(inst, def);
  inst._zod.bag.contentEncoding = "base64";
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
function isValidBase64URL(data) {
  if (!base64url.test(data))
    return false;
  const base64 = data.replace(/[-_]/g, (c) => c === "-" ? "+" : "/");
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
  return isValidBase64(padded);
}
var $ZodBase64URL = /* @__PURE__ */ $constructor("$ZodBase64URL", (inst, def) => {
  def.pattern ?? (def.pattern = base64url);
  $ZodStringFormat.init(inst, def);
  inst._zod.bag.contentEncoding = "base64url";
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
  inst._zod.pattern = inst._zod.bag.pattern ?? number;
  inst._zod.parse = (payload, _ctx) => {
    if (def.coerce)
      try {
        payload.value = Number(payload.value);
      } catch (_) {}
    const input = payload.value;
    if (typeof input === "number" && !Number.isNaN(input) && Number.isFinite(input)) {
      return payload;
    }
    const received = typeof input === "number" ? Number.isNaN(input) ? "NaN" : !Number.isFinite(input) ? "Infinity" : undefined : undefined;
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
function handleArrayResult(result, final, index) {
  if (result.issues.length) {
    final.issues.push(...prefixIssues(index, result.issues));
  }
  final.value[index] = result.value;
}
var $ZodArray = /* @__PURE__ */ $constructor("$ZodArray", (inst, def) => {
  $ZodType.init(inst, def);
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
    payload.value = Array(input.length);
    const proms = [];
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
      }
    }
    if (proms.length) {
      return Promise.all(proms).then(() => payload);
    }
    return payload;
  };
});
function handlePropertyResult(result, final, key, input, isOptionalIn, isOptionalOut) {
  const isPresent = key in input;
  if (result.issues.length) {
    if (isOptionalIn && isOptionalOut && !isPresent) {
      return;
    }
    final.issues.push(...prefixIssues(key, result.issues));
  }
  if (!isPresent && !isOptionalIn) {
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
    if (isPresent) {
      final.value[key] = undefined;
    }
  } else {
    final.value[key] = result.value;
  }
}
function normalizeDef(def) {
  const keys = Object.keys(def.shape);
  for (const k of keys) {
    if (!def.shape?.[k]?._zod?.traits?.has("$ZodType")) {
      throw new Error(`Invalid element at key "${k}": expected a Zod schema`);
    }
  }
  const okeys = optionalKeys(def.shape);
  return {
    ...def,
    keys,
    keySet: new Set(keys),
    numKeys: keys.length,
    optionalKeys: new Set(okeys)
  };
}
function handleCatchall(proms, input, payload, ctx, def, inst) {
  const unrecognized = [];
  const keySet = def.keySet;
  const _catchall = def.catchall._zod;
  const t = _catchall.def.type;
  const isOptionalIn = _catchall.optin === "optional";
  const isOptionalOut = _catchall.optout === "optional";
  for (const key in input) {
    if (key === "__proto__")
      continue;
    if (keySet.has(key))
      continue;
    if (t === "never") {
      unrecognized.push(key);
      continue;
    }
    const r = _catchall.run({ value: input[key], issues: [] }, ctx);
    if (r instanceof Promise) {
      proms.push(r.then((r) => handlePropertyResult(r, payload, key, input, isOptionalIn, isOptionalOut)));
    } else {
      handlePropertyResult(r, payload, key, input, isOptionalIn, isOptionalOut);
    }
  }
  if (unrecognized.length) {
    payload.issues.push({
      code: "unrecognized_keys",
      keys: unrecognized,
      input,
      inst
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
  if (!desc?.get) {
    const sh = def.shape;
    Object.defineProperty(def, "shape", {
      get: () => {
        const newSh = { ...sh };
        Object.defineProperty(def, "shape", {
          value: newSh
        });
        return newSh;
      }
    });
  }
  const _normalized = cached(() => normalizeDef(def));
  defineLazy(inst._zod, "propValues", () => {
    const shape = def.shape;
    const propValues = {};
    for (const key in shape) {
      const field = shape[key]._zod;
      if (field.values) {
        propValues[key] ?? (propValues[key] = new Set);
        for (const v of field.values)
          propValues[key].add(v);
      }
    }
    return propValues;
  });
  const isObject2 = isObject;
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
    payload.value = {};
    const proms = [];
    const shape = value.shape;
    for (const key of value.keys) {
      const el = shape[key];
      const isOptionalIn = el._zod.optin === "optional";
      const isOptionalOut = el._zod.optout === "optional";
      const r = el._zod.run({ value: input[key], issues: [] }, ctx);
      if (r instanceof Promise) {
        proms.push(r.then((r) => handlePropertyResult(r, payload, key, input, isOptionalIn, isOptionalOut)));
      } else {
        handlePropertyResult(r, payload, key, input, isOptionalIn, isOptionalOut);
      }
    }
    if (!catchall) {
      return proms.length ? Promise.all(proms).then(() => payload) : payload;
    }
    return handleCatchall(proms, input, payload, ctx, _normalized.value, inst);
  };
});
var $ZodObjectJIT = /* @__PURE__ */ $constructor("$ZodObjectJIT", (inst, def) => {
  $ZodObject.init(inst, def);
  const superParse = inst._zod.parse;
  const _normalized = cached(() => normalizeDef(def));
  const generateFastpass = (shape) => {
    const doc = new Doc(["shape", "payload", "ctx"]);
    const normalized = _normalized.value;
    const parseStr = (key) => {
      const k = esc(key);
      return `shape[${k}]._zod.run({ value: input[${k}], issues: [] }, ctx)`;
    };
    doc.write(`const input = payload.value;`);
    const ids = Object.create(null);
    let counter = 0;
    for (const key of normalized.keys) {
      ids[key] = `key_${counter++}`;
    }
    doc.write(`const newResult = {};`);
    for (const key of normalized.keys) {
      const id = ids[key];
      const k = esc(key);
      const schema = shape[key];
      const isOptionalIn = schema?._zod?.optin === "optional";
      const isOptionalOut = schema?._zod?.optout === "optional";
      doc.write(`const ${id} = ${parseStr(key)};`);
      if (isOptionalIn && isOptionalOut) {
        doc.write(`
        if (${id}.issues.length) {
          if (${k} in input) {
            payload.issues = payload.issues.concat(${id}.issues.map(iss => ({
              ...iss,
              path: iss.path ? [${k}, ...iss.path] : [${k}]
            })));
          }
        }
        
        if (${id}.value === undefined) {
          if (${k} in input) {
            newResult[${k}] = undefined;
          }
        } else {
          newResult[${k}] = ${id}.value;
        }
        
      `);
      } else if (!isOptionalIn) {
        doc.write(`
        const ${id}_present = ${k} in input;
        if (${id}.issues.length) {
          payload.issues = payload.issues.concat(${id}.issues.map(iss => ({
            ...iss,
            path: iss.path ? [${k}, ...iss.path] : [${k}]
          })));
        }
        if (!${id}_present && !${id}.issues.length) {
          payload.issues.push({
            code: "invalid_type",
            expected: "nonoptional",
            input: undefined,
            path: [${k}]
          });
        }

        if (${id}_present) {
          if (${id}.value === undefined) {
            newResult[${k}] = undefined;
          } else {
            newResult[${k}] = ${id}.value;
          }
        }

      `);
      } else {
        doc.write(`
        if (${id}.issues.length) {
          payload.issues = payload.issues.concat(${id}.issues.map(iss => ({
            ...iss,
            path: iss.path ? [${k}, ...iss.path] : [${k}]
          })));
        }
        
        if (${id}.value === undefined) {
          if (${k} in input) {
            newResult[${k}] = undefined;
          }
        } else {
          newResult[${k}] = ${id}.value;
        }
        
      `);
      }
    }
    doc.write(`payload.value = newResult;`);
    doc.write(`return payload;`);
    const fn = doc.compile();
    return (payload, ctx) => fn(shape, payload, ctx);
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
      return handleCatchall([], input, payload, ctx, value, inst);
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
  defineLazy(inst._zod, "optin", () => def.options.some((o) => o._zod.optin === "optional") ? "optional" : undefined);
  defineLazy(inst._zod, "optout", () => def.options.some((o) => o._zod.optout === "optional") ? "optional" : undefined);
  defineLazy(inst._zod, "values", () => {
    if (def.options.every((o) => o._zod.values)) {
      return new Set(def.options.flatMap((option) => Array.from(option._zod.values)));
    }
    return;
  });
  defineLazy(inst._zod, "pattern", () => {
    if (def.options.every((o) => o._zod.pattern)) {
      const patterns = def.options.map((o) => o._zod.pattern);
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
    for (const key of sharedKeys) {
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
  for (const iss of left.issues) {
    if (iss.code === "unrecognized_keys") {
      unrecIssue ?? (unrecIssue = iss);
      for (const k of iss.keys) {
        if (!unrecKeys.has(k))
          unrecKeys.set(k, {});
        unrecKeys.get(k).l = true;
      }
    } else {
      result.issues.push(iss);
    }
  }
  for (const iss of right.issues) {
    if (iss.code === "unrecognized_keys") {
      for (const k of iss.keys) {
        if (!unrecKeys.has(k))
          unrecKeys.set(k, {});
        unrecKeys.get(k).r = true;
      }
    } else {
      result.issues.push(iss);
    }
  }
  const bothKeys = [...unrecKeys].filter(([, f]) => f.l && f.r).map(([k]) => k);
  if (bothKeys.length && unrecIssue) {
    result.issues.push({ ...unrecIssue, keys: bothKeys });
  }
  if (aborted(result))
    return result;
  const merged = mergeValues(left.value, right.value);
  if (!merged.valid) {
    throw new Error(`Unmergable intersection. Error path: ` + `${JSON.stringify(merged.mergeErrorPath)}`);
  }
  result.value = merged.data;
  return result;
}
var $ZodRecord = /* @__PURE__ */ $constructor("$ZodRecord", (inst, def) => {
  $ZodType.init(inst, def);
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
    if (values) {
      payload.value = {};
      const recordKeys = new Set;
      for (const key of values) {
        if (typeof key === "string" || typeof key === "number" || typeof key === "symbol") {
          recordKeys.add(typeof key === "number" ? key.toString() : key);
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
          unrecognized = unrecognized ?? [];
          unrecognized.push(key);
        }
      }
      if (unrecognized && unrecognized.length > 0) {
        payload.issues.push({
          code: "unrecognized_keys",
          input,
          inst,
          keys: unrecognized
        });
      }
    } else {
      payload.value = {};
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
        const result = def.valueType._zod.run({ value: input[key], issues: [] }, ctx);
        if (result instanceof Promise) {
          proms.push(result.then((result) => {
            if (result.issues.length) {
              payload.issues.push(...prefixIssues(key, result.issues));
            }
            payload.value[keyResult.value] = result.value;
          }));
        } else {
          if (result.issues.length) {
            payload.issues.push(...prefixIssues(key, result.issues));
          }
          payload.value[keyResult.value] = result.value;
        }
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
  inst._zod.pattern = new RegExp(`^(${values.filter((k) => propertyKeyTypes.has(typeof k)).map((o) => typeof o === "string" ? escapeRegex(o) : o.toString()).join("|")})$`);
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
  if (def.values.length === 0) {
    throw new Error("Cannot create literal schema with no valid values");
  }
  const values = new Set(def.values);
  inst._zod.values = values;
  inst._zod.pattern = new RegExp(`^(${def.values.map((o) => typeof o === "string" ? escapeRegex(o) : o ? escapeRegex(o.toString()) : String(o)).join("|")})$`);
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
  inst._zod.parse = (payload, ctx) => {
    if (ctx.direction === "backward") {
      throw new $ZodEncodeError(inst.constructor.name);
    }
    const _out = def.transform(payload.value, payload);
    if (ctx.async) {
      const output = _out instanceof Promise ? _out : Promise.resolve(_out);
      return output.then((output) => {
        payload.value = output;
        payload.fallback = true;
        return payload;
      });
    }
    if (_out instanceof Promise) {
      throw new $ZodAsyncError;
    }
    payload.value = _out;
    payload.fallback = true;
    return payload;
  };
});
function handleOptionalResult(result, input) {
  if (input === undefined && (result.issues.length || result.fallback)) {
    return { issues: [], value: undefined };
  }
  return result;
}
var $ZodOptional = /* @__PURE__ */ $constructor("$ZodOptional", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.optin = "optional";
  inst._zod.optout = "optional";
  defineLazy(inst._zod, "values", () => {
    return def.innerType._zod.values ? new Set([...def.innerType._zod.values, undefined]) : undefined;
  });
  defineLazy(inst._zod, "pattern", () => {
    const pattern = def.innerType._zod.pattern;
    return pattern ? new RegExp(`^(${cleanRegex(pattern.source)})?$`) : undefined;
  });
  inst._zod.parse = (payload, ctx) => {
    if (def.innerType._zod.optin === "optional") {
      const input = payload.value;
      const result = def.innerType._zod.run(payload, ctx);
      if (result instanceof Promise)
        return result.then((r) => handleOptionalResult(r, input));
      return handleOptionalResult(result, input);
    }
    if (payload.value === undefined) {
      return payload;
    }
    return def.innerType._zod.run(payload, ctx);
  };
});
var $ZodExactOptional = /* @__PURE__ */ $constructor("$ZodExactOptional", (inst, def) => {
  $ZodOptional.init(inst, def);
  defineLazy(inst._zod, "values", () => def.innerType._zod.values);
  defineLazy(inst._zod, "pattern", () => def.innerType._zod.pattern);
  inst._zod.parse = (payload, ctx) => {
    return def.innerType._zod.run(payload, ctx);
  };
});
var $ZodNullable = /* @__PURE__ */ $constructor("$ZodNullable", (inst, def) => {
  $ZodType.init(inst, def);
  defineLazy(inst._zod, "optin", () => def.innerType._zod.optin);
  defineLazy(inst._zod, "optout", () => def.innerType._zod.optout);
  defineLazy(inst._zod, "pattern", () => {
    const pattern = def.innerType._zod.pattern;
    return pattern ? new RegExp(`^(${cleanRegex(pattern.source)}|null)$`) : undefined;
  });
  defineLazy(inst._zod, "values", () => {
    return def.innerType._zod.values ? new Set([...def.innerType._zod.values, null]) : undefined;
  });
  inst._zod.parse = (payload, ctx) => {
    if (payload.value === null)
      return payload;
    return def.innerType._zod.run(payload, ctx);
  };
});
var $ZodDefault = /* @__PURE__ */ $constructor("$ZodDefault", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.optin = "optional";
  defineLazy(inst._zod, "values", () => def.innerType._zod.values);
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
  inst._zod.optin = "optional";
  defineLazy(inst._zod, "values", () => def.innerType._zod.values);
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
  defineLazy(inst._zod, "values", () => {
    const v = def.innerType._zod.values;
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
var $ZodCatch = /* @__PURE__ */ $constructor("$ZodCatch", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.optin = "optional";
  defineLazy(inst._zod, "optout", () => def.innerType._zod.optout);
  defineLazy(inst._zod, "values", () => def.innerType._zod.values);
  inst._zod.parse = (payload, ctx) => {
    if (ctx.direction === "backward") {
      return def.innerType._zod.run(payload, ctx);
    }
    const result = def.innerType._zod.run(payload, ctx);
    if (result instanceof Promise) {
      return result.then((result) => {
        payload.value = result.value;
        if (result.issues.length) {
          payload.value = def.catchValue({
            ...payload,
            error: {
              issues: result.issues.map((iss) => finalizeIssue(iss, ctx, config()))
            },
            input: payload.value
          });
          payload.issues = [];
          payload.fallback = true;
        }
        return payload;
      });
    }
    payload.value = result.value;
    if (result.issues.length) {
      payload.value = def.catchValue({
        ...payload,
        error: {
          issues: result.issues.map((iss) => finalizeIssue(iss, ctx, config()))
        },
        input: payload.value
      });
      payload.issues = [];
      payload.fallback = true;
    }
    return payload;
  };
});
var $ZodPipe = /* @__PURE__ */ $constructor("$ZodPipe", (inst, def) => {
  $ZodType.init(inst, def);
  defineLazy(inst._zod, "values", () => def.in._zod.values);
  defineLazy(inst._zod, "optin", () => def.in._zod.optin);
  defineLazy(inst._zod, "optout", () => def.out._zod.optout);
  defineLazy(inst._zod, "propValues", () => def.in._zod.propValues);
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
  if (left.issues.length) {
    left.aborted = true;
    return left;
  }
  return next._zod.run({ value: left.value, issues: left.issues, fallback: left.fallback }, ctx);
}
var $ZodReadonly = /* @__PURE__ */ $constructor("$ZodReadonly", (inst, def) => {
  $ZodType.init(inst, def);
  defineLazy(inst._zod, "propValues", () => def.innerType._zod.propValues);
  defineLazy(inst._zod, "values", () => def.innerType._zod.values);
  defineLazy(inst._zod, "optin", () => def.innerType?._zod?.optin);
  defineLazy(inst._zod, "optout", () => def.innerType?._zod?.optout);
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
// node_modules/.bun/zod@4.4.3/node_modules/zod/v4/locales/en.js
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
    jwt: "JWT",
    template_literal: "input"
  };
  const TypeDictionary = {
    nan: "NaN"
  };
  return (issue) => {
    switch (issue.code) {
      case "invalid_type": {
        const expected = TypeDictionary[issue.expected] ?? issue.expected;
        const receivedType = parsedType(issue.input);
        const received = TypeDictionary[receivedType] ?? receivedType;
        return `Invalid input: expected ${expected}, received ${received}`;
      }
      case "invalid_value":
        if (issue.values.length === 1)
          return `Invalid input: expected ${stringifyPrimitive(issue.values[0])}`;
        return `Invalid option: expected one of ${joinValues(issue.values, "|")}`;
      case "too_big": {
        const adj = issue.inclusive ? "<=" : "<";
        const sizing = getSizing(issue.origin);
        if (sizing)
          return `Too big: expected ${issue.origin ?? "value"} to have ${adj}${issue.maximum.toString()} ${sizing.unit ?? "elements"}`;
        return `Too big: expected ${issue.origin ?? "value"} to be ${adj}${issue.maximum.toString()}`;
      }
      case "too_small": {
        const adj = issue.inclusive ? ">=" : ">";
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
// node_modules/.bun/zod@4.4.3/node_modules/zod/v4/core/registries.js
var _a2;
var $output = Symbol("ZodOutput");
var $input = Symbol("ZodInput");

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
// node_modules/.bun/zod@4.4.3/node_modules/zod/v4/core/api.js
function _string(Class, params) {
  return new Class({
    type: "string",
    ...normalizeParams(params)
  });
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
  return new Class({
    type: "number",
    checks: [],
    ...normalizeParams(params)
  });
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
        _issue.input ?? (_issue.input = payload.value);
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
// node_modules/.bun/zod@4.4.3/node_modules/zod/v4/core/to-json-schema.js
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
    cycles: params?.cycles ?? "ref",
    reused: params?.reused ?? "inline",
    external: params?.external ?? undefined
  };
}
function process(schema, ctx, _params = { path: [], schemaPath: [] }) {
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
      process(parent, ctx, params);
      ctx.seen.get(parent).isParent = true;
    }
  }
  const meta = ctx.metadataRegistry.get(schema);
  if (meta)
    Object.assign(result.schema, meta);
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
function extractDefs(ctx, schema) {
  const root = ctx.seen.get(schema);
  if (!root)
    throw new Error("Unprocessed schema. This is a bug in Zod.");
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
      return { defId: id, ref: `${uriGenerator("__shared")}#/${defsSegment}/${id}` };
    }
    if (entry[1] === root) {
      return { ref: "#" };
    }
    const uriPrefix = `#`;
    const defUriPrefix = `${uriPrefix}/${defsSegment}/`;
    const defId = entry[1].schema.id ?? `__schema${ctx.counter++}`;
    return { defId, ref: defUriPrefix + defId };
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
        continue;
      }
    }
  }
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
        Object.assign(schema, refSchema);
      }
      Object.assign(schema, _cached);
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
  for (const entry of [...ctx.seen.entries()].reverse()) {
    flattenRef(entry[0]);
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
  Object.assign(result, root.def ?? root.schema);
  const rootMetaId = ctx.metadataRegistry.get(schema)?.id;
  if (rootMetaId !== undefined && result.id === rootMetaId)
    delete result.id;
  const defs = ctx.external?.defs ?? {};
  for (const entry of ctx.seen.entries()) {
    const seen = entry[1];
    if (seen.def && seen.defId) {
      if (seen.def.id === seen.defId)
        delete seen.def.id;
      defs[seen.defId] = seen.def;
    }
  }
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
  if (def.type === "promise" || def.type === "optional" || def.type === "nonoptional" || def.type === "nullable" || def.type === "readonly" || def.type === "default" || def.type === "prefault") {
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
  process(schema, ctx);
  extractDefs(ctx, schema);
  return finalize(ctx, schema);
};
var createStandardJSONSchemaMethod = (schema, io, processors = {}) => (params) => {
  const { libraryOptions, target } = params ?? {};
  const ctx = initializeContext({ ...libraryOptions ?? {}, target, io, processors });
  process(schema, ctx);
  extractDefs(ctx, schema);
  return finalize(ctx, schema);
};
// node_modules/.bun/zod@4.4.3/node_modules/zod/v4/core/json-schema-processors.js
var formatMap = {
  guid: "uuid",
  url: "uri",
  datetime: "date-time",
  json_string: "json-string",
  regex: ""
};
var stringProcessor = (schema, ctx, _json, _params) => {
  const json = _json;
  json.type = "string";
  const { minimum, maximum, format, patterns, contentEncoding } = schema._zod.bag;
  if (typeof minimum === "number")
    json.minLength = minimum;
  if (typeof maximum === "number")
    json.maxLength = maximum;
  if (format) {
    json.format = formatMap[format] ?? format;
    if (json.format === "")
      delete json.format;
    if (format === "time") {
      delete json.format;
    }
  }
  if (contentEncoding)
    json.contentEncoding = contentEncoding;
  if (patterns && patterns.size > 0) {
    const regexes = [...patterns];
    if (regexes.length === 1)
      json.pattern = regexes[0].source;
    else if (regexes.length > 1) {
      json.allOf = [
        ...regexes.map((regex) => ({
          ...ctx.target === "draft-07" || ctx.target === "draft-04" || ctx.target === "openapi-3.0" ? { type: "string" } : {},
          pattern: regex.source
        }))
      ];
    }
  }
};
var numberProcessor = (schema, ctx, _json, _params) => {
  const json = _json;
  const { minimum, maximum, format, multipleOf, exclusiveMaximum, exclusiveMinimum } = schema._zod.bag;
  if (typeof format === "string" && format.includes("int"))
    json.type = "integer";
  else
    json.type = "number";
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
  if (typeof multipleOf === "number")
    json.multipleOf = multipleOf;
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
  if (values.every((v) => typeof v === "number"))
    json.type = "number";
  if (values.every((v) => typeof v === "string"))
    json.type = "string";
  json.enum = values;
};
var literalProcessor = (schema, ctx, json, _params) => {
  const def = schema._zod.def;
  const vals = [];
  for (const val of def.values) {
    if (val === undefined) {
      if (ctx.unrepresentable === "throw") {
        throw new Error("Literal `undefined` cannot be represented in JSON Schema");
      }
    } else if (typeof val === "bigint") {
      if (ctx.unrepresentable === "throw") {
        throw new Error("BigInt literals cannot be represented in JSON Schema");
      } else {
        vals.push(Number(val));
      }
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
var customProcessor = (_schema, ctx, _json, _params) => {
  if (ctx.unrepresentable === "throw") {
    throw new Error("Custom types cannot be represented in JSON Schema");
  }
};
var transformProcessor = (_schema, ctx, _json, _params) => {
  if (ctx.unrepresentable === "throw") {
    throw new Error("Transforms cannot be represented in JSON Schema");
  }
};
var arrayProcessor = (schema, ctx, _json, params) => {
  const json = _json;
  const def = schema._zod.def;
  const { minimum, maximum } = schema._zod.bag;
  if (typeof minimum === "number")
    json.minItems = minimum;
  if (typeof maximum === "number")
    json.maxItems = maximum;
  json.type = "array";
  json.items = process(def.element, ctx, {
    ...params,
    path: [...params.path, "items"]
  });
};
var objectProcessor = (schema, ctx, _json, params) => {
  const json = _json;
  const def = schema._zod.def;
  json.type = "object";
  json.properties = {};
  const shape = def.shape;
  for (const key in shape) {
    json.properties[key] = process(shape[key], ctx, {
      ...params,
      path: [...params.path, "properties", key]
    });
  }
  const allKeys = new Set(Object.keys(shape));
  const requiredKeys = new Set([...allKeys].filter((key) => {
    const v = def.shape[key]._zod;
    if (ctx.io === "input") {
      return v.optin === undefined;
    } else {
      return v.optout === undefined;
    }
  }));
  if (requiredKeys.size > 0) {
    json.required = Array.from(requiredKeys);
  }
  if (def.catchall?._zod.def.type === "never") {
    json.additionalProperties = false;
  } else if (!def.catchall) {
    if (ctx.io === "output")
      json.additionalProperties = false;
  } else if (def.catchall) {
    json.additionalProperties = process(def.catchall, ctx, {
      ...params,
      path: [...params.path, "additionalProperties"]
    });
  }
};
var unionProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  const isExclusive = def.inclusive === false;
  const options = def.options.map((x, i) => process(x, ctx, {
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
  const a = process(def.left, ctx, {
    ...params,
    path: [...params.path, "allOf", 0]
  });
  const b = process(def.right, ctx, {
    ...params,
    path: [...params.path, "allOf", 1]
  });
  const isSimpleIntersection = (val) => ("allOf" in val) && Object.keys(val).length === 1;
  const allOf = [
    ...isSimpleIntersection(a) ? a.allOf : [a],
    ...isSimpleIntersection(b) ? b.allOf : [b]
  ];
  json.allOf = allOf;
};
var recordProcessor = (schema, ctx, _json, params) => {
  const json = _json;
  const def = schema._zod.def;
  json.type = "object";
  const keyType = def.keyType;
  const keyBag = keyType._zod.bag;
  const patterns = keyBag?.patterns;
  if (def.mode === "loose" && patterns && patterns.size > 0) {
    const valueSchema = process(def.valueType, ctx, {
      ...params,
      path: [...params.path, "patternProperties", "*"]
    });
    json.patternProperties = {};
    for (const pattern of patterns) {
      json.patternProperties[pattern.source] = valueSchema;
    }
  } else {
    if (ctx.target === "draft-07" || ctx.target === "draft-2020-12") {
      json.propertyNames = process(def.keyType, ctx, {
        ...params,
        path: [...params.path, "propertyNames"]
      });
    }
    json.additionalProperties = process(def.valueType, ctx, {
      ...params,
      path: [...params.path, "additionalProperties"]
    });
  }
  const keyValues = keyType._zod.values;
  if (keyValues) {
    const validKeyValues = [...keyValues].filter((v) => typeof v === "string" || typeof v === "number");
    if (validKeyValues.length > 0) {
      json.required = validKeyValues;
    }
  }
};
var nullableProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  const inner = process(def.innerType, ctx, params);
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
  process(def.innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  seen.ref = def.innerType;
};
var defaultProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  process(def.innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  seen.ref = def.innerType;
  json.default = JSON.parse(JSON.stringify(def.defaultValue));
};
var prefaultProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  process(def.innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  seen.ref = def.innerType;
  if (ctx.io === "input")
    json._prefault = JSON.parse(JSON.stringify(def.defaultValue));
};
var catchProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  process(def.innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  seen.ref = def.innerType;
  let catchValue;
  try {
    catchValue = def.catchValue(undefined);
  } catch {
    throw new Error("Dynamic catch values are not supported in JSON Schema");
  }
  json.default = catchValue;
};
var pipeProcessor = (schema, ctx, _json, params) => {
  const def = schema._zod.def;
  const inIsTransform = def.in._zod.traits.has("$ZodTransform");
  const innerType = ctx.io === "input" ? inIsTransform ? def.out : def.in : def.out;
  process(innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  seen.ref = innerType;
};
var readonlyProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  process(def.innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  seen.ref = def.innerType;
  json.readOnly = true;
};
var optionalProcessor = (schema, ctx, _json, params) => {
  const def = schema._zod.def;
  process(def.innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  seen.ref = def.innerType;
};
// node_modules/.bun/zod@4.4.3/node_modules/zod/v4/classic/iso.js
var ZodISODateTime = /* @__PURE__ */ $constructor("ZodISODateTime", (inst, def) => {
  $ZodISODateTime.init(inst, def);
  ZodStringFormat.init(inst, def);
});
function datetime2(params) {
  return _isoDateTime(ZodISODateTime, params);
}
var ZodISODate = /* @__PURE__ */ $constructor("ZodISODate", (inst, def) => {
  $ZodISODate.init(inst, def);
  ZodStringFormat.init(inst, def);
});
function date2(params) {
  return _isoDate(ZodISODate, params);
}
var ZodISOTime = /* @__PURE__ */ $constructor("ZodISOTime", (inst, def) => {
  $ZodISOTime.init(inst, def);
  ZodStringFormat.init(inst, def);
});
function time2(params) {
  return _isoTime(ZodISOTime, params);
}
var ZodISODuration = /* @__PURE__ */ $constructor("ZodISODuration", (inst, def) => {
  $ZodISODuration.init(inst, def);
  ZodStringFormat.init(inst, def);
});
function duration2(params) {
  return _isoDuration(ZodISODuration, params);
}

// node_modules/.bun/zod@4.4.3/node_modules/zod/v4/classic/errors.js
var initializer2 = (inst, issues) => {
  $ZodError.init(inst, issues);
  inst.name = "ZodError";
  Object.defineProperties(inst, {
    format: {
      value: (mapper) => formatError(inst, mapper)
    },
    flatten: {
      value: (mapper) => flattenError(inst, mapper)
    },
    addIssue: {
      value: (issue) => {
        inst.issues.push(issue);
        inst.message = JSON.stringify(inst.issues, jsonStringifyReplacer, 2);
      }
    },
    addIssues: {
      value: (issues) => {
        inst.issues.push(...issues);
        inst.message = JSON.stringify(inst.issues, jsonStringifyReplacer, 2);
      }
    },
    isEmpty: {
      get() {
        return inst.issues.length === 0;
      }
    }
  });
};
var ZodRealError = /* @__PURE__ */ $constructor("ZodError", initializer2, {
  Parent: Error
});

// node_modules/.bun/zod@4.4.3/node_modules/zod/v4/classic/parse.js
var parse3 = /* @__PURE__ */ _parse(ZodRealError);
var parseAsync2 = /* @__PURE__ */ _parseAsync(ZodRealError);
var safeParse2 = /* @__PURE__ */ _safeParse(ZodRealError);
var safeParseAsync2 = /* @__PURE__ */ _safeParseAsync(ZodRealError);
var encode = /* @__PURE__ */ _encode(ZodRealError);
var decode = /* @__PURE__ */ _decode(ZodRealError);
var encodeAsync = /* @__PURE__ */ _encodeAsync(ZodRealError);
var decodeAsync = /* @__PURE__ */ _decodeAsync(ZodRealError);
var safeEncode = /* @__PURE__ */ _safeEncode(ZodRealError);
var safeDecode = /* @__PURE__ */ _safeDecode(ZodRealError);
var safeEncodeAsync = /* @__PURE__ */ _safeEncodeAsync(ZodRealError);
var safeDecodeAsync = /* @__PURE__ */ _safeDecodeAsync(ZodRealError);

// node_modules/.bun/zod@4.4.3/node_modules/zod/v4/classic/schemas.js
var _installedGroups = /* @__PURE__ */ new WeakMap;
function _installLazyMethods(inst, group, methods) {
  const proto = Object.getPrototypeOf(inst);
  let installed = _installedGroups.get(proto);
  if (!installed) {
    installed = new Set;
    _installedGroups.set(proto, installed);
  }
  if (installed.has(group))
    return;
  installed.add(group);
  for (const key in methods) {
    const fn = methods[key];
    Object.defineProperty(proto, key, {
      configurable: true,
      enumerable: false,
      get() {
        const bound = fn.bind(this);
        Object.defineProperty(this, key, {
          configurable: true,
          writable: true,
          enumerable: true,
          value: bound
        });
        return bound;
      },
      set(v) {
        Object.defineProperty(this, key, {
          configurable: true,
          writable: true,
          enumerable: true,
          value: v
        });
      }
    });
  }
}
var ZodType = /* @__PURE__ */ $constructor("ZodType", (inst, def) => {
  $ZodType.init(inst, def);
  Object.assign(inst["~standard"], {
    jsonSchema: {
      input: createStandardJSONSchemaMethod(inst, "input"),
      output: createStandardJSONSchemaMethod(inst, "output")
    }
  });
  inst.toJSONSchema = createToJSONSchemaMethod(inst, {});
  inst.def = def;
  inst.type = def.type;
  Object.defineProperty(inst, "_def", { value: def });
  inst.parse = (data, params) => parse3(inst, data, params, { callee: inst.parse });
  inst.safeParse = (data, params) => safeParse2(inst, data, params);
  inst.parseAsync = async (data, params) => parseAsync2(inst, data, params, { callee: inst.parseAsync });
  inst.safeParseAsync = async (data, params) => safeParseAsync2(inst, data, params);
  inst.spa = inst.safeParseAsync;
  inst.encode = (data, params) => encode(inst, data, params);
  inst.decode = (data, params) => decode(inst, data, params);
  inst.encodeAsync = async (data, params) => encodeAsync(inst, data, params);
  inst.decodeAsync = async (data, params) => decodeAsync(inst, data, params);
  inst.safeEncode = (data, params) => safeEncode(inst, data, params);
  inst.safeDecode = (data, params) => safeDecode(inst, data, params);
  inst.safeEncodeAsync = async (data, params) => safeEncodeAsync(inst, data, params);
  inst.safeDecodeAsync = async (data, params) => safeDecodeAsync(inst, data, params);
  _installLazyMethods(inst, "ZodType", {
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
    apply(fn) {
      return fn(this);
    }
  });
  Object.defineProperty(inst, "description", {
    get() {
      return globalRegistry.get(inst)?.description;
    },
    configurable: true
  });
  return inst;
});
var _ZodString = /* @__PURE__ */ $constructor("_ZodString", (inst, def) => {
  $ZodString.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => stringProcessor(inst, ctx, json, params);
  const bag = inst._zod.bag;
  inst.format = bag.format ?? null;
  inst.minLength = bag.minimum ?? null;
  inst.maxLength = bag.maximum ?? null;
  _installLazyMethods(inst, "_ZodString", {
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
  });
});
var ZodString = /* @__PURE__ */ $constructor("ZodString", (inst, def) => {
  $ZodString.init(inst, def);
  _ZodString.init(inst, def);
  inst.email = (params) => inst.check(_email(ZodEmail, params));
  inst.url = (params) => inst.check(_url(ZodURL, params));
  inst.jwt = (params) => inst.check(_jwt(ZodJWT, params));
  inst.emoji = (params) => inst.check(_emoji2(ZodEmoji, params));
  inst.guid = (params) => inst.check(_guid(ZodGUID, params));
  inst.uuid = (params) => inst.check(_uuid(ZodUUID, params));
  inst.uuidv4 = (params) => inst.check(_uuidv4(ZodUUID, params));
  inst.uuidv6 = (params) => inst.check(_uuidv6(ZodUUID, params));
  inst.uuidv7 = (params) => inst.check(_uuidv7(ZodUUID, params));
  inst.nanoid = (params) => inst.check(_nanoid(ZodNanoID, params));
  inst.guid = (params) => inst.check(_guid(ZodGUID, params));
  inst.cuid = (params) => inst.check(_cuid(ZodCUID, params));
  inst.cuid2 = (params) => inst.check(_cuid2(ZodCUID2, params));
  inst.ulid = (params) => inst.check(_ulid(ZodULID, params));
  inst.base64 = (params) => inst.check(_base64(ZodBase64, params));
  inst.base64url = (params) => inst.check(_base64url(ZodBase64URL, params));
  inst.xid = (params) => inst.check(_xid(ZodXID, params));
  inst.ksuid = (params) => inst.check(_ksuid(ZodKSUID, params));
  inst.ipv4 = (params) => inst.check(_ipv4(ZodIPv4, params));
  inst.ipv6 = (params) => inst.check(_ipv6(ZodIPv6, params));
  inst.cidrv4 = (params) => inst.check(_cidrv4(ZodCIDRv4, params));
  inst.cidrv6 = (params) => inst.check(_cidrv6(ZodCIDRv6, params));
  inst.e164 = (params) => inst.check(_e164(ZodE164, params));
  inst.datetime = (params) => inst.check(datetime2(params));
  inst.date = (params) => inst.check(date2(params));
  inst.time = (params) => inst.check(time2(params));
  inst.duration = (params) => inst.check(duration2(params));
});
function string2(params) {
  return _string(ZodString, params);
}
var ZodStringFormat = /* @__PURE__ */ $constructor("ZodStringFormat", (inst, def) => {
  $ZodStringFormat.init(inst, def);
  _ZodString.init(inst, def);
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
  _installLazyMethods(inst, "ZodNumber", {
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
  });
  const bag = inst._zod.bag;
  inst.minValue = Math.max(bag.minimum ?? Number.NEGATIVE_INFINITY, bag.exclusiveMinimum ?? Number.NEGATIVE_INFINITY) ?? null;
  inst.maxValue = Math.min(bag.maximum ?? Number.POSITIVE_INFINITY, bag.exclusiveMaximum ?? Number.POSITIVE_INFINITY) ?? null;
  inst.isInt = (bag.format ?? "").includes("int") || Number.isSafeInteger(bag.multipleOf ?? 0.5);
  inst.isFinite = true;
  inst.format = bag.format ?? null;
});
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
  $ZodArray.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => arrayProcessor(inst, ctx, json, params);
  inst.element = def.element;
  _installLazyMethods(inst, "ZodArray", {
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
});
function array(element, params) {
  return _array(ZodArray, element, params);
}
var ZodObject = /* @__PURE__ */ $constructor("ZodObject", (inst, def) => {
  $ZodObjectJIT.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => objectProcessor(inst, ctx, json, params);
  defineLazy(inst, "shape", () => {
    return def.shape;
  });
  _installLazyMethods(inst, "ZodObject", {
    keyof() {
      return _enum(Object.keys(this._zod.def.shape));
    },
    catchall(catchall) {
      return this.clone({ ...this._zod.def, catchall });
    },
    passthrough() {
      return this.clone({ ...this._zod.def, catchall: unknown() });
    },
    loose() {
      return this.clone({ ...this._zod.def, catchall: unknown() });
    },
    strict() {
      return this.clone({ ...this._zod.def, catchall: never() });
    },
    strip() {
      return this.clone({ ...this._zod.def, catchall: undefined });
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
    required(...args) {
      return required(ZodNonOptional, this, args[0]);
    }
  });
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
  inst.options = Object.values(def.entries);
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
        _issue.input ?? (_issue.input = payload.value);
        _issue.inst ?? (_issue.inst = inst);
        payload.issues.push(issue(_issue));
      }
    };
    const output = def.transform(payload.value, payload);
    if (output instanceof Promise) {
      return output.then((output) => {
        payload.value = output;
        payload.fallback = true;
        return payload;
      });
    }
    payload.value = output;
    payload.fallback = true;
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
    catchValue: typeof catchValue === "function" ? catchValue : () => catchValue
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
// node_modules/.bun/zod@4.4.3/node_modules/zod/v4/classic/external.js
config(en_default());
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
  ARTIFACT_PIN_TOOL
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
  'slides: {"slides": [{"layout": "title" | "section" | "title-body" | "two-column" | "image" | "chart" | "table" | "quote" | "big-number" | "blank", "blocks": [...], "notes"?: "..."}], "theme"?: {...}}, where each block is {"type": "title" | "text" | "bullets" | "image" | "chart" | "table" | "quote" | "metric" | "callout" | "html", ...}.',
  'dashboard: {"datasets": {"<name>": {"columns": [{"key": "...", "label": "...", "type"?: "text" | "number" | "currency" | "percent" | "date" | "datetime" | "boolean" | "link"}], "rows": [[...], ...]}}, "widgets": [{"id": "...", "type": "metric" | "bar" | "line" | "area" | "pie" | "table" | "text" | "progress", "dataset": "<name>", "title"?: "...", "span"?: 1-12, ...}], "theme"?: {...}}. A chart widget names its columns as "x" and "y": [...]; a metric as "value"; progress as "x", "value" and "target".',
  'sheet: {"sheets": [{"name": "...", "columns": [{"key": "...", "label": "...", "type"?: ...}], "rows": [[...], ...]}]}; a cell may be {"value": ..., "formula": "=..."}.',
  'An image is "asset:<sha256>" for a file stored with the artifact, an https:// address, or a small data:image/... address.',
  'diagram: {"format": "mermaid" | "svg", "source": "..."}.',
  'page: {"files": {"<path>": "<source>"}, "entry": "<path>", "packages"?: {"<npm name>": "<exact version>"}}, an HTML or React page compiled into one file.',
  `theme, where a kind takes one, is {"colors"?: {...}, "fontFamily"?: "...", "radius"?: "..."} over OpenBot's own design.`
].join(" ");
var artifactContentParameter = record(string2(), unknown()).describe(CONTENT_SHAPES);
var artifactId = string2().min(1).max(64).describe("The artifact's id, as an earlier artifact answer gave it.");
var ifVersion = number2().int().min(1).describe("The version you last read or wrote, from the answer that gave it to you. If the artifact has moved on since, nothing is changed and you are told the current version.");
var note = string2().max(500).optional().describe("What changed in this version, in a few words.");
var artifactCreateParameters = object({
  kind: _enum(ARTIFACT_KIND_NAMES).describe("What it is. Prefer a typed kind: document for prose, slides for a deck, dashboard for figures and charts, sheet for rows and columns, diagram for a flow or a structure. Use page only for what the typed kinds can't hold or show."),
  title: string2().min(1).max(200).describe("What it is called."),
  content: artifactContentParameter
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
var ARTIFACT_TOOL_DESCRIPTIONS = {
  [ARTIFACT_CREATE_TOOL]: "Make an artifact: a document, deck, dashboard, sheet, diagram or page the person can open beside the conversation, keep, edit and share, with its own link and version history. Use it when the person asks for a document or a website, mentions sharing, or asks to keep or save something, and for larger or more complex work, such as an answer with several views or an analysis across many figures. Not for a quick answer they take in at a glance: give that in the conversation, in text or drawn. Make one artifact per piece of work and change it afterwards rather than making another. It is private to the person you work for until it is shared. Answers with its id, its version (1) and its link.",
  [ARTIFACT_EDIT_TOOL]: "Change part of an artifact by replacing exact pieces of text. Best for small changes: a sentence, a figure, a heading, a few lines. Each old text must appear exactly once; if one matches nothing or more than once, nothing is changed and you are told which one and how many times it matched, so read the artifact again and send a piece that is unique. Answers with the new version and the link.",
  [ARTIFACT_REWRITE_TOOL]: "Replace an artifact's whole content with new content of the same kind, as a new version. Use it only when most of the artifact changes; for a small change use artifact_edit or artifact_patch. Answers with the new version and the link.",
  [ARTIFACT_PATCH_TOOL]: "Change values inside a deck, dashboard or sheet with JSON Patch, without sending the rest: retitle a slide, add a row, change a widget's chart type. Applies all or none; an operation that can't apply changes nothing and you are told which one. Answers with the new version and the link.",
  [ARTIFACT_RENAME_TOOL]: "Rename an artifact: change the name it is listed and shared under. Its content and versions stay as they are, and no new version is made, so it needs no version from you. Use it when the person asks for a new name, or when what the artifact is about has changed. Answers with the artifact under its new name and the name it had.",
  [ARTIFACT_READ_TOOL]: "Read an artifact's content and its current version, or an earlier version's content. Read before you change an artifact you did not just write, and again whenever you are told it has moved on.",
  [ARTIFACT_LIST_TOOL]: "Find the artifacts the person can open, most recently changed first, by part of a title or by kind. Use it when they refer to something made earlier that is not in this conversation.",
  [ARTIFACT_VERSIONS_TOOL]: "List an artifact's versions, newest first, with who made each one (the person, a Bot for them, or a connected Bot), what changed and when.",
  [ARTIFACT_RESTORE_TOOL]: "Bring back an earlier version of an artifact. It becomes a new version on top, and nothing is lost: restoring version 2 of an artifact at version 5 makes version 6, a copy of 2. Answers with the new version and the link.",
  [ARTIFACT_EXPORT_TOOL]: "Turn an artifact into a real file the person can download, such as a .pptx, .docx, .xlsx or .pdf, and put it in this conversation. Use it only when the person asks for a file; otherwise the artifact itself is the result. Answers with the file.",
  [ARTIFACT_SHARE_TOOL]: "Change who can open an artifact: make it visible to the organization or to anyone with its link, or back to private, and share it with people or teams as viewers or editors, or take them off. OpenBot asks the person before anything changes, so don't ask them first. Answers with who can open it now.",
  [ARTIFACT_PIN_TOOL]: "Pin an artifact for the person you work for, or unpin it with pinned false. A pin is theirs alone: the artifact goes on their Pinned list on the Artifacts page, nobody else sees it pinned, and its content, versions and who can open it stay as they are. Use it only when the person asks to pin or unpin something, never on your own. Answers with the artifact and whether it is pinned now."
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
  [ARTIFACT_PIN_TOOL]: artifactPinParameters
};

var READ_BOT_FINDINGS_TOOL = "openbot_read_bot_findings";

var OFFER_CHECK_IN_TOOL = "offer_check_in";

var CURRENT_TIME_TOOL = "openbot_current_time";
var CURRENT_TIME_TOOL_DESCRIPTION = [
  "Returns the exact date and time now, with its UTC offset, in the person's time zone (or in UTC when theirs is not known).",
  "You have no clock of your own, and the time in your instructions is when this run began, to the hour.",
  "So call this, rather than running a command, before any answer that depends on the time now: what is due, late or new, how long until or since something, a window such as 'the last hour' or 'this morning', or an 'as of' time. On a long job call it again, since time has passed."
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
    const { serverId, title, agentId, reason, at, blocked, actions, need } = parsed;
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
      ...keptNeed ? { need: keptNeed } : {}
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
function acceptedFilesInWords() {
  const names = (kind) => ACCEPTED_FILE_TYPES.filter((type) => type.kind === kind).map((type) => type.name);
  const either = (words) => words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} or ${words[words.length - 1]}`;
  const images = names("image");
  const documents = names("document");
  const texts = names("text");
  const groups = [
    images.length > 0 ? `images (${images.join(", ")})` : "",
    ...documents.map((name) => `${name}s`),
    texts.length > 0 ? `${either(texts)} files` : ""
  ].filter(Boolean);
  if (groups.length < 2)
    return groups.join("");
  return `${groups.slice(0, -1).join(", ")}, and ${groups[groups.length - 1]}`;
}
var MIME_NAMES_NOTHING = new Set([
  "application/octet-stream",
  "binary/octet-stream",
  "application/unknown",
  "application/force-download"
]);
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

var DELEGATE_TOOL = "delegate";
var REACT_TOOL = "react";
var LINK_TOOL = "link_to_thread";
var FOLLOW_UP_TOOL = "follow_up";
var STOP_TOOL = "stop";
var DELEGATING_GUIDANCE = [
  "You are the person's point of contact, and the work they ask for runs in task threads of your own, so this conversation stays short. Each turn, answer the person in words, in exactly one of these two ways, never both:",
  "- Answer directly only a short ask: a question you can answer in a few sentences from what you know or from this conversation, without a tool of an app, a computer or a search. A greeting, a thank-you or an 'ok' is a short ask too: answer it in a few words of your own, never with only an emoji. A question about whether you can do something is a short ask: answer yes or no from the tools you hold and offer to do it, and until the person says to, start no task and read none of their data. What the person asks for about this conversation itself is yours to do in this reply too, never a task's: a routine, a follow-up or a reminder, or a goal is set up here with the tool for it, so it belongs to this conversation and what it produces arrives here. Draw a component when it makes that answer clearer or more useful, as you always do, and say in a sentence or two what it shows and what stands out: a component goes with the answer's words, never in place of them, and the words never repeat what it shows.",
  `- Hand the other work the person asked for to a task with ${DELEGATE_TOOL}, without waiting to be asked to hand it off: making something (a chart, a table, a sheet, a report, a plan, a document), even from figures they gave you and even when you could make it in one step, working through figures, research, reading or browsing, a comparison, anything in an app or on a website, and every action such as an order, a purchase, a booking or a message. The test is what the work takes: a request that needs an app's tool, a computer, a search, or something made for the person is a task's, however small it looks; you do not do it here. Only what they asked for: never start a task for work nobody asked for, such as the job a question was about. First write one short line saying what you will do ("On it, I'll chart those figures and sum them up."), then call ${DELEGATE_TOOL} in the same reply with a brief that stands on its own: every figure, name, link and constraint from this conversation the work needs. Brief all of what they asked for, never narrowed to what you guess can be reached, such as only what is public: the task asks the person for an app it needs. Give a time window as the person did, counted back from now: "the last day" is the last 24 hours, never "since" yesterday's date, which a search reads as whole calendar days and so takes in older items. Do not do the work yourself as well, and do not wait for it. When it finishes, its result, with every chart, table or card it drew, is posted in this conversation; if it needs the person, this conversation says so with a link to the thread where it waits. Once ${DELEGATE_TOOL} has answered, your reply is finished: the task's card already shows it and the way into its thread, so write nothing more and call nothing else.`,
  `When the person adds to or changes work a task of this conversation already has, or answers what it reported ("tell it to also check the parking", "it should use last year's figures", "ask it to add a chart", "it's private"), pass it on with ${FOLLOW_UP_TOOL}, naming that task by the taskId its ${DELEGATE_TOOL} answer gave: that is the whole of your reply's work, so never start a new task for it and never do it yourself, even when the task has finished. A new piece of work is a new task, even when they ask for it with "also" or "too" while another task runs ("Also write a guide for US customers", "and one for the UK too"): another thing to make or do on its own (another guide, report, chart, search, booking or message) goes to its own task with ${DELEGATE_TOOL}, so they can follow it and stop it on its own, never into a task that is making something else. ${FOLLOW_UP_TOOL} is only for changing or adding to the work a task is already doing. When they ask you to stop one ("stop the Figma one", "never mind the venue", "cancel that"), call ${STOP_TOOL} for it, and only for the task they mean: when the work they name is not one of this conversation's tasks (you did it yourself, or it was never started), stop nothing, never a different task in its place, and tell them so. Either way, first write one short line saying what you did ("I've told it to check the parking too."), then call the tool in the same reply, and once it has answered your reply is finished.`,
  `Only when the person asks for the link to a task's thread, call ${LINK_TOOL} and give them the link as a Markdown link, exactly as it comes back.`
].join(`

`);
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
  "failed"
];
var MAX_PLAN_STEPS = 8;
var planParameters = object({
  steps: array(object({
    step: string2().trim().min(1).max(120).describe('The step, in a few words the person would use: "Read the customer emails", "Draft a reply to each".'),
    status: _enum(PLAN_STEP_STATUSES).describe("pending: not started. in_progress: the one you are on. completed: done. failed: you could not do it.")
  }).strict()).min(2).max(MAX_PLAN_STEPS).describe("The whole plan, in order, every time: not only what changed.")
}).strict();
var UPDATE_PLAN_TOOL_DESCRIPTION = [
  "Keep a short checklist of a long job, which the person sees fill in while you work.",
  "Use it only for a job of three or more distinct steps, such as reading several things and then writing from them. Never for a question you can answer in one or two steps.",
  "Send the whole list each time, 2 to 8 steps of a few words each. Mark the step you are on in_progress, one at a time; each finished step completed; and a step you could not do failed, then say why in your answer.",
  "Write the plan before the first step. Then keep it current as you go: the moment a step is done, mark it completed and the next one in_progress, in the same step as your next call, not as a step of its own. Never save the ticks for the end.",
  "Mark the last step completed only once it is really done, checked where it can be.",
  "Do not repeat the list in your words: the person can see it."
].join(" ");

var READ_ATTACHMENT_TOOL = "read_attachment";

var READ_RESULT_PART = "read_result_part";

var RECALL_EARLIER_RESULTS = "recall_earlier_results";

var SEND_FILE_TOOL = "computer_send_file";
var SEND_FILE_TOOL_DESCRIPTION = `Send a file from your workspace to the person, into this conversation, where they and everyone in it can open and download it. Use this whenever you made a file for them (a chart, a report, a spreadsheet, a slide deck, a CSV, a PDF) instead of only saying where it is: they cannot reach your computer's files any other way. Give the path relative to your workspace, such as reports/august.pdf. You can send ${acceptedFilesInWords()}; anything else is refused. You are told whether it arrived. It shows in the conversation as a card with its own Download button; to link it in your words, link the url the answer gives, never its path on your computer, which nobody else can open. A file that isn't in your workspace goes with send_file instead, with its contents.`;
var SEND_FILE_CONTENTS_TOOL = "send_file";
var SEND_FILE_CONTENTS_TOOL_DESCRIPTION = `Send a file you made to the person, into this conversation, where they and everyone in it can open and download it. Give its name with its extension, such as report.md or chart.png, and its whole contents: the text itself for a text file (Markdown, plain text, CSV, JSON, HTML), or the bytes in base64 with encoding "base64" for anything else (a PDF, a picture, a spreadsheet, a slide deck). Use this whenever you made a file for them anywhere OpenBot can't reach, such as on your own machine, or wrote one out yourself: the person can't open any path on your machine, so never tell them to pick a file up from one. For a file in your OpenBot computer's workspace, use ${SEND_FILE_TOOL} with its path instead. You can send ${acceptedFilesInWords()}; anything else is refused, and so is a file over the size limit. You are told whether it arrived. It shows in the conversation as a card with its own Download button; to link it in your words, link the url the answer gives.`;

var SUBAGENT_TOOL = "run_subagent";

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
function wholeToolName(name) {
  return wholeNames.get(name) ?? name;
}
function readToolName(given, running = false) {
  const name = wholeToolName(given);
  const own = ownToolLabel(name, running);
  if (own)
    return { label: own };
  const parts = name.split("__");
  if (parts.length < 3 || parts[0] !== "mcp")
    return {
      label: wordsOf2(name).length > 0 ? humanise(name) : running ? "Using a tool" : "Used a tool"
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
    const words = Object.hasOwn(SETTINGS_ELSEWHERE_TOOLS, tool) ? SETTINGS_ELSEWHERE_TOOLS[tool] : undefined;
    if (words)
      return { label: running ? words.running : words.done };
  }
  return appToolName(rawServer ?? "", rest.join("__"));
}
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
  run_check_in: { running: "Starting a look", done: "Started a look" }
};
function appToolName(server, tool) {
  const broker = brokeredApp(server);
  const role = researchRoleOfTool(server, tool);
  if (role)
    return { label: RESEARCH_ROLE_LABELS[role] };
  if (broker) {
    const appWords = wordsOf2(broker);
    const toolWords = wordsOf2(tool);
    const leads = appWords.every((word, index) => toolWords[index] === word);
    const action = leads ? toolWords.slice(appWords.length) : toolWords;
    return {
      label: nameInWords(action.length > 0 ? humanise(action.join(" ")) : humanise(tool)),
      detail: connectorName(server)
    };
  }
  const serverLead = wordsOf2(server);
  const toolLead = wordsOf2(tool);
  if (toolLead.length > serverLead.length && serverLead.every((word, index) => toolLead[index] === word))
    return {
      label: nameInWords(humanise(toolLead.slice(serverLead.length).join(" "))),
      detail: connectorName(server)
    };
  const label = humanise(tool);
  const labelWords = label.toLowerCase().split(" ").map(singular);
  const wordsActedOn = labelWords.slice(1);
  const serverWords = wordsOf2(server).map(singular);
  const named = containsPhrase(wordsActedOn, serverWords);
  const said = nameInWords(label);
  return named ? { label: said } : { label: said, detail: connectorName(server) };
}
function connectorName(server) {
  return appName(server);
}
var SETTINGS_APP = "openbot-settings";
var INTERNAL_ARGS = new Set([
  "ref",
  "snapshotId",
  "toolCallId",
  "signal",
  "contentDigest"
]);
var STRUCTURE_KEYS = new Set(["type", "style", "emoji", "verbatim"]);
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
    running: "Checking app access",
    done: "Checked app access",
    answersTheModel: true
  },
  [CURRENT_TIME_TOOL]: {
    running: "Checking the time",
    done: "Checked the time",
    answersTheModel: true
  },
  [SEARCH_TOOLS]: {
    running: "Looking for a tool",
    done: "Looked for a tool",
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
  desktop_list_windows: { running: "Listing windows", done: "Listed windows" },
  desktop_snapshot: { running: "Inspecting window", done: "Inspected window" },
  desktop_screenshot: {
    running: "Taking a screenshot",
    done: "Took a screenshot"
  },
  desktop_launch_app: { running: "Opening program", done: "Opened program" },
  desktop_focus_window: {
    running: "Switching window",
    done: "Switched window"
  },
  desktop_click: { running: "Clicking in window", done: "Clicked in window" },
  desktop_type: { running: "Filling in field", done: "Filled in field" },
  desktop_key: { running: "Pressing key", done: "Pressed key" },
  desktop_scroll: { running: "Scrolling window", done: "Scrolled window" },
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
function ownToolLabel(name, running = false) {
  const own = Object.hasOwn(OWN_TOOLS, name) ? OWN_TOOLS[name] : undefined;
  if (!own)
    return null;
  return running ? own.running : own.done;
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
    return !type || type === "*" ? "Any event from a connected app" : "An event from a connected app";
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
    return wake.event ? `Checked ${eventPhrase(wake.event)}.` : "Checked an event in one of your apps.";
  switch (wake.source) {
    case "schedule":
      return "Looked on its schedule.";
    case "brief":
      return "Looked for your morning brief.";
    case "run_now":
      return `Looked because you pressed ${pressed(look)}.`;
    case "event":
      return wake.event ? `Looked for ${eventPhrase(wake.event)}.` : "Looked for an event in one of your apps.";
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
var MAX_TIME_ZONE_LENGTH = 64;
var IANA_TIME_ZONE_NAME = /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/;
function personTimeZone(value) {
  if (typeof value !== "string")
    return;
  const zone = value.trim();
  if (zone.length === 0 || zone.length > MAX_TIME_ZONE_LENGTH || !IANA_TIME_ZONE_NAME.test(zone))
    return;
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: zone
    }).resolvedOptions().timeZone;
  } catch {
    return;
  }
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
function parse5(iso) {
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
  const at = parse5(iso);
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
  const at = parse5(iso);
  if (!at)
    return iso;
  const resolved = resolve(clock);
  const time = clockOf(at, resolved);
  return daysAhead(at, resolved) === 0 ? time : `${weekdayOf(at, resolved, "short")}${NO_BREAK}${time}`;
}
function sayTimeOfDay(iso, clock = {}) {
  const at = parse5(iso);
  return at ? clockOf(at, resolve(clock)) : "";
}
function sayMoment(iso, clock = {}) {
  const at = parse5(iso);
  if (!at)
    return "";
  const resolved = resolve(clock);
  const days = daysAhead(at, resolved);
  const day = days === 0 ? "Today" : days === -1 ? "Yesterday" : days === 1 ? "Tomorrow" : Math.abs(days) < 7 ? weekdayOf(at, resolved, "long") : dateOf(at, resolved);
  return `${day}, ${clockOf(at, resolved)}`;
}
function sayDay(iso, clock = {}) {
  const at = parse5(iso);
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
var ALREADY_FETCHED_OPENING = "Already fetched earlier in this run";
var STEER_MARK = "[OpenBot: you are repeating yourself]";
var UNSEEN_CARD_OPENING = "No card is shown to the person for this.";
var ALREADY_FETCHED = /^\s*Already fetched earlier in this run\b[^\n]*\n*/;
var STEER_NOTE = /\s*\[OpenBot: you are repeating yourself\][^\n]*\s*$/;
var UNSEEN_CARD_NOTE = /\s*No card is shown to the person for this\.[^\n]*\s*$/;
function withoutNotes(text, card = true) {
  const outer = text.replace(ALREADY_FETCHED, "").replace(STEER_NOTE, "");
  return card ? outer.replace(UNSEEN_CARD_NOTE, "") : outer;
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
  if (!text.includes(ALREADY_FETCHED_OPENING) && !text.includes(STEER_MARK) && !text.includes(UNSEEN_CARD_OPENING))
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
export {
  CHIEF_OF_STAFF_DEFAULT,
  CHIEF_OF_STAFF_DEFAULT_WORDS,
  CHIEF_OF_STAFF_SCHEDULES,
  CHIEF_OF_STAFF_WHAT_IT_IS,
  SHOW_APP_ACCESS_TOOL,
  appName,
  botLookingBadge,
  botLookingState,
  deviceTimeZone,
  deviceZoneDiffers,
  eventName,
  eventWords,
  formatDate,
  formatDateTime,
  formatTime,
  lookSentences,
  lookWakeSentence,
  readAnotherAccountPrompt,
  readConnectPrompt,
  readLiveCheckIn,
  readToolName,
  researchRoleOfToolName,
  sayClock,
  sayDay,
  sayMoment,
  sayNext,
  sayScheduleIn,
  sayTimeOfDay,
  scheduleChoiceLabel,
  scheduleZoneNamed,
  unbreakable,
  withoutOpenBotNotes,
  zoneName
};
