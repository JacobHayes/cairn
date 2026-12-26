// `mise run lint:css`: checks the app's CSS against lint/css.ts, prints each violation, and prints the
// number of files it checked (the lint step counts it). Exits 1 on a violation.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { lintCss, type Source } from "./css.ts";
import { lintCssAst } from "./css-ast.ts";

const appSrc = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../../..", import.meta.url));

function filesIn(directory: string, extensions: string[]): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) {
      return name === "node_modules" || name === "dist" || name === "generated" ? [] : filesIn(path, extensions);
    }
    return extensions.some((ext) => name.endsWith(ext)) ? [path] : [];
  });
}

const read = (path: string): Source => ({ file: relative(repo, path), text: readFileSync(path, "utf8") });
const app = filesIn(appSrc, [".css"]).map(read);
// The design's own styles: the tokens are where colours are written, and base.css is held to that alone.
const design = filesIn(join(repo, "design"), [".css"])
  .filter((path) => !path.endsWith("tokens.css"))
  .map(read);
const tokens = read(join(repo, "design/tokens.css"));
const tsSources = filesIn(appSrc, [".ts", ".tsx"])
  .filter((path) => !path.endsWith(".test.ts") && !path.endsWith(".test.tsx"))
  .map(read);

// ReactFlow interaction hook classes that intentionally have no local CSS rules.
const LIBRARY_HOOK_CLASSES = new Set(["nodrag", "nokey"]);
// Ratchet ceilings for legacy classes (tighten toward 0 as unused/unreferenced classes are cleaned up).
// Undefined `var(--*)` references and shorthand+`var()` clobbering hazards are strictly 0.
const MAX_ORPHANED_CLASSES = 65;
const MAX_UNDEFINED_CLASSES = 66;

const violations = [
  ...lintCss(app, design, tokens.text),
  ...lintCssAst(app, design, tokens, tsSources, {
    allowedJsOnlyClasses: LIBRARY_HOOK_CLASSES,
    maxOrphanedClasses: MAX_ORPHANED_CLASSES,
    maxUndefinedClasses: MAX_UNDEFINED_CLASSES,
  }),
];
for (const { file, line, rule, declaration } of violations) {
  console.error(`${file}:${String(line)}: ${rule} (${declaration})`);
}
if (violations.length > 0) {
  process.exit(1);
}
console.log(app.length + design.length);
