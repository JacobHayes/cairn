// AST-backed CSS & TSX lint checks (using `typescript`, already in devDependencies):
//   - undefined `var(--*)` custom property references in CSS and TS/TSX;
//   - CSS shorthand (`background:`, `font:`, `border:`) + `var()` clobbering hazards;
//   - undefined static TSX `className` / `classList` tokens;
//   - dead/orphaned CSS classes in app CSS (never referenced in TS/TSX).
// Plain Node runs this via run-css.ts, so it uses only syntax Node can strip types from.

import ts from "typescript";

import type { Source, Violation } from "./css.ts";

interface VarRef {
  name: string;
  file: string;
  line: number;
}

interface ClassDef {
  file: string;
  line: number;
  compoundPeers: Set<string>;
}

interface RuleDecl {
  blockId: number;
  prop: string;
  val: string;
  file: string;
  offset: number;
  line: number;
}

interface DynamicPattern {
  prefix: string;
  suffix: string;
}

interface ExactToken {
  name: string;
  line: number;
  file: string;
}

interface VarBindings {
  inits: ts.Expression[];
  pushes: ts.Expression[];
}

interface FileIndex {
  file: string;
  sf: ts.SourceFile;
  vars: Map<string, VarBindings>;
}

interface FunctionIndex {
  fileIndex: FileIndex;
  returns: ts.Expression[];
}

interface ExtractContext {
  current: FileIndex;
  functions: Map<string, FunctionIndex>;
  visited: Set<string>;
}

export interface AstLintOptions {
  /** Explicit allowlist for JS-only / library hook classes with no CSS rules. */
  allowedJsOnlyClasses?: ReadonlySet<string>;
  /** Explicit allowlist for CSS classes toggled outside static TSX/TS. */
  allowedUnreferencedClasses?: ReadonlySet<string>;
}

const SHORTHAND_LONGHANDS: Readonly<Record<string, ReadonlySet<string>>> = {
  background: new Set([
    "background-color",
    "background-image",
    "background-repeat",
    "background-position",
    "background-size",
    "background-origin",
    "background-clip",
    "background-attachment",
  ]),
  font: new Set([
    "font-family",
    "font-size",
    "font-weight",
    "font-style",
    "font-variant",
    "line-height",
    "font-stretch",
  ]),
  border: new Set([
    "border-width",
    "border-style",
    "border-color",
    "border-top",
    "border-right",
    "border-bottom",
    "border-left",
    "border-top-width",
    "border-right-width",
    "border-bottom-width",
    "border-left-width",
    "border-top-style",
    "border-right-style",
    "border-bottom-style",
    "border-left-style",
    "border-top-color",
    "border-right-color",
    "border-bottom-color",
    "border-left-color",
  ]),
};

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, " "));
}

