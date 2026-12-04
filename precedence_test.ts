import assert from "node:assert/strict";
import { compare, decide, parsePolicy, type Rule } from "./engine.ts";

const hold: Rule = { id: "hold", effect: "confirm", when: "reserved" };
const pass: Rule = {
  id: "pass",
  effect: "allow",
  when: "pass",
  overrides: ["hold"],
};
const recall: Rule = {
  id: "recall",
  effect: "confirm",
  when: "recalled",
  overrides: ["pass"],
};
const catalog = {
  fixed: {},
  facts: ["pass", "reserved", "recalled"],
  rules: [hold, pass, recall],
};

Deno.test("an exception works only when effective, independent of row order", () => {
  for (const rules of [catalog.rules, [...catalog.rules].reverse()]) {
    const policy = parsePolicy({ ...catalog, rules });
    for (const recalled of [false, true]) {
      const result = decide(policy, { reserved: true, pass: true, recalled });
      assert.equal(result.verdict, recalled ? "ask" : "allow");
      assert.deepEqual(result.rules, recalled ? ["hold", "recall"] : ["pass"]);
      assert(result.witnesses[0].matching_rules.includes("hold"));
    }
    assert.equal(
      decide(policy, { reserved: true, pass: true }).verdict,
      "ask_missing_evidence",
    );
  }
});

Deno.test("reject invalid priorities before evaluating a policy or proposed edit", () => {
  for (
    const overrides of [["missing"], ["hold", "hold"], ["pass"], ["recall"]]
  ) {
    assert.throws(() =>
      parsePolicy({ ...catalog, rules: [hold, { ...pass, overrides }, recall] })
    );
  }
  const policy = parsePolicy(catalog);
  assert.throws(() =>
    compare(policy, { op: "update", rule: { ...hold, overrides: ["recall"] } })
  );
});
