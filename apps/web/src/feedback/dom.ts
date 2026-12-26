// DOM inspection helpers for the feedback element picker and safe return links.

export interface FeedbackElementRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FeedbackViewport {
  width: number;
  height: number;
}

export interface FeedbackElementDraft {
  selector: string;
  label: string;
  role: string;
  tag: string;
  text?: string;
  rect?: FeedbackElementRect;
}

export const FEEDBACK_TOGGLE_EVENT = "cairn:feedback-toggle";
export const FEEDBACK_UPDATED_EVENT = "cairn:feedback-updated";

export function toggleFeedbackWidget(): void {
  window.dispatchEvent(new CustomEvent(FEEDBACK_TOGGLE_EVENT));
}

export function notifyFeedbackUpdated(): void {
  window.dispatchEvent(new CustomEvent(FEEDBACK_UPDATED_EVENT));
}

function escapeIdent(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(value);
  }
  return value.replace(/([^\w-])/g, "\\$1");
}

function nthChildSegment(cur: Element): string {
  const tag = cur.tagName.toLowerCase();
  const parent = cur.parentElement;
  if (parent === null) {
    return tag;
  }
  const sameTag = Array.from(parent.children).filter((child) => child.tagName === cur.tagName);
  if (sameTag.length > 1) {
    const idx = sameTag.indexOf(cur) + 1;
    return `${tag}:nth-of-type(${String(idx)})`;
  }
  return tag;
}

/** Build a reasonably stable CSS selector for an element. */
export function cssPath(el: Element): string {
  const parts: string[] = [];
  let cur: Element | null = el;
  let depth = 0;
  while (cur !== null && cur.nodeType === 1 && cur !== document.body && cur !== document.documentElement && depth < 6) {
    const testId = cur.getAttribute("data-testid");
    if (testId !== null && testId.length > 0 && !testId.includes('"')) {
      parts.unshift(`[data-testid="${testId}"]`);
      break;
    }
    const id = cur.getAttribute("id");
    if (id !== null && id.length > 0 && !/^[0-9]/.test(id)) {
      parts.unshift(`#${escapeIdent(id)}`);
      break;
    }
    parts.unshift(nthChildSegment(cur));
    cur = cur.parentElement;
    depth += 1;
  }
  return parts.join(" > ") || el.tagName.toLowerCase();
}

export function roleOf(el: Element): string {
  const explicit = el.getAttribute("role");
  if (explicit !== null && explicit.length > 0) {
    return explicit;
  }
  const tag = el.tagName.toLowerCase();
  if (tag === "a" && el.hasAttribute("href")) {
    return "link";
  }
  if (tag === "button") {
    return "button";
  }
  if (tag === "input") {
    return `${el.getAttribute("type") ?? "text"} input`;
  }
  if (tag === "select") {
    return "select";
  }
  if (tag === "textarea") {
    return "textarea";
  }
  if (tag === "img") {
    return "image";
  }
  if (/^h[1-6]$/.test(tag)) {
    return "heading";
  }
  return tag;
}

export function textOf(el: Element): string {
  const aria = el.getAttribute("aria-label") ?? el.getAttribute("alt") ?? el.getAttribute("placeholder") ?? "";
  if (aria.trim().length > 0) {
    return aria.trim().slice(0, 120);
  }
  const raw = el.textContent.replace(/\s+/g, " ").trim();
  return raw.slice(0, 120);
}

export function describeElement(el: Element): FeedbackElementDraft {
  const role = roleOf(el);
  const text = textOf(el);
  const tag = el.tagName.toLowerCase();
  const rect = el.getBoundingClientRect();
  const shortText = text.length > 48 ? `${text.slice(0, 45)}...` : text;
  const label = shortText.length > 0 ? `${role} "${shortText}"` : `${role} <${tag}>`;
  return {
    selector: cssPath(el),
    label,
    role,
    tag,
    ...(text.length > 0 ? { text } : {}),
    rect: {
      x: Math.round(rect.x),
      y: Math.round(rect.y),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    },
  };
}

export function formatElementLabel(el: {
  selector: string;
  role?: string | null;
  tag?: string | null;
  text?: string | null;
}): string {
  const role = el.role ?? el.tag ?? "element";
  const text = (el.text ?? "").trim();
  if (text.length > 0) {
    const short = text.length > 48 ? `${text.slice(0, 45)}...` : text;
    return `${role} "${short}"`;
  }
  return el.tag != null ? `${role} <${el.tag}>` : el.selector;
}

export function shortHoverLabel(el: Element): string {
  const role = roleOf(el);
  const text = textOf(el);
  const shortText = text.length > 36 ? `${text.slice(0, 33)}...` : text;
  return shortText.length > 0 ? `${role} "${shortText}"` : `<${el.tagName.toLowerCase()}>`;
}

export function currentViewport(): FeedbackViewport {
  return { width: window.innerWidth, height: window.innerHeight };
}

/** Return a safe same-origin relative path, or null if unsafe. */
export function safeFeedbackLink(raw: string | undefined | null): string | null {
  if (raw === undefined || raw === null) {
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed, window.location.origin);
    if (parsed.origin === window.location.origin && (parsed.protocol === "http:" || parsed.protocol === "https:")) {
      return `${parsed.pathname}${parsed.search}${parsed.hash}`;
    }
  } catch {
    return null;
  }
  return null;
}

/** Format an ISO-8601 timestamp concisely in local time. */
export function formatFeedbackDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}