function lineNumberAt(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

function findMatchingBrace(css: string, openIdx: number, end: number): number {
  let depth = 0;
  let inQuote: string | null = null;
  for (let i = openIdx; i < end; i += 1) {
    const ch = css[i];
    if (inQuote !== null) {
      if (ch === "\\" && i + 1 < end) i += 1;
      else if (ch === inQuote) inQuote = null;
    } else if (ch === '"' || ch === "'") {
      inQuote = ch;
    } else if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return end;
}

function splitTopLevelCommas(str: string): { text: string; offset: number }[] {
  const parts: { text: string; offset: number }[] = [];
  let depthParen = 0;
  let depthBracket = 0;
  let inQuote: string | null = null;
  let start = 0;
  for (let i = 0; i < str.length; i += 1) {
    const ch = str[i];
    if (inQuote !== null) {
      if (ch === "\\") i += 1;
      else if (ch === inQuote) inQuote = null;
      continue;
    }
    if (ch === '"' || ch === "'") inQuote = ch;
    else if (ch === "(") depthParen += 1;
    else if (ch === ")") depthParen = Math.max(0, depthParen - 1);
    else if (ch === "[") depthBracket += 1;
    else if (ch === "]") depthBracket = Math.max(0, depthBracket - 1);
    else if (ch === "," && depthParen === 0 && depthBracket === 0) {
      parts.push({ text: str.slice(start, i), offset: start });
      start = i + 1;
    }
  }
  parts.push({ text: str.slice(start), offset: start });
  return parts;
}

function stripAttrSelectors(sel: string): string {
  let out = "";
  let depth = 0;
  let inQuote: string | null = null;
  for (let i = 0; i < sel.length; i += 1) {
    const ch = sel[i] ?? "";
    if (inQuote !== null) {
      if (ch === "\\") {
        out += "  ";
        i += 1;
      } else {
        if (ch === inQuote) inQuote = null;
        out += " ";
      }
      continue;
    }
    if (depth > 0) {
      if (ch === '"' || ch === "'") inQuote = ch;
      else if (ch === "[") depth += 1;
      else if (ch === "]") depth -= 1;
      out += ch === "\n" ? "\n" : " ";
    } else if (ch === "[") {
      depth = 1;
      out += " ";
    } else {
      out += ch;
    }
  }
  return out;
}

function parseBlockDeclarations(body: string, bodyOffset: number, file: string, fullCss: string, blockId: number): RuleDecl[] {
  const decls: RuleDecl[] = [];
  let i = 0;
  while (i < body.length) {
    while (i < body.length && /\s/.test(body[i] ?? "")) i += 1;
    if (i >= body.length) break;
    const start = i;
    let inQuote: string | null = null;
    let parenDepth = 0;
    while (i < body.length) {
      const ch = body[i];
      if (inQuote !== null) {
        if (ch === "\\") {
          i += 2;
          continue;
        }
        if (ch === inQuote) inQuote = null;
      } else if (ch === '"' || ch === "'") inQuote = ch;
      else if (ch === "(") parenDepth += 1;
      else if (ch === ")") parenDepth = Math.max(0, parenDepth - 1);
      else if (ch === ";" && parenDepth === 0) break;
      i += 1;
    }
    const raw = body.slice(start, i).trim();
    const colon = raw.indexOf(":");
    if (colon > 0) {
      const prop = raw.slice(0, colon).trim().toLowerCase();
      const val = raw.slice(colon + 1).trim();
      if (/^[a-z-]+$/.test(prop)) {
        decls.push({ blockId, prop, val, file, offset: bodyOffset + start, line: lineNumberAt(fullCss, bodyOffset + start) });
      }
    }
    i += 1;
  }
  return decls;
}

const NESTED_AT_RULES = new Set(["media", "supports", "layer", "container", "scope"]);

interface BlockCallbacks {
  onClasses: (prelude: string, offset: number) => void;
  onRule: (prelude: string, body: string, bodyOffset: number) => void;
}

function walkCssBlocks(css: string, start: number, end: number, cb: BlockCallbacks): void {
  let i = start;
  while (i < end) {
    while (i < end && /\s/.test(css[i] ?? "")) i += 1;
    if (i >= end) break;
    const preludeStart = i;
    let inQuote: string | null = null;
    while (i < end) {
      const ch = css[i];
      if (inQuote !== null) {
        if (ch === "\\" && i + 1 < end) {
          i += 2;
          continue;
        }
        if (ch === inQuote) inQuote = null;
      } else if (ch === '"' || ch === "'") {
        inQuote = ch;
      } else if (ch === "{" || ch === ";") {
        break;
      }
      i += 1;
    }
    if (i >= end) break;
    const prelude = css.slice(preludeStart, i).trim();
    if (css[i] === ";") {
      i += 1;
      continue;
    }
    const closeIdx = findMatchingBrace(css, i, end);
    if (prelude.startsWith("@")) {
      const atName = (prelude.slice(1).split(/[\s(]/)[0] ?? "").toLowerCase();
      if (NESTED_AT_RULES.has(atName)) {
        walkCssBlocks(css, i + 1, closeIdx, cb);
      }
    } else if (prelude.length > 0) {
      cb.onClasses(prelude, preludeStart);
      cb.onRule(prelude, css.slice(i + 1, closeIdx), i + 1);
    }
    i = closeIdx + 1;
  }
}

function recordSelectorClasses(prelude: string, preludeOffset: number, file: string, fullCss: string, target: Map<string, ClassDef>): void {
  for (const { text, offset } of splitTopLevelCommas(prelude)) {
    const cleaned = stripAttrSelectors(text);
    for (const cm of cleaned.matchAll(/[^\s>+~(),]+/g)) {
      const compound = cm[0];
      const found: { name: string; index: number }[] = [];
      for (const km of compound.matchAll(/\.([a-zA-Z_][a-zA-Z0-9_-]*)/g)) {
        if (km[1] !== undefined) found.push({ name: km[1], index: km.index });
      }
      for (const { name, index } of found) {
        let entry = target.get(name);
        if (entry === undefined) {
          entry = { file, line: lineNumberAt(fullCss, preludeOffset + offset + cm.index + index), compoundPeers: new Set() };
          target.set(name, entry);
        }
        if (found.length > 1) {
          for (const peer of found) {
            if (peer.name !== name) entry.compoundPeers.add(peer.name);
          }
        }
      }
    }
  }
}

function shorthandHint(shorthand: string): string {
  if (shorthand === "background") return "use `background-color:` or `background-image:` instead of `background:` shorthand";
  if (shorthand === "font") return "avoid mixing `font:` shorthand with `font-*`/`line-height` longhands on the same selector";
  return "avoid clobbering `border-*` longhands with `border:` shorthand across blocks or after longhands";
}

function checkShorthandHazards(selectorDecls: Map<string, RuleDecl[]>): Violation[] {
  const violations: Violation[] = [];
  for (const [sel, decls] of selectorDecls) {
    for (const [shorthand, longhands] of Object.entries(SHORTHAND_LONGHANDS)) {
      const shorts = decls.filter((d) => d.prop === shorthand && /\bvar\(/.test(d.val));
      const longs = decls.filter((d) => longhands.has(d.prop));
      if (shorts.length === 0 || longs.length === 0) continue;
      for (const sd of shorts) {
        const hit = longs.find((ld) => !(shorthand === "border" && sd.blockId === ld.blockId && sd.offset < ld.offset));
        if (hit !== undefined) {
          violations.push({
            file: sd.file,
            line: sd.line,
            rule: `[css-shorthand-hazard] selector "${sel}" mixes \`${shorthand}:\` shorthand with \`var()\` and \`${hit.prop}:\` (${hit.file}:${String(hit.line)}): ${shorthandHint(shorthand)}`,
            declaration: `${sd.prop}: ${sd.val}`,
          });
        }
      }
    }
  }
  return violations;
}

interface ParsedCss {
  definedVars: Set<string>;
  varRefs: VarRef[];
  appClasses: Map<string, ClassDef>;
  allClasses: Map<string, ClassDef>;
  shorthandViolations: Violation[];
}

function parseCssSources(appCss: Source[], designCss: Source[], tokens: Source): ParsedCss {
  const definedVars = new Set<string>();
  const varRefs: VarRef[] = [];
  const appClasses = new Map<string, ClassDef>();
  const allClasses = new Map<string, ClassDef>();
  const selectorDecls = new Map<string, RuleDecl[]>();
  let nextBlockId = 1;

  const ingest = (source: Source, isApp: boolean): void => {
    const css = stripComments(source.text);
    for (const m of css.matchAll(/(?:^|[;{\s])(--[a-zA-Z0-9_-]+)\s*:/gm)) {
      if (m[1] !== undefined) definedVars.add(m[1]);
    }
    for (const m of css.matchAll(/var\(\s*(--[a-zA-Z0-9_-]+)/g)) {
      if (m[1] !== undefined) varRefs.push({ name: m[1], file: source.file, line: lineNumberAt(css, m.index) });
    }
    walkCssBlocks(css, 0, css.length, {
      onClasses: (prelude, offset) => {
        recordSelectorClasses(prelude, offset, source.file, css, allClasses);
        if (isApp) recordSelectorClasses(prelude, offset, source.file, css, appClasses);
      },
      onRule: (prelude, body, bodyOffset) => {
        if (!isApp) return;
        const decls = parseBlockDeclarations(body, bodyOffset, source.file, css, nextBlockId);
        nextBlockId += 1;
        for (const { text } of splitTopLevelCommas(prelude)) {
          const norm = text.trim().replace(/\s+/g, " ");
          if (!norm) continue;
          const list = selectorDecls.get(norm) ?? [];
          list.push(...decls);
          selectorDecls.set(norm, list);
        }
      },
    });
  };

  ingest(tokens, false);
  for (const source of designCss) ingest(source, false);
  for (const source of appCss) ingest(source, true);
  return { definedVars, varRefs, appClasses, allClasses, shorthandViolations: checkShorthandHazards(selectorDecls) };
}

function collectStringLiterals(node: ts.Node | undefined, out: string[]): void {
  if (node === undefined) return;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) out.push(node.text);
  else if (ts.isConditionalExpression(node)) {
    collectStringLiterals(node.whenTrue, out);
    collectStringLiterals(node.whenFalse, out);
  } else if (ts.isParenthesizedExpression(node)) collectStringLiterals(node.expression, out);
  else if (ts.isBinaryExpression(node)) {
    collectStringLiterals(node.left, out);
    collectStringLiterals(node.right, out);
  }
}

function processTemplateChunk(
  text: string,
  touchesLeft: boolean,
  touchesRight: boolean,
  file: string,
  line: number,
  outExact: ExactToken[],
  outPatterns: DynamicPattern[],
  outDynamicBases: Set<string>,
): void {
  if (!text) return;
  const hasLeadingWs = /^\s/.test(text);
  const hasTrailingWs = /\s$/.test(text);
  const parts = text.trim().split(/\s+/).filter(Boolean);
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i] ?? "";
    const gluedLeft = i === 0 && touchesLeft && !hasLeadingWs;
    const gluedRight = i === parts.length - 1 && touchesRight && !hasTrailingWs;
    if (gluedLeft || gluedRight) {
      outPatterns.push({ prefix: gluedRight ? part : "", suffix: gluedLeft ? part : "" });
    } else {
      outExact.push({ name: part, line, file });
      outDynamicBases.add(part);
    }
  }
}

function extractTemplateClasses(
  node: ts.TemplateExpression,
  ctx: ExtractContext,
  outExact: ExactToken[],
  outPatterns: DynamicPattern[],
  outDynamicBases: Set<string>,
): void {
  const { sf, file } = ctx.current;
  const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  processTemplateChunk(node.head.text, false, true, file, line, outExact, outPatterns, outDynamicBases);
  for (let i = 0; i < node.templateSpans.length; i += 1) {
    const span = node.templateSpans[i];
    if (span === undefined) continue;
    const prevText = i === 0 ? node.head.text : (node.templateSpans[i - 1]?.literal.text ?? "");
    const touchesLeft = prevText.length > 0 && !/\s$/.test(prevText);
    const touchesRight = span.literal.text.length > 0 && !/^\s/.test(span.literal.text);
    if (!touchesLeft && !touchesRight) {
      extractClassTokens(span.expression, ctx, outExact, outPatterns, outDynamicBases);
    } else {
      const prefix = touchesLeft ? (prevText.split(/\s+/).pop() ?? "") : "";
      const suffix = touchesRight ? (span.literal.text.split(/\s+/)[0] ?? "") : "";
      const inner: string[] = [];
      collectStringLiterals(span.expression, inner);
      for (const s of inner) {
        for (const tok of `${prefix}${s}${suffix}`.split(/\s+/)) {
          if (tok) outExact.push({ name: tok, line, file });
        }
      }
    }
    processTemplateChunk(span.literal.text, true, i < node.templateSpans.length - 1, file, line, outExact, outPatterns, outDynamicBases);
  }
}

function extractPropertyFromObject(
  expr: ts.Expression,
  propName: string,
  fnCtx: ExtractContext,
  outExact: ExactToken[],
  outPatterns: DynamicPattern[],
  outDynamicBases: Set<string>,
): void {
  if (!ts.isObjectLiteralExpression(expr)) return;
  for (const prop of expr.properties) {
    if (ts.isShorthandPropertyAssignment(prop) && prop.name.text === propName) {
      extractClassTokens(prop.name, fnCtx, outExact, outPatterns, outDynamicBases);
    } else if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name) && prop.name.text === propName) {
      extractClassTokens(prop.initializer, fnCtx, outExact, outPatterns, outDynamicBases);
    }
  }
}

function extractResolvedTokens(
  node: ts.Node,
  ctx: ExtractContext,
  outExact: ExactToken[],
  outPatterns: DynamicPattern[],
  outDynamicBases: Set<string>,
): void {
  const { file } = ctx.current;
  if (ts.isIdentifier(node)) {
    const key = `var:${file}:${node.text}`;
    if (ctx.visited.has(key)) return;
    const binding = ctx.current.vars.get(node.text);
    if (binding === undefined) return;
    ctx.visited.add(key);
    for (const init of binding.inits) extractClassTokens(init, ctx, outExact, outPatterns, outDynamicBases);
    for (const arg of binding.pushes) extractClassTokens(arg, ctx, outExact, outPatterns, outDynamicBases);
    return;
  }
  if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
    const binding = ctx.current.vars.get(node.expression.text);
    if (binding === undefined) return;
    const propName = node.name.text;
    for (const init of binding.inits) {
      if (ts.isCallExpression(init) && ts.isIdentifier(init.expression)) {
        const fn = ctx.functions.get(init.expression.text);
        if (fn === undefined) continue;
        const key = `fnprop:${fn.fileIndex.file}:${init.expression.text}.${propName}`;
        if (ctx.visited.has(key)) continue;
        ctx.visited.add(key);
        const fnCtx: ExtractContext = { current: fn.fileIndex, functions: ctx.functions, visited: ctx.visited };
        for (const ret of fn.returns) extractPropertyFromObject(ret, propName, fnCtx, outExact, outPatterns, outDynamicBases);
      }
    }
    return;
  }
  if (ts.isCallExpression(node)) {
    if (ts.isPropertyAccessExpression(node.expression)) {
      const method = node.expression.name.text;
      if (method === "join" || method === "filter" || method === "concat" || method === "trim") {
        extractClassTokens(node.expression.expression, ctx, outExact, outPatterns, outDynamicBases);
      }
    } else if (ts.isIdentifier(node.expression)) {
      const fn = ctx.functions.get(node.expression.text);
      if (fn === undefined) return;
      const key = `fn:${fn.fileIndex.file}:${node.expression.text}`;
      if (ctx.visited.has(key)) return;
      ctx.visited.add(key);
      const fnCtx: ExtractContext = { current: fn.fileIndex, functions: ctx.functions, visited: ctx.visited };
      for (const ret of fn.returns) extractClassTokens(ret, fnCtx, outExact, outPatterns, outDynamicBases);
    }
  }
}

