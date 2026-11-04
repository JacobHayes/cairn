// A10: what a resource is, read once for every place that shows one (the guidance on a
// node, and the author's list of them).
import type { Schema } from "@cairn/client";

import { plainText } from "../ui/markdown.tsx";

/** The kinds of resource, as the schema names their content. */
export type ResourceType = "tip" | "template" | "example" | "reference" | "message_draft";

/** A resource's type. */
export function typeOf(resource: Schema<"Resource">): ResourceType {
  return resource.tip !== undefined ? "tip" : resource.message_draft !== undefined ? "message_draft" : resource.template !== undefined ? "template" : resource.example !== undefined ? "example" : "reference";
}

/** A link resource's address; undefined for a tip or a message draft. */
export function addressOf(resource: Schema<"Resource">): string | undefined {
  const type = typeOf(resource);
  return type === "tip" || type === "message_draft" ? undefined : resource[type];
}

/** What a person calls a resource: its title, else its address, else the start of its text, else its kind; never its key. */
export function nameOf(resource: Schema<"Resource">): string {
  const type = typeOf(resource);
  const title = resource.title?.trim();
  if (title !== undefined && title !== "") {
    return title;
  }
  const text = addressOf(resource) ?? (type === "tip" ? plainText(resource.tip ?? "", { firstParagraph: true }).slice(0, 60) : "");
  return text === "" ? type.replace("_", " ") : text;
}
