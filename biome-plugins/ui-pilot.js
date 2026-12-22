// Pilot checks based on Outtrue 1.1.1 (MIT). See OUTTRUE-LICENSE and the pilot report.
import { ast, defineRule, registerDiagnostic } from "@biomejs/runtime/plugin";

const jsxTags = ast("JSX_OPENING_ELEMENT", "JSX_SELF_CLOSING_ELEMENT");
const unknown = Symbol("runtime value");
const text = (node) => node?.text.trim();
const child = (node, kind) =>
  node?.children().find((item) => item.kind === kind);
const attributes = (tag) => child(tag, "JSX_ATTRIBUTE_LIST")?.children() ?? [];
const hasSpread = (tag) =>
  attributes(tag).some((attr) => attr.kind === "JSX_SPREAD_ATTRIBUTE");
const tagOf = (node) =>
  node.kind === "JSX_ELEMENT" ? child(node, "JSX_OPENING_ELEMENT") : node;
const childrenOfTag = (tag) =>
  tag.kind === "JSX_OPENING_ELEMENT"
    ? (child(tag.parent, "JSX_CHILD_LIST")?.children() ?? [])
    : [];

function literal(node) {
  const source = text(node);
  if (source === undefined) return undefined;
  if (
    node.kind === "JS_STRING_LITERAL_EXPRESSION" ||
    node.kind === "JSX_STRING"
  ) {
    return source.slice(1, -1);
  }
  if (node.kind === "JS_BOOLEAN_LITERAL_EXPRESSION") return source === "true";
  if (node.kind === "JS_NUMBER_LITERAL_EXPRESSION") return Number(source);
  return unknown;
}

function expression(attr) {
  const value = attr.initializer?.children()[0];
  return value?.kind === "JSX_EXPRESSION_ATTRIBUTE_VALUE"
    ? value.children()[0]
    : value;
}

function attribute(tag, name) {
  const attr = attributes(tag).find((item) => text(item.name) === name);
  if (!attr) return undefined;
  if (!attr.initializer) return true;
  return literal(expression(attr)) ?? unknown;
}

function present(value) {
  return value === true || value === "" || value === "true";
}

// Read only expressions that can contribute a class. Conditions and function arguments to
// anything other than cn() do not describe the rendered classes.
function classStrings(node, includeConditional) {
  const value = literal(node);
  if (typeof value === "string") return [value];
  if (value === undefined || value === false) return [];
  switch (node.kind) {
    case "JS_PARENTHESIZED_EXPRESSION":
      return classStrings(node.expression, includeConditional);
    case "JS_CALL_EXPRESSION":
      return text(node.callee) === "cn"
        ? combine(
            child(node.arguments, "JS_CALL_ARGUMENT_LIST")?.children() ?? [],
            includeConditional,
          )
        : null;
    case "JS_CONDITIONAL_EXPRESSION":
      return includeConditional
        ? combine([node.consequent, node.alternate], true)
        : null;
    case "JS_LOGICAL_EXPRESSION":
      return includeConditional &&
        /^\s*&&/.test(node.text.slice(node.left.text.length))
        ? classStrings(node.right, true)
        : null;
    case "JS_TEMPLATE_EXPRESSION":
      if (includeConditional) {
        // A quasi must start or end with whitespace at an interpolation boundary to prove
        // that the adjacent token stands on its own.
        const parts = child(node, "JS_TEMPLATE_ELEMENT_LIST")?.children() ?? [];
        return parts.flatMap((part, index) => {
          if (part.kind !== "JS_TEMPLATE_CHUNK_ELEMENT") {
            const before = parts[index - 1];
            const after = parts[index + 1];
            return (!before ||
              (before.kind === "JS_TEMPLATE_CHUNK_ELEMENT" &&
                /\s$/.test(before.text))) &&
              (!after ||
                (after.kind === "JS_TEMPLATE_CHUNK_ELEMENT" &&
                  /^\s/.test(after.text)))
              ? (classStrings(part.expression, true) ?? [])
              : [];
          }
          const raw = part.text;
          const start = index === 0 ? raw : raw.replace(/^\S+/, "");
          return [
            index === parts.length - 1 ? start : start.replace(/\S+$/, ""),
          ];
        });
      }
      return null;
    default:
      return null;
  }
}