function extractClassTokens(
  node: ts.Node | undefined,
  ctx: ExtractContext,
  outExact: ExactToken[],
  outPatterns: DynamicPattern[],
  outDynamicBases: Set<string>,
): void {
  if (node === undefined) return;
  const { sf, file } = ctx.current;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
    for (const tok of node.text.split(/\s+/)) {
      if (tok) outExact.push({ name: tok, line, file });
    }
    return;
  }
  if (ts.isJsxExpression(node) || ts.isParenthesizedExpression(node) || ts.isSpreadElement(node)) {
    extractClassTokens(node.expression, ctx, outExact, outPatterns, outDynamicBases);
    return;
  }
  if (ts.isConditionalExpression(node)) {
    extractClassTokens(node.whenTrue, ctx, outExact, outPatterns, outDynamicBases);
    extractClassTokens(node.whenFalse, ctx, outExact, outPatterns, outDynamicBases);
    return;
  }
  if (ts.isBinaryExpression(node)) {
    const op = node.operatorToken.kind;
    if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken || op === ts.SyntaxKind.PlusToken) {
      extractClassTokens(node.left, ctx, outExact, outPatterns, outDynamicBases);
      extractClassTokens(node.right, ctx, outExact, outPatterns, outDynamicBases);
    } else if (op === ts.SyntaxKind.AmpersandAmpersandToken) {
      extractClassTokens(node.right, ctx, outExact, outPatterns, outDynamicBases);
    }
    return;
  }
  if (ts.isTemplateExpression(node)) {
    extractTemplateClasses(node, ctx, outExact, outPatterns, outDynamicBases);
    return;
  }
  if (ts.isArrayLiteralExpression(node)) {
    for (const el of node.elements) extractClassTokens(el, ctx, outExact, outPatterns, outDynamicBases);
    return;
  }
  extractResolvedTokens(node, ctx, outExact, outPatterns, outDynamicBases);
}

