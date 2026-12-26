// B3, E6, E8: an identity answer picks existing identities or names a new one, made in the same patch
// as the answer that names it, scoped to the journey by default or shared when requested.
import { describe, expect, it } from "vitest";

import { answerMutations } from "./AnswerEditor.tsx";

const key = () => "who_new";
const local = { journey: "j_vendor", share: false };
const shared = { journey: "j_vendor", share: true };

describe("an identity answer with a new identity (B3, E8)", () => {
  it("writes journey on create_identity when share is false and omits it when share is true", () => {
    expect(answerMutations("n_who", { identity: "" }, " Ann ", "", local, key)).toEqual([
      { op: "create_identity", identity: { key: "who_new", name: "Ann", journey: "j_vendor" } },
      { op: "answer", decision: "n_who", value: { identity: "who_new" } },
    ]);
    expect(answerMutations("n_who", { identity: "" }, " Ann ", "", shared, key)).toEqual([
      { op: "create_identity", identity: { key: "who_new", name: "Ann" } },
      { op: "answer", decision: "n_who", value: { identity: "who_new" } },
    ]);
    expect(answerMutations("n_who", { identity_list: ["who_a"] }, "Ann", "", local, key)).toEqual([
      { op: "create_identity", identity: { key: "who_new", name: "Ann", journey: "j_vendor" } },
      { op: "answer", decision: "n_who", value: { identity_list: ["who_a", "who_new"] } },
    ]);
  });

  it("answers alone when no new identity is named, or the answer is not an identity", () => {
    expect(answerMutations("n_who", { identity: "who_a" }, "  ", "", local, key)).toEqual([{ op: "answer", decision: "n_who", value: { identity: "who_a" } }]);
    expect(answerMutations("n_ok", { boolean: true }, "Ann", "", local, key)).toEqual([{ op: "answer", decision: "n_ok", value: { boolean: true } }]);
  });
});

describe("an answer's rationale (B2)", () => {
  it("rides on the answer, also one that names a new identity, trimmed, and is left off when blank so a revision gives none", () => {
    expect(answerMutations("n_ok", { boolean: true }, "", "- cheaper\n- [quote](https://example.org)\n", local, key)).toEqual([
      { op: "answer", decision: "n_ok", value: { boolean: true }, rationale: "- cheaper\n- [quote](https://example.org)" },
    ]);
    expect(answerMutations("n_ok", { boolean: false }, "", " \n ", local, key)).toEqual([{ op: "answer", decision: "n_ok", value: { boolean: false } }]);
    expect(answerMutations("n_who", { identity: "" }, "Ann", "Knows the system", local, key)[1]).toEqual({ op: "answer", decision: "n_who", value: { identity: "who_new" }, rationale: "Knows the system" });
  });
});