function combine(nodes, includeConditional) {
  const parts = nodes.map((node) => classStrings(node, includeConditional));
  if (!includeConditional && parts.some((part) => part === null)) return null;
  return parts.flatMap((part) => part ?? []);
}

const tokens = (values) => values.join(" ").split(/\s+/).filter(Boolean);
// A colon inside a Tailwind arbitrary variant or value belongs to that bracketed part.
const utility = (token) =>
  token.replace(/^(?:(?:[^:[\]]|\[[^\]]*\])+:)+/, "").replace(/^!|!$/g, "");

function classes(tag) {
  const attr = attributes(tag).find((item) => text(item.name) === "className");
  if (!attr) return [];
  const values = classStrings(expression(attr), false);
  return values === null ? null : tokens(values);
}

function emit(node, rule, message) {
  registerDiagnostic(node, "error", `[${rule}] ${message}`);
}

function checkTransition(node, expr) {
  const values = tokens(classStrings(expr, true) ?? []);
  if (
    values.some((token) =>
      /^(?:transition-all|transition-\[(?:[^\]]*,)?all(?:,[^\]]*)?\]|\[transition(?:-property)?:all(?:_[^\]]+)?\])$/.test(
        utility(token),
      ),
    )
  ) {
    emit(
      node,
      "no-transition-all",
      "Name the properties to animate with an explicit transition utility.",
    );
  }
}

export const noTransitionAll = defineRule({
  query: ast("JSX_ATTRIBUTE", "JS_CALL_EXPRESSION"),
  run(node) {
    if (node.kind === "JSX_ATTRIBUTE") {
      if (/^(?:className|\w+ClassName)$/.test(text(node.name) ?? "")) {
        checkTransition(node, expression(node));
      }
      return;
    }
    if (
      text(node.callee) === "cva" &&
      hasNamedImport(node, "cva", /^class-variance-authority$/, "cva")
    ) {
      const base = child(
        node.arguments,
        "JS_CALL_ARGUMENT_LIST",
      )?.children()[0];
      if (base) checkTransition(base, base);
    }
  },
});

function isButton(tag) {
  const name = text(tag.name);
  if (name === "button") return true;
  if (!name || tag.name.kind !== "JSX_REFERENCE_IDENTIFIER") return false;
  return hasNamedImport(
    tag,
    name,
    /(?:^@\/components\/ui\/button$|^(?:\.\.?\/)+(?:[^/]+\/)*ui\/button$)/,
    "Button",
  );
}

function hasNamedImport(tag, name, sourcePattern, exported) {
  let module = tag;
  while (module.parent) module = module.parent;
  const imports = child(module, "JS_MODULE_ITEM_LIST")?.children() ?? [];
  return imports.some((item) => {
    if (item.kind !== "JS_IMPORT") return false;
    const clause =
      child(item, "JS_IMPORT_NAMED_CLAUSE") ??
      child(item, "JS_IMPORT_COMBINED_CLAUSE");
    const source = text(child(clause, "JS_MODULE_SOURCE"))?.slice(1, -1);
    if (!source || !sourcePattern.test(source)) return false;
    const named = child(clause, "JS_NAMED_IMPORT_SPECIFIERS");
    const specifiers =
      child(named, "JS_NAMED_IMPORT_SPECIFIER_LIST")?.children() ?? [];
    return specifiers.some((specifier) => {
      const imported = text(child(specifier, "JS_LITERAL_EXPORT_NAME"));
      const binding = text(child(specifier, "JS_IDENTIFIER_BINDING"));
      return (
        binding === name &&
        (exported === undefined || (imported ?? binding) === exported)
      );
    });
  });
}

const displayUtility =
  /^(?:block|inline(?:-block|-flex|-grid)?|flex|grid|contents|flow-root|list-item|table(?:-.+)?)$/;