interface ScannedTs {
  varRefs: VarRef[];
  inlineDefinedVars: Set<string>;
  classRefs: { name: string; file: string; line: number; via: string }[];
  referencedClasses: Set<string>;
  dynamicPatterns: DynamicPattern[];
  dynamicModifierBases: Set<string>;
}

const CLASSLIST_METHODS = new Set(["add", "remove", "toggle", "contains"]);
const SELECTOR_METHODS = new Set(["querySelector", "querySelectorAll", "closest", "matches"]);

function scanCallExpression(node: ts.CallExpression, sf: ts.SourceFile, file: string, out: ScannedTs): void {
  if (!ts.isPropertyAccessExpression(node.expression)) return;
  const method = node.expression.name.text;
  const recv = node.expression.expression.getText(sf);
  if (method === "setProperty" && node.arguments[0] !== undefined && ts.isStringLiteral(node.arguments[0]) && node.arguments[0].text.startsWith("--")) {
    out.inlineDefinedVars.add(node.arguments[0].text);
  } else if (recv.endsWith("classList") && CLASSLIST_METHODS.has(method)) {
    for (const arg of node.arguments) {
      if (ts.isStringLiteral(arg)) {
        out.referencedClasses.add(arg.text);
        out.classRefs.push({ name: arg.text, file, line: sf.getLineAndCharacterOfPosition(arg.getStart(sf)).line + 1, via: `classList.${method}` });
      }
    }
  } else if (SELECTOR_METHODS.has(method) && node.arguments[0] !== undefined && ts.isStringLiteral(node.arguments[0])) {
    for (const m of node.arguments[0].text.matchAll(/\.([a-zA-Z_][a-zA-Z0-9_-]*)/g)) {
      if (m[1] !== undefined) out.referencedClasses.add(m[1]);
    }
  }
}

