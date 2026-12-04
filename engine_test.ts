import assert from "node:assert/strict";
import { compare, decide, parsePolicy, type Rule } from "./engine.ts";

const harvest: Rule = { id: "harvest", effect: "allow", when: "ripe" };
const base = parsePolicy({
  fixed: { orchard: true },
  facts: ["ripe", "wet"],
  rules: [harvest],
});
const delay: Rule = { id: "delay", effect: "confirm", when: "wet" };

Deno.test("missing evidence has a possible allow, an observed failure has none", () => {
  const missing = decide(base, { ripe: null });
  assert.equal(missing.verdict, "ask_missing_evidence");
  assert.deepEqual(missing.input_facts, {
    orchard: true,
    ripe: null,
    wet: null,
  });
  assert.equal(missing.supporting_facts, null);
  assert.deepEqual(missing.sufficient_for_allow, { ripe: true });
  assert.deepEqual(missing, decide(base, {}));
  assert.equal(missing.compatible_completions, 4);
  assert.deepEqual(missing.witnesses.map((w) => w.verdict), ["allow", "ask"]);
  const failed = decide(base, { ripe: false });
  assert.equal(failed.verdict, "ask");
  assert.deepEqual(failed.supporting_facts, { ripe: false });
  assert.equal(failed.sufficient_for_allow, null);
  assert.equal(failed.witnesses[0].facts.orchard, true);
  assert.deepEqual(decide(base, { ripe: true }).sufficient_for_allow, {});
  assert.deepEqual(
    decide(base, { orchard: true, ripe: true, wet: true }).supporting_facts,
    { ripe: true },
  );
});

Deno.test("a matching confirm overrides allow, in either rule order", () => {
  for (const rules of [[harvest, delay], [delay, harvest]]) {
    const policy = parsePolicy({ ...base, rules });
    const wet = decide(policy, { ripe: true, wet: true });
    assert.equal(wet.verdict, "ask");
    assert.deepEqual(wet.witnesses[0].matching_rules, ["delay", "harvest"]);
    assert.deepEqual(wet.rules, ["delay"]);
    const unknown = decide(policy, { ripe: true });
    assert.deepEqual(unknown.sufficient_for_allow, { wet: false });
    assert.equal(decide(policy, { ripe: true, wet: false }).verdict, "allow");
  }
});

Deno.test("a query can be settled across completions without a single always-matching rule", () => {
  const policy = parsePolicy({
    ...base,
    rules: [harvest, { id: "early", effect: "allow", when: { not: "ripe" } }],
  });
  const result = decide(policy, {});
  assert.equal(result.verdict, "allow");
  assert.deepEqual(result.supporting_facts, {});
  assert.deepEqual(result.sufficient_for_allow, {});
  assert.deepEqual(result.rules, ["early", "harvest"]);
});

Deno.test("add reports changed verdicts with witnesses that satisfy an independent truth table", () => {
  const diff = compare(base, { op: "add", rule: delay });
  assert.equal(diff.assignments, 9);
  assert.equal(diff.verdict_changed, 3);
  assert.equal(diff.reason_only_changed + diff.unchanged, 6);
  assert.equal(diff.transitions.reduce((sum, t) => sum + t.count, 0), 3);
  for (const { example } of diff.transitions) {
    const { before, after } = example.distinguishing_completion;
    assert.deepEqual(before.facts, after.facts);
    for (const [key, value] of Object.entries(example.facts)) {
      if (value !== null) assert.equal(before.facts[key], value);
    }
    assert.equal(before.verdict, before.facts.ripe ? "allow" : "ask");
    assert.equal(
      after.verdict,
      before.facts.ripe && !before.facts.wet ? "allow" : "ask",
    );
    assert.notEqual(before.verdict, after.verdict);
  }
  assert.equal(decide(base, { ripe: true, wet: true }).verdict, "allow");
});

Deno.test("separates changed reasons, changed verdicts and equivalent updates", () => {
  const same = compare(base, {
    op: "update",
    rule: { ...harvest, when: { all: ["ripe", "orchard"] } },
  });
  assert.equal(same.unchanged, 9);
  const duplicateEffect = compare(base, {
    op: "add",
    rule: { ...harvest, id: "second" },
  });
  assert.equal(duplicateEffect.verdict_changed, 0);
  assert.equal(duplicateEffect.reason_only_changed, 6);
  for (const entry of duplicateEffect.reason_changes) {
    const example = entry.example.distinguishing_completion;
    assert.equal(example.before.verdict, example.after.verdict);
    assert.notDeepEqual(
      example.before.decisive_rules,
      example.after.decisive_rules,
    );
  }
  const reverse = compare(base, {
    op: "update",
    rule: { ...harvest, when: { not: "ripe" } },
  });
  assert.equal(reverse.verdict_changed, 6);
  assert.equal(reverse.reason_only_changed, 3);
});

Deno.test("validates policies, proposals and queried facts at the public boundary", () => {
  const invalid = [
    { ...base, facts: ["ripe", "ripe"] },
    { ...base, facts: ["orchard"] },
    { ...base, facts: Array.from({ length: 9 }, (_, i) => String(i)) },
    { ...base, rules: [harvest, harvest] },
    { ...base, rules: [{ ...harvest, when: { any: ["foreign"] } }] },
    { ...base, rules: [{ ...harvest, when: { any: [], all: [] } }] },
    { ...base, fixed: { orchard: 1 } },
    { ...base, rules: [{ ...harvest, weight: 1 }] },
    { ...base, extra: true },
  ];
  for (const raw of invalid) assert.throws(() => parsePolicy(raw));
  assert.throws(() => compare(base, { op: "add", rule: harvest }));
  assert.throws(() => compare(base, { op: "update", rule: delay }));
  assert.throws(() => compare(base, { op: "remove", rule: harvest }));
  assert.throws(() => decide(base, { orchard: false }));
  assert.throws(() => decide(base, { foreign: null }));
  assert.throws(() => decide(base, JSON.parse('{"ripe":42}')));
});
