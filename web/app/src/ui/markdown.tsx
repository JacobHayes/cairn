// Markdown as people write it in descriptions, notes, tips, and prompts (G1, A10), rendered
// to React elements via marked's CommonMark/GFM lexer, never to HTML text, so nothing a note
// says can run in the page: raw HTML stays text, no image loads, and a link becomes an anchor
// only for http(s) and mail addresses. `plainText` is the same reading as words, for a hover
// or a cell.
import { marked, type Token, type Tokens } from "marked";
import { Fragment, type ReactNode } from "react";

/**
 * How deep lists nest: a list indented further than this reads as the deepest level. Notes
 * are short; three levels hold any outline written in one, and a bound keeps a hostile
 * indent from building a tower of elements.
 */
export const MARKDOWN_NESTING_DEPTH_MAX = 3;

const SAFE_SCHEME = /^(https?:|mailto:)/i;
const ANY_SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const HOST = /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.([a-z]{2,})(?::\d+)?$/i;
const FILE_EXT = /^(?:yaml|yml|json|toml|rs|ts|tsx|js|jsx|mjs|cjs|md|txt|sql|css|html|xml|csv|png|jpg|jpeg|gif|webp|svg|pdf|zip|tar|gz|log|lock|sh|py|go)$/i;

/** Whether `address` may be placed on an anchor: http, https, or mailto, never a script or a page-relative path. */
export function safeHref(address: string): boolean {
  const trimmed = address.trim();
  if (trimmed === "" || /\s/.test(trimmed)) {
    return false;
  }
  return SAFE_SCHEME.test(trimmed);
}

