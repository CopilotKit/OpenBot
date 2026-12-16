import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readTenantTheme, validateTenantTheme } from "./tenant-theme";

test("theme validation accepts documented tokens and comments in both modes", () => {
  expect(() =>
    validateTenantTheme(
      `/* Brand */ :root { --primary: oklch(0.6 0.1 200); --radius: 0.5rem; } .dark { --primary: #abcdef; --success: var(--primary); }`,
    ),
  ).not.toThrow();
});

for (const css of [
  "body { --primary: red; }",
  ":root { color: red; }",
  ":root { --unknown: red; }",
  '@import "other.css";',
  ":root { --primary: url(https://example.com); }",
  String.raw`:root { --primary: u\72l(https://example.com); }`,
  ':root { --primary: image-set("https://example.com" 1x); }',
  ":root { --primary: ; }",
  "/* unclosed comment",
  ":root { --primary: red; } @media all {}",
]) {
  test(`theme validation rejects ${css}`, () => {
    expect(() => validateTenantTheme(css)).toThrow();
  });
}

test("stylesheet paths stay inside the package, including symlinks", async () => {
  const root = await mkdtemp(join(tmpdir(), "tenant-path-"));
  try {
    const tenant = join(root, "tenant");
    await mkdir(join(tenant, "nested"), { recursive: true });
    await writeFile(join(root, "outside.css"), ":root { --primary: red; }");
    await symlink(join(root, "outside.css"), join(tenant, "linked.css"));
    await writeFile(
      join(tenant, "nested/colors.css"),
      ":root { --primary: blue; }",
    );
    await expect(readTenantTheme(tenant, "../outside.css")).rejects.toThrow(
      "inside",
    );
    await expect(readTenantTheme(tenant, "linked.css")).rejects.toThrow(
      "inside",
    );
    expect(await readTenantTheme(tenant, "nested/colors.css")).toContain(
      "blue",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