function indexTsSource(source: Source, functions: Map<string, FunctionIndex>): FileIndex {
  const sf = ts.createSourceFile(source.file, source.text, ts.ScriptTarget.Latest, true, source.file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const vars = new Map<string, VarBindings>();
  const ensureVar = (name: string): VarBindings => {
    let b = vars.get(name);
    if (b === undefined) {
      b = { inits: [], pushes: [] };
      vars.set(name, b);
    }
    return b;
  };
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer !== undefined) {
      ensureVar(node.name.text).inits.push(node.initializer);
    }
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "push" &&
      ts.isIdentifier(node.expression.expression)
    ) {
      ensureVar(node.expression.expression.text).pushes.push(...node.arguments);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  const fileIndex: FileIndex = { file: source.file, sf, vars };
  for (const stmt of sf.statements) {
    if (ts.isFunctionDeclaration(stmt) && stmt.name !== undefined && stmt.body !== undefined) {
      const returns: ts.Expression[] = [];
      const collectReturns = (n: ts.Node): void => {
        if (ts.isFunctionLike(n) && n !== stmt) return;
        if (ts.isReturnStatement(n) && n.expression !== undefined) returns.push(n.expression);
        ts.forEachChild(n, collectReturns);
      };
      collectReturns(stmt.body);
      if (returns.length > 0) functions.set(stmt.name.text, { fileIndex, returns });
    }
  }
  return fileIndex;
}