/** The href to put on an anchor: a safe address as written, or `https://` before a scheme-less host like `example.org/x`. */
function hrefOf(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (trimmed === "" || /\s/.test(trimmed)) {
    return undefined;
  }
  if (SAFE_SCHEME.test(trimmed)) {
    return trimmed;
  }
  if (ANY_SCHEME.test(trimmed) || trimmed.startsWith("/") || trimmed.startsWith("#")) {
    return undefined;
  }
  const host = trimmed.split(/[/?#]/, 1)[0] ?? "";
  const match = HOST.exec(host);
  if (match === null || FILE_EXT.test(match[1] ?? "")) {
    return undefined;
  }
  return `https://${trimmed}`;
}

/** Unescapes HTML entities that marked decodes in text tokens? Marked leaves raw text in `text` for most tokens, except `escape`. */
function anchor(href: string, label: ReactNode, key: number): ReactNode {
  return (
    <a key={key} href={href} target="_blank" rel="noopener noreferrer">
      {label}
    </a>
  );
}

function renderInline(tokens: readonly Token[] | undefined, fallback = ""): ReactNode[] {
  if (tokens === undefined || tokens.length === 0) {
    return fallback === "" ? [] : [fallback.replaceAll("\n", " ")];
  }
  return tokens.map((token, index): ReactNode => {
    switch (token.type) {
      case "text": {
        const text = token as Tokens.Text;
        if (text.tokens !== undefined && text.tokens.length > 0) {
          return <Fragment key={index}>{renderInline(text.tokens)}</Fragment>;
        }
        return text.text.replaceAll("\n", " ");
      }
      case "escape":
        return (token as Tokens.Escape).text;
      case "codespan":
        return <code key={index}>{(token as Tokens.Codespan).text}</code>;
      case "strong":
        return <strong key={index}>{renderInline((token as Tokens.Strong).tokens, (token as Tokens.Strong).text)}</strong>;
      case "em":
        return <em key={index}>{renderInline((token as Tokens.Em).tokens, (token as Tokens.Em).text)}</em>;
      case "del":
        return <del key={index}>{renderInline((token as Tokens.Del).tokens, (token as Tokens.Del).text)}</del>;
      case "br":
        return " ";
      case "link": {
        const link = token as Tokens.Link;
        // GFM autolinks bare `www.` as `http://www.` and can swallow a trailing unbalanced `]`.
        const isAuto = link.raw === link.text;
        let rawHref = isAuto && link.raw.startsWith("www.") ? `https://${link.raw}` : link.href;
        let trail = "";
        if (isAuto && rawHref.endsWith("]") && !rawHref.includes("[")) {
          rawHref = rawHref.slice(0, -1);
          trail = "]";
        }
        const href = hrefOf(rawHref);
        const label = trail !== "" ? link.text.slice(0, -1) : renderInline(link.tokens, link.text);
        const node = href === undefined ? <Fragment key={index}>{label}</Fragment> : anchor(href, label, index);
        return trail === "" ? node : <Fragment key={index}>{node}{trail}</Fragment>;
      }
      case "image": {
        const image = token as Tokens.Image;
        const href = hrefOf(image.href);
        const label = image.text !== "" ? image.text : image.href;
        return href === undefined ? label : anchor(href, label, index);
      }
      case "html":
        return (token as Tokens.HTML).raw;
      default:
        return "raw" in token && typeof token.raw === "string" ? token.raw : null;
    }
  });
}

function renderListItem(item: Tokens.ListItem, depth: number, key: number): ReactNode {
  const children: ReactNode[] = [];
  for (let i = 0; i < item.tokens.length; i += 1) {
    const token = item.tokens[i];
    if (token === undefined) {
      continue;
    }
    if (token.type === "text") {
      const text = token as Tokens.Text;
      children.push(<Fragment key={i}>{renderInline(text.tokens, text.text)}</Fragment>);
    } else if (token.type === "paragraph" && i === 0) {
      const para = token as Tokens.Paragraph;
      children.push(<Fragment key={i}>{renderInline(para.tokens, para.text)}</Fragment>);
    } else if (token.type === "list") {
      if (depth + 1 < MARKDOWN_NESTING_DEPTH_MAX) {
        children.push(renderList(token as Tokens.List, depth + 1, i));
      } else {
        // Flatten items beyond the nesting cap into the deepest allowed list's item.
        for (const [j, sub] of (token as Tokens.List).items.entries()) {
          children.push(<p key={`${String(i)}-${String(j)}`}>{renderInline(sub.tokens, sub.text)}</p>);
        }
      }
    } else {
      children.push(renderBlock(token, depth, i));
    }
  }
  return <li key={key}>{children}</li>;
}

function renderList(list: Tokens.List, depth: number, key: number): ReactNode {
  const items = list.items.map((item, i) => renderListItem(item, depth, i));
  if (list.ordered) {
    const start = typeof list.start === "number" && list.start !== 1 ? list.start : undefined;
    return <ol key={key} start={start}>{items}</ol>;
  }
  return <ul key={key}>{items}</ul>;
}

function renderBlock(token: Token, depth: number, key: number): ReactNode {
  switch (token.type) {
    case "space":
      return null;
    case "heading": {
      const heading = token as Tokens.Heading;
      return <p key={key} className="markdown-heading"><strong>{renderInline(heading.tokens, heading.text)}</strong></p>;
    }
    case "code":
      return <pre key={key}><code>{(token as Tokens.Code).text}</code></pre>;
    case "blockquote": {
      const quote = token as Tokens.Blockquote;
      const inner = quote.tokens.length === 1 && quote.tokens[0]?.type === "paragraph"
        ? renderInline((quote.tokens[0] as Tokens.Paragraph).tokens, (quote.tokens[0] as Tokens.Paragraph).text)
        : renderBlocks(quote.tokens, depth);
      return <blockquote key={key}>{inner}</blockquote>;
    }
    case "list":
      return renderList(token as Tokens.List, depth, key);
    case "paragraph": {
      const para = token as Tokens.Paragraph;
      return <p key={key}>{renderInline(para.tokens, para.text)}</p>;
    }
    case "hr":
      return <hr key={key} />;
    case "html":
      return <p key={key}>{(token as Tokens.HTML).raw.trim()}</p>;
    default:
      return "raw" in token && typeof token.raw === "string" ? <p key={key}>{token.raw.trim()}</p> : null;
  }
}

function renderBlocks(tokens: readonly Token[], depth = 0): ReactNode[] {
  return tokens.map((token, i) => renderBlock(token, depth, i));
}

function plainInline(tokens: readonly Token[] | undefined, fallback = ""): string {
  if (tokens === undefined || tokens.length === 0) {
    return fallback.replaceAll("\n", " ");
  }
  return tokens
    .map((token): string => {
      switch (token.type) {
        case "text": {
          const text = token as Tokens.Text;
          return text.tokens !== undefined && text.tokens.length > 0 ? plainInline(text.tokens) : text.text.replaceAll("\n", " ");
        }
        case "escape":
          return (token as Tokens.Escape).text;
        case "codespan":
          return (token as Tokens.Codespan).text;
        case "strong":
        case "em":
        case "del":
          return plainInline((token as Tokens.Strong).tokens, (token as Tokens.Strong).text);
        case "br":
          return " ";
        case "link": {
          const link = token as Tokens.Link;
          return plainInline(link.tokens, link.text);
        }
        case "image": {
          const image = token as Tokens.Image;
          return image.text !== "" ? image.text : image.href;
        }
        case "html":
          return (token as Tokens.HTML).raw;
        default:
          return "raw" in token && typeof token.raw === "string" ? token.raw : "";
      }
    })
    .join("");
}

function plainBlocks(tokens: readonly Token[]): string[] {
  const parts: string[] = [];
  for (const token of tokens) {
    switch (token.type) {
      case "space":
      case "hr":
        break;
      case "heading": {
        const heading = token as Tokens.Heading;
        parts.push(plainInline(heading.tokens, heading.text));
        break;
      }
      case "code":
        parts.push((token as Tokens.Code).text);
        break;
      case "blockquote":
        parts.push(...plainBlocks((token as Tokens.Blockquote).tokens));
        break;
      case "list":
        for (const item of (token as Tokens.List).items) {
          for (const sub of item.tokens) {
            if (sub.type === "text") {
              const text = sub as Tokens.Text;
              parts.push(plainInline(text.tokens, text.text));
            } else {
              parts.push(...plainBlocks([sub]));
            }
          }
        }
        break;
      case "paragraph": {
        const para = token as Tokens.Paragraph;
        parts.push(plainInline(para.tokens, para.text));
        break;
      }
      case "html":
        parts.push((token as Tokens.HTML).raw.trim());
        break;
      default:
        if ("raw" in token && typeof token.raw === "string" && token.raw.trim() !== "") {
          parts.push(token.raw.trim());
        }
    }
  }
  return parts;
}

function lex(text: string): Token[] {
  return marked.lexer(text, { gfm: true, breaks: false });
}

/** Markdown stripped to its words, with each block on its own line: for hovers and table cells. */
export function plainText(text: string, options?: { firstParagraph?: boolean }): string {
  const tokens = lex(text);
  if (options?.firstParagraph === true) {
    const first = tokens.find((token) => token.type !== "space" && token.type !== "hr");
    return first === undefined ? "" : plainBlocks([first]).join(" ").replaceAll(/\s+/g, " ").trim();
  }
  return plainBlocks(tokens).join("\n");
}

/** Renders `text` as the markdown subset, in a `.markdown` block. */
export function Markdown({ text, className, "data-testid": testId }: { text: string; className?: string; "data-testid"?: string }) {
  return (
    <div className={className === undefined ? "markdown" : `markdown ${className}`} data-testid={testId}>
      {renderBlocks(lex(text))}
    </div>
  );
}
