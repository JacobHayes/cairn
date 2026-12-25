// The hand-written loader (ARCHITECTURE, Repository layout: web/wasm): instantiates the
// module wasm-bindgen generated from crates/wasm and types its JSON-in, JSON-out calls.
// Answers are kept as the module's text where a caller may compare or forward them (the
// derive, a projection) and parsed where it reads them.
import init, {
  Derivation,
  RouteDerivation,
  apply,
  applyRoute,
  conditionProblem,
  nodeFormProblems,
  valueProblems,
  draftStored,
  draftWritten,
  preview,
  readRouteFile,
  insertionPlan,
  patchReads,
  removalPlan,
  routeFileText,
} from "../generated/cairn_wasm.js";

import type { Schema } from "@cairn/client";

import {
  hosted,
  parsed,
  stoppedBy,
  type AppliedLocally,
  type ApplyRequest,
  type DerivationKey,
  type Derived,
  type DraftRequest,
  type NodeFormValues,
  type PatchReads,
  type PatchReadsInput,
  type PreviewAnswer,
  type PreviewRequest,
  type ValueCheck,
  type ProjectionAnswer,
  type ProjectionRequest,
  type RouteApplyRequest,
  type RouteDeriveRequest,
} from "./types.ts";

/** The compiled module: compiled once per page, then instantiated by the page and posted to the derive worker. */
export type WasmModule = WebAssembly.Module;

/** The module's linear memory, for its size: it only grows, so it is the peak so far. */
let memory: WebAssembly.Memory | undefined;

/**
 * Compiles the module at `wasm` (where the build put `cairn_wasm_bg.wasm`; the generated
 * bindings never guess it), or from its bytes. The one compile of a boot: every realm that
 * needs an instance takes this module (`loadEngine`).
 */
export function compileEngine(wasm: URL | string | BufferSource): Promise<WasmModule> {
  return wasm instanceof URL || typeof wasm === "string" ? WebAssembly.compileStreaming(fetch(wasm)) : WebAssembly.compile(wasm);
}

/** Instantiates the compiled `module` in this realm (a page or a worker), once. */
export async function loadEngine(module: WasmModule): Promise<Engine> {
  if (memory === undefined) {
    const output = await init({ module_or_path: module });
    memory = output.memory;
  }
  return new Engine();
}

/** A domain document derived once (D3), with every projection over it. */
export class DerivedDocument {
  readonly #derivation: Derivation;
  readonly key: DerivationKey;

  constructor(derivation: Derivation) {
    this.#derivation = derivation;
    this.key = parsed<DerivationKey>(hosted(() => derivation.key()));
  }

