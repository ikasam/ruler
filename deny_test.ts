import assert from "node:assert/strict";
import { replay } from "./cli.ts";
import { compare, decide, evaluateComplete, parsePolicy } from "./engine.ts";
import { findOverlaps } from "./overlaps.ts";
import { symbolicDecide, symbolicDiff } from "./symbolic.ts";

const policy = parsePolicy({
  facts: ["pass", "booking", "closed"],
  fixed: {},
  rules: [
    { id: "has-pass", effect: "allow", when: "pass" },
    { id: "check-booking", effect: "confirm", when: "booking" },
    { id: "closed-gallery", effect: "deny", when: "closed" },
  ],
});

// The gallery operator's table goes in binary order (pass, booking, closed).
const expected = [
  "ask",
  "deny",
  "ask",
  "deny",
  "allow",
  "deny",
  "ask",
  "deny",
] as const;
const table = expected.map((verdict, i) => ({
  verdict,
  facts: {
    pass: Boolean(i & 4),
    booking: Boolean(i & 2),
    closed: Boolean(i & 1),
  },
}));

Deno.test("exhaustive and symbolic queries reproduce all 27 observations including prohibitions", async () => {
  const marks = [false, true, null] as const;
  for (const pass of marks) {
    for (const booking of marks) {
      for (const closed of marks) {
        const evidence = { pass, booking, closed };
        const completions = table.filter(({ facts }) =>
          (pass === null || pass === facts.pass) &&
          (booking === null || booking === facts.booking) &&
          (closed === null || closed === facts.closed)
        );
        const possible = new Set(completions.map((c) => c.verdict));
        const verdict = possible.size === 1
          ? completions[0].verdict
          : "ask_missing_evidence";
        const concrete = decide(policy, evidence);
        const symbolic = await symbolicDecide(policy, evidence);
        assert.equal(concrete.verdict, verdict);
        assert.equal(symbolic.verdict, verdict);
        assert.deepEqual(
          new Set(concrete.witnesses.map((w) => w.verdict)),
          possible,
        );
        for (const outcome of ["allow", "ask", "deny"] as const) {
          const result = symbolic[outcome];
          assert.equal(result.status, possible.has(outcome) ? "sat" : "unsat");
          if (result.status === "sat") {
            assert.deepEqual(
              result.witness,
              evaluateComplete(policy, result.witness.facts),
            );
            assert.equal(result.witness.verdict, outcome);
          }
        }
        if (concrete.sufficient_for_allow !== null) {
          const sufficient = completions.filter(({ facts }) =>
            Object.entries(concrete.sufficient_for_allow!).every(([k, v]) =>
              facts[k as keyof typeof facts] === v
            )
          );
          assert(
            sufficient.length && sufficient.every((c) => c.verdict === "allow"),
          );
        } else assert(!possible.has("allow"));
      }
    }
  }
});

Deno.test("a matched prohibition survives permission, confirmation, and reordering", () => {
  const evidence = { pass: true, booking: true, closed: true };
  for (const rules of [policy.rules, [...policy.rules].reverse()]) {
    const witness = evaluateComplete(
      parsePolicy({ ...policy, rules }),
      evidence,
    );
    assert.equal(witness.verdict, "deny");
    assert.deepEqual(witness.matching_rules, [
      "check-booking",
      "closed-gallery",
      "has-pass",
    ]);
    assert.deepEqual(witness.decisive_rules, ["closed-gallery"]);
  }
  for (const effect of ["allow", "confirm", "deny"]) {
    assert.throws(() =>
      parsePolicy({
        ...policy,
        rules: [...policy.rules, {
          id: "exception",
          effect,
          when: true,
          overrides: ["closed-gallery"],
        }],
      })
    );
  }
  const testCase = {
    id: "visit",
    evidence: "The gallery is closed.",
    recorded: evidence,
    corrected: {},
  };
  for (const action of ["allow", "ask", "deny"]) {
    assert.equal(
      replay(policy, [{ ...testCase, expected: action }])[0].agrees,
      action === "deny",
    );
  }
});

Deno.test("both diffs distinguish ask from deny, including a reason-only deny", async () => {
  const base = parsePolicy({
    fixed: {},
    facts: ["closed", "repairs"],
    rules: [
      { id: "gallery-closed", effect: "deny", when: "closed" },
    ],
  });
  const change = {
    op: "add",
    rule: { id: "under-repair", effect: "deny", when: "repairs" },
  };
  const full = compare(base, change);
  assert(
    full.transitions.some(({ from, to }) => from === "ask" && to === "deny"),
  );
  assert(
    full.reason_changes.some(({ from, to }) =>
      from === "deny" && to === "deny"
    ),
  );
  const symbolic = await symbolicDiff(base, change);
  assert.equal(symbolic.decision_change.status, "sat");
  assert.equal(symbolic.reason_only_change.status, "sat");
  const { before, after } = symbolic.decision_change.witness;
  assert.equal(before.verdict, "ask");
  assert.equal(after.verdict, "deny");
  assert.deepEqual(symbolic.reason_only_change.witness.before.decisive_rules, [
    "gallery-closed",
  ]);
  assert.deepEqual(symbolic.reason_only_change.witness.after.decisive_rules, [
    "gallery-closed",
    "under-repair",
  ]);
});

Deno.test("overlaps reports the matched permit even when an explicit edge suppresses it", async () => {
  const rules = policy.rules.map((r) =>
    r.effect === "deny" ? { ...r, overrides: ["has-pass"] } : r
  );
  const catalog = parsePolicy({ ...policy, rules });
  const result = await findOverlaps(catalog, {
    pass: true,
    booking: true,
    closed: true,
  });
  assert.equal(result.pairs, 3);
  assert.equal(result.disjoint, 1);
  assert.equal(result.inconclusive.length, 0);
  assert.equal(result.overlaps.length, 2);
  for (const pair of result.overlaps) {
    assert.equal(pair.deny, "closed-gallery");
    assert.equal(pair.witness.verdict, "deny");
    assert.deepEqual(pair.witness.decisive_rules, ["closed-gallery"]);
  }
});
