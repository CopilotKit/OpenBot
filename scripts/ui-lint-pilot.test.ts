import { expect, test } from "bun:test";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const config = "biome.ui-pilot.json";
const plugin = "biome-plugins/ui-pilot.js";

// Minimal JSX cases derived from Outtrue's v1.1.1 test suite, paired with app-specific cases.
const cases = [
  {
    rule: "no-transition-all",
    hint: "explicit transition",
    fail: [
      '<div className="md:hover:transition-all" />',
      '<div className={cn("rounded", flag && "hover:transition-all")} />',
      '<div className={flag ? "transition-colors" : "transition-[opacity,all]"} />',
      `<div className={\`transition-all \${props.extra}\`} />`,
    ],
    pass: [
      '<div className="transition-colors">transition-all</div>',
      '<div className="[&:not(.transition-all)]:bg-muted" />',
    ],
    ambiguous: [
      "<div className={props.extra} />",
      `<div className={\`transition-all\${props.extra}\`} />`,
    ],
  },
  {
    rule: "icon-button-label",
    hint: "accessible name",
    fail: [
      "<KitButton><Trash2 aria-hidden /></KitButton>",
      '<button type="button"><svg /><span className="hidden sm:inline">Delete</span></button>',
    ],
    pass: [
      '<KitButton aria-label="Delete"><TrashIcon /></KitButton>',
      '<KitButton><TrashIcon /><span className="sr-only">Delete</span></KitButton>',
    ],
    ambiguous: [
      "<KitButton {...props}><TrashIcon /></KitButton>",
      "<KitButton aria-label={props.label}><TrashIcon /></KitButton>",
      "<OtherButton><TrashIcon /></OtherButton>",
    ],
  },
  {
    rule: "no-hidden-focusable",
    hint: "inert",
    fail: [
      '<div aria-hidden="true"><a href="/">Home</a></div>',
      "<div aria-hidden={true}><p>{flag && <KitButton>Save</KitButton>}</p></div>",
    ],
    pass: [
      "<div aria-hidden><button disabled>Save</button></div>",
      "<div inert><div aria-hidden><button>Undo</button></div></div>",
      '<div aria-hidden><button type="button" tabIndex={-1}>Dismiss</button></div>',
    ],
    ambiguous: [
      "<div aria-hidden inert={flag}><button>Share</button></div>",
      "<div aria-hidden><button {...props}>Save</button></div>",
    ],
  },
  {
    rule: "no-hidden-live-region",
    hint: "sr-only",
    fail: [
      '<div role="alert" className={cn("invisible", "text-sm")} />',
      '<p aria-live="polite" style={{ display: "none" }} />',
    ],
    pass: [
      '<div role="status" className="sr-only" />',
      '<div role="status" className="hidden md:block" />',
      '<div role="status" aria-live="off" className="hidden" />',
    ],
    ambiguous: [
      "<p aria-live={props.live} hidden />",
      '<div role="status" className={cn(flag && "hidden")} />',
    ],
  },
  {
    rule: "overlay-fits-viewport",
    hint: "scroll vertically",
    fail: [
      '<div className="fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2">{props.children}</div>',
      '<div className="fixed inset-0 grid place-items-center">{props.children}</div>',
    ],
    pass: [
      '<div className="fixed top-1/2 -translate-y-1/2 max-h-[90dvh] overflow-y-auto" />',
      '<div className="fixed inset-0 grid place-items-center"><div className="max-h-[90dvh] overflow-y-auto">{props.children}</div></div>',
    ],
    ambiguous: [
      '<div className={cn("fixed inset-0 grid place-items-center", props.extra)} />',
    ],
  },
];

test("the UI pilot reports proven violations via the Biome CLI and fails if its plugin cannot load", () => {
  const dir = mkdtempSync(join(tmpdir(), "openbot-ui-lint-"));
  const scan = () =>
    Bun.spawnSync(
      [
        join(root, "node_modules/.bin/biome"),
        "lint",
        "--config-path",
        config,
        "--diagnostic-level=error",
        "--max-diagnostics=none",
        "--reporter=json",
        "app/src",
      ],
      { cwd: dir },
    );
  try {
    mkdirSync(join(dir, "app/src/generated"), { recursive: true });
    mkdirSync(join(dir, "biome-plugins"));
    copyFileSync(join(root, plugin), join(dir, plugin));
    copyFileSync(join(root, config), join(dir, config));
    const source = [
      'import { Button as KitButton } from "@/components/ui/button"; import { Trash2 } from "lucide-react";',
      "export const Fixture = ({flag, props}) => <>",
    ];
    const expected = cases.flatMap(({ rule, hint, fail, pass, ambiguous }) => {
      const findings = fail.map((line) => ({
        rule,
        hint,
        line: source.push(line),
      }));
      source.push(...pass, ...ambiguous);
      return findings;
    });
    source.push("</>;");
    writeFileSync(join(dir, "app/src/fixture.tsx"), source.join("\n"));
    writeFileSync(
      join(dir, "app/src/generated/ignored.tsx"),
      source.join("\n"),
    );
    writeFileSync(join(dir, "app/src/fixture.test.tsx"), source.join("\n"));
    const result = scan();
    expect(result.exitCode).toBe(1);
    const report = JSON.parse(result.stdout.toString());
    const findings = report.diagnostics.map(
      ({
        category,
        message,
        location,
      }: {
        category: string;
        message: string;
        location: { path: string; start: { line: number; column: number } };
      }) => {
        expect(category).toBe("plugin");
        expect(location.path).toBe("app/src/fixture.tsx");
        expect(location.start.column).toBeGreaterThan(0);
        const entry = expected.find(({ line }) => line === location.start.line);
        expect(entry).toBeDefined();
        if (!entry) throw new Error(message);
        expect(message).toContain(`[${entry.rule}]`);
        expect(message).toContain(entry.hint);
        return location.start.line;
      },
    );
    expect(findings.sort((a: number, b: number) => a - b)).toEqual(
      expected.map(({ line }) => line),
    );
    expect(report.summary.unchanged).toBe(1);

    rmSync(join(dir, plugin));
    const missing = scan();
    expect(missing.exitCode).toBe(1);
    expect(missing.stdout.toString() + missing.stderr.toString()).toContain(
      "loading of plugins",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 15_000);