function unavailable(tag, list) {
  const style = attributes(tag).find((attr) => text(attr.name) === "style");
  const expr = style && expression(style);
  if (style) {
    if (expr?.kind !== "JS_OBJECT_EXPRESSION") return null;
    const members = child(expr, "JS_OBJECT_MEMBER_LIST")?.children() ?? [];
    if (
      members.some(
        (member) =>
          member.kind !== "JS_PROPERTY_OBJECT_MEMBER" ||
          member.name?.kind !== "JS_LITERAL_MEMBER_NAME",
      )
    )
      return null;
    const display = members.find((member) =>
      /^(?:display|["']display["'])$/.test(text(member.name)),
    );
    const visibility = members.find((member) =>
      /^(?:visibility|["']visibility["'])$/.test(text(member.name)),
    );
    if (
      literal(display?.value) === "none" ||
      literal(visibility?.value) === "hidden"
    )
      return true;
    if (display || visibility) return null;
  }
  if (list === null || attribute(tag, "hidden") === unknown) return null;
  const hidden =
    present(attribute(tag, "hidden")) ||
    list.some((token) => /^!?hidden!?$/.test(token));
  const invisible = list.some((token) => /^!?invisible!?$/.test(token));
  if (hidden && !list.some((token) => displayUtility.test(utility(token))))
    return true;
  if (invisible && !list.some((token) => utility(token) === "visible"))
    return true;
  if (
    hidden ||
    invisible ||
    list.some((token) => /^(?:hidden|invisible)$/.test(utility(token)))
  )
    return null;
  return false;
}

function labelContent(node) {
  if (node.kind === "JSX_TEXT") return text(node) ? "label" : "none";
  if (node.kind === "JSX_EXPRESSION_CHILD") {
    const expr = node.expression;
    if (!expr) return "none";
    const value = literal(expr);
    return typeof value === "string"
      ? value.trim()
        ? "label"
        : "none"
      : "unknown";
  }
  const tag = tagOf(node);
  const name = text(tag.name);
  if (hasSpread(tag)) return "unknown";
  const ariaHidden = attribute(tag, "aria-hidden");
  if (ariaHidden === unknown) return "unknown";
  const icon =
    name === "svg" ||
    /Icon$/.test(name ?? "") ||
    (tag.name?.kind === "JSX_REFERENCE_IDENTIFIER" &&
      hasNamedImport(tag, name, /^lucide-react$/));
  if (icon) {
    if (present(ariaHidden)) return "icon";
    return attribute(tag, "aria-label") ||
      attribute(tag, "aria-labelledby") ||
      attribute(tag, "title") ||
      childrenOfTag(tag).some((node) => text(tagOf(node).name) === "title")
      ? "unknown"
      : "icon";
  }
  if (present(ariaHidden)) return "none";
  if (!/^(?:span|strong|em|b|i|div|small)$/.test(name ?? "")) return "unknown";
  const list = classes(tag);
  const hidden = unavailable(tag, list);
  if (hidden === true) return "none";
  // Base hidden with a min-width display override leaves the control unnamed on phones.
  if (
    list?.includes("hidden") &&
    list
      .filter((token) => displayUtility.test(utility(token)))
      .every((token) => /^(?:sm|md|lg|xl|2xl):/.test(token))
  )
    return "none";
  if (hidden === null) return "unknown";
  const contents = childrenOfTag(tag).map(labelContent);
  return (
    contents.find((value) => value === "label" || value === "unknown") ??
    (contents.includes("icon") ? "icon" : "none")
  );
}

export const iconButtonLabel = defineRule({
  query: jsxTags,
  run(tag) {
    if (
      !isButton(tag) ||
      hasSpread(tag) ||
      attribute(tag, "render") !== undefined ||
      attribute(tag, "children") !== undefined ||
      attribute(tag, "dangerouslySetInnerHTML") !== undefined ||
      ["aria-label", "aria-labelledby", "title"].some((name) => {
        const value = attribute(tag, name);
        return value === unknown || (typeof value === "string" && value.trim());
      })
    )
      return;
    const contents = childrenOfTag(tag).map(labelContent);
    if (
      contents.includes("icon") &&
      contents.every((kind) => kind === "none" || kind === "icon")
    ) {
      emit(
        tag.name,
        "icon-button-label",
        "Give the icon button a persistent accessible name with text or aria-label.",
      );
    }
  },
});

export const noHiddenLiveRegion = defineRule({
  query: jsxTags,
  run(tag) {
    if (hasSpread(tag)) return;
    const live = attribute(tag, "aria-live");
    const role = attribute(tag, "role");
    if (
      live !== "polite" &&
      live !== "assertive" &&
      !(live === undefined && ["alert", "log", "status"].includes(role))
    )
      return;
    if (
      unavailable(tag, classes(tag)) === true ||
      present(attribute(tag, "aria-hidden"))
    ) {
      emit(
        tag.name,
        "no-hidden-live-region",
        "Keep the live region in the accessibility tree. Use sr-only for visually hidden text.",
      );
    }
  },
});

function focusable(tag) {
  const name = text(tag.name);
  const index = attribute(tag, "tabIndex");
  if (
    index === unknown ||
    Number(index) < 0 ||
    attribute(tag, "render") !== undefined
  )
    return false;
  if (isButton(tag) || ["input", "select", "textarea"].includes(name)) {
    const disabled = attribute(tag, "disabled");
    const type = attribute(tag, "type");
    return (
      disabled !== true &&
      disabled !== unknown &&
      type !== "hidden" &&
      type !== unknown
    );
  }
  const href = attribute(tag, "href");
  return (
    (index !== undefined && Number(index) >= 0) ||
    (["a", "area"].includes(name) && typeof href === "string") ||
    ["summary", "iframe"].includes(name) ||
    (["audio", "video"].includes(name) &&
      attribute(tag, "controls") === true) ||
    present(attribute(tag, "contentEditable"))
  );
}

export const noHiddenFocusable = defineRule({
  query: jsxTags,
  run(tag) {
    if (!focusable(tag)) return;
    let hiddenAncestor =
      isButton(tag) &&
      text(tag.name) !== "button" &&
      present(attribute(tag, "aria-hidden"));
    let current = tag;
    let node = tag;
    while (node) {
      if (current) {
        const inert = attribute(current, "inert");
        if (
          hasSpread(current) ||
          inert === unknown ||
          present(inert) ||
          unavailable(current, classes(current)) !== false
        )
          return;
        if (current !== tag) {
          // Custom components can render an unrelated DOM tree or portal.
          if (current.name.kind !== "JSX_NAME") break;
          if (present(attribute(current, "aria-hidden"))) hiddenAncestor = true;
        }
      }
      // The callback may return UI mounted outside this subtree.
      if (/FUNCTION|METHOD/.test(node.kind)) break;
      node =
        node.kind === "JSX_OPENING_ELEMENT" ? node.parent?.parent : node.parent;
      current = node?.kind === "JSX_ELEMENT" ? tagOf(node) : undefined;
    }
    if (hiddenAncestor)
      emit(
        tag.name,
        "no-hidden-focusable",
        "Keep focus out of the aria-hidden subtree with inert, or expose the control to assistive technology.",
      );
  },
});

const heightLimit =
  /^(?:max-h-(?!none$)|h-(?:dvh|svh|lvh|screen|full|\[)|size-(?!full$))/;
const verticalScroll = /^overflow(?:-y)?-(?:auto|scroll)$/;

export const overlayFitsViewport = defineRule({
  query: jsxTags,
  run(tag) {
    if (hasSpread(tag) || attribute(tag, "style") !== undefined) return;
    const list = classes(tag);
    if (!list?.includes("fixed")) return;
    const base = list.map(utility);
    if (
      base.some(
        (token) =>
          heightLimit.test(token) ||
          verticalScroll.test(token) ||
          token.endsWith("-safe"),
      )
    )
      return;
    const translated =
      list.some((token) => /^(?:top-1\/2|top-\[50%\])$/.test(token)) &&
      list.some((token) =>
        /^(?:-translate-(?:y-)?1\/2|translate-y-\[-50%\])$/.test(token),
      );
    const inset =
      list.some((token) => /^(?:inset(?:-y)?-0)$/.test(token)) ||
      (list.includes("top-0") && list.includes("bottom-0"));
    const centered =
      (list.includes("grid") &&
        list.some((token) =>
          /^(?:place-items|place-content|items|content)-center$/.test(token),
        )) ||
      (list.includes("flex") &&
        list.includes(
          list.includes("flex-col") ? "justify-center" : "items-center",
        ));
    if (!translated && !(inset && centered)) return;
    // A direct panel can own the scroll instead of the overlay.
    const hasBoundedPanel = childrenOfTag(tag).some((node) => {
      const panel = tagOf(node);
      const panelClasses = classes(panel);
      return (
        panelClasses?.some((token) => heightLimit.test(token)) &&
        panelClasses.some((token) => verticalScroll.test(token))
      );
    });
    if (!hasBoundedPanel)
      emit(
        tag.name,
        "overlay-fits-viewport",
        "Constrain the overlay to the viewport and make the content scroll vertically.",
      );
  },
});