function scanOneTsSource(fileIndex: FileIndex, functions: Map<string, FunctionIndex>, out: ScannedTs): void {
  const { sf, file } = fileIndex;
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
      for (const m of node.text.matchAll(/var\(\s*(--[a-zA-Z0-9_-]+)/g)) {
        if (m[1] !== undefined) {
          out.varRefs.push({ name: m[1], file, line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1 });
        }
      }
    }
    if (ts.isPropertyAssignment(node) && ts.isStringLiteral(node.name) && node.name.text.startsWith("--")) {
      out.inlineDefinedVars.add(node.name.text);
    }
    if (ts.isElementAccessExpression(node) && ts.isStringLiteral(node.argumentExpression) && node.argumentExpression.text.startsWith("--")) {
      out.inlineDefinedVars.add(node.argumentExpression.text);
    }
    if (ts.isJsxAttribute(node) && node.name.getText(sf) === "className") {
      const exact: ExactToken[] = [];
      const patterns: DynamicPattern[] = [];
      const dynamicBases = new Set<string>();
      const ctx: ExtractContext = { current: fileIndex, functions, visited: new Set() };
      extractClassTokens(node.initializer, ctx, exact, patterns, dynamicBases);
      out.dynamicPatterns.push(...patterns);
      for (const base of dynamicBases) out.dynamicModifierBases.add(base);
      for (const { name, line, file: refFile } of exact) {
        out.referencedClasses.add(name);
        out.classRefs.push({ name, file: refFile, line, via: "className" });
      }
    }
    if (ts.isCallExpression(node)) scanCallExpression(node, sf, file, out);
    ts.forEachChild(node, visit);
  };
  visit(sf);
}

