import assert from "node:assert/strict";
import { compare, decide, evaluateComplete, parsePolicy } from "./engine.ts";
import {
  findWitness,
  symbolicDecide,
  symbolicDiff,
  verdictFromSearches,
} from "./symbolic.ts";

Deno.test("a solver timeout is inconclusive even when the other search produced a model", () => {
  for (const status of ["sat", "unsat", "unknown"] as const) {
    assert.equal(verdictFromSearches(status, "unknown"), "inconclusive");
    assert.equal(verdictFromSearches("unknown", status), "inconclusive");
  }
  assert.throws(() => verdictFromSearches("unsat", "unsat"), /no assignment/);
});

Deno.test("symbolic verdicts cover all 27 observations under a confirm rule", async () => {
  const policy = parsePolicy({
    fixed: { enabled: true },
    facts: ["card", "invited", "closed"],
    rules: [
      {
        id: "entry",
        effect: "allow",
        when: { all: ["enabled", { any: ["card", "invited"] }] },
      },
      { id: "closed", effect: "confirm", when: "closed" },
    ],
  });
  const marks = [false, true, null] as const;
  for (const card of marks) {
    for (const invited of marks) {
      for (const closed of marks) {
        const facts = { card, invited, closed };
        const expected =
          closed === true || (card === false && invited === false)
            ? "ask"
            : closed === false && (card === true || invited === true)
            ? "allow"
            : "ask_missing_evidence";
        const result = await symbolicDecide(policy, facts);
        assert.equal(result.verdict, expected, JSON.stringify(facts));
        for (const verdict of ["allow", "ask"] as const) {
          const search = result[verdict];
          assert.equal(
            search.status,
            expected === verdict || expected === "ask_missing_evidence"
              ? "sat"
              : "unsat",
          );
          if (search.status !== "sat") continue;
          assert.equal(search.witness.verdict, verdict);
          for (const [key, value] of Object.entries(facts)) {
            if (value !== null) assert.equal(search.witness.facts[key], value);
          }
          assert.deepEqual(
            search.witness,
            decide(policy, search.witness.facts).witnesses[0],
          );
        }
      }
    }
  }
});

Deno.test("symbolic diff returns both concrete changes beyond 32 varying facts", async () => {
  const facts = Array.from({ length: 41 }, (_, i) => "flag " + i);
  const member = { id: "pass", effect: "allow", when: facts[0] };
  const ticket = { id: "ticket", effect: "allow", when: facts[39] };
  const update = { ...ticket, when: { all: [facts[39], { not: facts[40] }] } };
  const policy = parsePolicy({ fixed: {}, facts, rules: [member, ticket] });
  const revised = parsePolicy({ ...policy, rules: [member, update] });
  const proposal = { op: "update", rule: update };
  assert.throws(() => compare(policy, proposal), /at most 8/);
  assert.throws(() => decide(policy, {}), /at most 8/);
  const result = await symbolicDiff(policy, proposal);
  for (
    const [change, hasPass] of [[result.decision_change, false], [
      result.reason_only_change,
      true,
    ]] as const
  ) {
    assert.equal(change.status, "sat");
    const { before, after } = change.witness;
    assert.equal(Object.keys(before.facts).length, 41);
    assert.equal(before.facts[facts[0]], hasPass);
    assert.equal(before.facts[facts[39]], true);
    assert.equal(before.facts[facts[40]], true);
    assert.deepEqual(before, evaluateComplete(policy, before.facts));
    assert.deepEqual(after, evaluateComplete(revised, before.facts));
    assert.equal(before.verdict, "allow");
    assert.equal(after.verdict, hasPass ? "allow" : "ask");
    assert.deepEqual(after.decisive_rules, hasPass ? ["pass"] : []);
  }
  const same = await symbolicDiff(policy, { op: "update", rule: ticket });
  assert.deepEqual(same.decision_change, { status: "unsat" });
  assert.deepEqual(same.reason_only_change, { status: "unsat" });
});

Deno.test("fixed values, empty policies and arbitrary JSON identifiers have exact concrete models", async () => {
  const odd = 'quoted")\n(assert false)\n;';
  const policy = parsePolicy({
    facts: ["__proto__", odd],
    fixed: { active: false },
    rules: [{
      id: odd,
      effect: "allow",
      when: { all: ["__proto__", odd, { not: "active" }] },
    }],
  });
  const result = await findWitness(policy, { all: ["__proto__", odd] });
  assert.equal(result.status, "sat");
  assert.deepEqual(result.witness.facts, {
    ["__proto__"]: true,
    [odd]: true,
    active: false,
  });
  assert.deepEqual(result.witness.decisive_rules, [odd]);
  assert.deepEqual(await findWitness(policy, { any: [] }), { status: "unsat" });
  await assert.rejects(
    () => symbolicDecide(policy, { active: true }),
    /contradicts/,
  );
  await assert.rejects(
    () => symbolicDecide(policy, { toString: true }),
    /unknown query/,
  );
  assert.throws(
    () => evaluateComplete(policy, { [odd]: true }),
    /complete assignment/,
  );
  const empty = parsePolicy({ fixed: {}, facts: [], rules: [] });
  const ask = await symbolicDecide(empty, {});
  assert.equal(ask.verdict, "ask");
  assert.equal(ask.ask.status, "sat");
  assert.deepEqual(ask.ask.witness.facts, {});
});