  /** Every derived value, as the module wrote it (the server's bytes). */
  derivedText(): string {
    return hosted(() => this.#derivation.derived());
  }

  /** Every derived value. */
  derived(): Derived {
    return parsed<Derived>(this.derivedText());
  }

  /** One projection, as the module wrote it. */
  projectText(request: ProjectionRequest): string {
    return hosted(() => this.#derivation.project(JSON.stringify(request)));
  }

  /** One projection. */
  project<R extends ProjectionRequest>(request: R): ProjectionAnswer<R> {
    return parsed<ProjectionAnswer<R>>(this.projectText(request));
  }

  /** A10, G3: a node's message draft rendered with journey context, as the module wrote it. */
  renderDraftText(request: DraftRequest): string {
    return hosted(() => this.#derivation.renderDraft(JSON.stringify(request)));
  }

  /** Releases the derivation's memory in the module, unless the module trapped. */
  free(): void {
    if (stoppedBy()?.error !== "aborted") {
      this.#derivation.free();
    }
  }
}

/** A route's graph derived once as a journey in which nothing has happened (C2, C7, C13), with every projection over it. */
export class DerivedRoute {
  readonly #derivation: RouteDerivation;

  constructor(derivation: RouteDerivation) {
    this.#derivation = derivation;
  }

  /** Every derived value of the route's day-0 derivation, as the module wrote it. */
  derivedText(): string {
    return hosted(() => this.#derivation.derived());
  }

  /** Every derived value of the route's day-0 derivation. */
  derived(): Derived {
    return parsed<Derived>(this.derivedText());
  }

  /** One projection, as the module wrote it. */
  projectText(request: ProjectionRequest): string {
    return hosted(() => this.#derivation.project(JSON.stringify(request)));
  }

  /** C13: the graph's earliest days from its start, as the module wrote it. */
  scheduleText(): string {
    return hosted(() => this.#derivation.schedule());
  }

  /** Releases the derivation's memory in the module, unless the module trapped. */
  free(): void {
    if (stoppedBy()?.error !== "aborted") {
      this.#derivation.free();
    }
  }
}

/** The engine's calls for every host. */
export class Engine {
  /** Derives a route's graph. */
  deriveRoute(request: RouteDeriveRequest): DerivedRoute {
    return new DerivedRoute(hosted(() => new RouteDerivation(JSON.stringify(request))));
  }

  /** Reads and derives a domain document's JSON text. */
  derive(documentText: string): DerivedDocument {
    return new DerivedDocument(hosted(() => new Derivation(documentText)));
  }

  /** Applies a draft patch to the document's journey locally, as the module wrote it. */
  applyText(documentText: string, request: ApplyRequest): string {
    return hosted(() => apply(documentText, JSON.stringify(request)));
  }

  /** Applies a draft patch to the document's journey locally, committing nothing. */
  apply(documentText: string, request: ApplyRequest): AppliedLocally {
    return parsed<AppliedLocally>(this.applyText(documentText, request));
  }

  /** Applies a draft patch to a route locally, committing nothing (A12: a route authored by hand): it returns when the patch is accepted and throws the engine's rejection. */
  applyRoute(request: RouteApplyRequest): void {
    hosted(() => { applyRoute(JSON.stringify(request)); });
  }

  /** Previews a proposal against the document's journey (C14), as the module wrote it. */
  previewText(documentText: string, request: PreviewRequest): string {
    return hosted(() => preview(documentText, JSON.stringify(request)));
  }

  /** Previews a proposal against the document's journey (C14): the preview and the destination after. */
  preview(documentText: string, request: PreviewRequest): PreviewAnswer {
    return parsed<PreviewAnswer>(this.previewText(documentText, request));
  }

  /** A5: what keeps `clause` from being a condition, as the module wrote it (`null` when nothing does). */
  conditionProblemText(clause: Schema<"ConditionResolved">): string {
    return hosted(() => conditionProblem(JSON.stringify(clause)));
  }

  /** A1a, A4, A9, G5: the problems with a node form's values, as the module wrote them (a list; empty when all can be sent). */
  nodeFormProblemsText(values: NodeFormValues): string {
    return hosted(() => nodeFormProblems(JSON.stringify(values)));
  }

  /** A1a, A6, A7, E6: the problems with a form's loose values, as the module wrote them (a list; empty when all can be sent). */
  valueProblemsText(checks: ValueCheck[]): string {
    return hosted(() => valueProblems(JSON.stringify(checks)));
  }

  /** A18: what removing `target` from `graph` takes and leaves dangling, as the module wrote it (`null` when a node asked for is not there). */
  removalPlanText(graph: Schema<"Graph">, target: Schema<"RemovalTarget">): string {
    return hosted(() => removalPlan(JSON.stringify(graph), JSON.stringify(target)));
  }

  /** B13, C19: where the roles and kinds of `route` land when inserted into `host`, which nodes are left out and which roots are placed, as the module wrote it. */
  insertionPlanText(host: Schema<"Graph">, route: Schema<"Graph">, ask: Schema<"InsertionAsk">): string {
    return hosted(() => insertionPlan(JSON.stringify(host), JSON.stringify(route), JSON.stringify(ask)));
  }

  /** A21: the route headers and published versions a patch still needs loaded, as the module wrote it. */
  patchReadsText(records: PatchReadsInput, patch: Schema<"Patch">): string {
    return hosted(() => patchReads(JSON.stringify(records), JSON.stringify(patch)));
  }

  /** A21: the route headers and published versions a patch still needs loaded. */
  patchReads(records: PatchReadsInput, patch: Schema<"Patch">): PatchReads {
    return parsed<PatchReads>(this.patchReadsText(records, patch));
  }

  /** A10: a stored message draft as an author reads it, as the module wrote it (a JSON string). */
  draftWrittenText(graph: Schema<"Graph">, stored: string): string {
    return hosted(() => draftWritten(JSON.stringify(graph), stored));
  }

  /** A10: a written message draft stored with keys, or why it cannot be, as the module wrote it. */
  draftStoredText(graph: Schema<"Graph">, written: string): string {
    return hosted(() => draftStored(JSON.stringify(graph), written));
  }

  /** A13: a route file's text (YAML or JSON) as the file document the API's import takes, as the module wrote it. */
  readRouteFileText(text: string): string {
    return hosted(() => readRouteFile(text));
  }

  /** A13: the file document as the canonical YAML a route file is kept in on disk. */
  routeFileText(file: Schema<"RouteFile">): string {
    return hosted(() => routeFileText(JSON.stringify(file)));
  }

  /** The module's linear memory in bytes: the peak so far, since it never shrinks. */
  memoryBytes(): number {
    return memory?.buffer.byteLength ?? 0;
  }
}