function isClassReferenced(name: string, entry: ClassDef, scanned: ScannedTs, allowed: ReadonlySet<string>): boolean {
  if (name.startsWith("react-flow__") || [...entry.compoundPeers].some((peer) => peer.startsWith("react-flow__"))) {
    return true;
  }
  if (scanned.referencedClasses.has(name) || allowed.has(name)) return true;
  if (scanned.dynamicPatterns.some((p) => (p.prefix && p.suffix ? name.startsWith(p.prefix) && name.endsWith(p.suffix) : p.prefix ? name.startsWith(p.prefix) : p.suffix ? name.endsWith(p.suffix) : false))) {
    return true;
  }
  return [...entry.compoundPeers].some((peer) => scanned.dynamicModifierBases.has(peer));
}

/** AST-backed CSS & TSX checks: custom properties, shorthand hazards, undefined classes, orphaned CSS. */
export function lintCssAst(appCss: Source[], designCss: Source[], tokens: Source, tsSources: Source[], options: AstLintOptions = {}): Violation[] {
  const parsed = parseCssSources(appCss, designCss, tokens);
  const scanned: ScannedTs = {
    varRefs: [],
    inlineDefinedVars: new Set(),
    classRefs: [],
    referencedClasses: new Set(),
    dynamicPatterns: [],
    dynamicModifierBases: new Set(),
  };
  const functions = new Map<string, FunctionIndex>();
  const fileIndices = tsSources.map((tsSource) => indexTsSource(tsSource, functions));
  for (const fileIndex of fileIndices) scanOneTsSource(fileIndex, functions, scanned);

  const definedVars = new Set([...parsed.definedVars, ...scanned.inlineDefinedVars]);
  const violations: Violation[] = [...parsed.shorthandViolations];

  for (const ref of [...parsed.varRefs, ...scanned.varRefs]) {
    if (!definedVars.has(ref.name)) {
      violations.push({ file: ref.file, line: ref.line, rule: `[css-var] undefined CSS custom property ${ref.name}`, declaration: `var(${ref.name})` });
    }
  }

  const allowedJsOnly = options.allowedJsOnlyClasses ?? new Set<string>();
  for (const ref of scanned.classRefs) {
    if (!parsed.allClasses.has(ref.name) && !allowedJsOnly.has(ref.name) && !ref.name.startsWith("react-flow__")) {
      violations.push({ file: ref.file, line: ref.line, rule: `[undefined-class] ${ref.via} "${ref.name}" is not defined in any CSS file`, declaration: `.${ref.name}` });
    }
  }

  const allowedUnref = options.allowedUnreferencedClasses ?? new Set<string>();
  for (const [name, entry] of parsed.appClasses) {
    if (!isClassReferenced(name, entry, scanned, allowedUnref)) {
      violations.push({ file: entry.file, line: entry.line, rule: `[orphaned-css] CSS class ".${name}" is never referenced in any TS/TSX file`, declaration: `.${name}` });
    }
  }
  return violations;
}
