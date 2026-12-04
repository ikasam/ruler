import assert from "node:assert/strict";
import { run } from "./cli.ts";
import { decide, parsePolicy, type Rule } from "./engine.ts";

// A member or an invited guest may enter. The proposal requires a guest escort.
const membership: Rule = { id: "membership", effect: "allow", when: "member" };
const invitation: Rule = { id: "invitation", effect: "allow", when: "invited" };
const escortedInvitation: Rule = {
  ...invitation,
  when: { all: ["invited", "escorted"] },
};
const original = parsePolicy({
  fixed: {},
  facts: ["member", "invited", "escorted"],
  rules: [membership, invitation],
});
const revised = parsePolicy({
  ...original,
  rules: [membership, escortedInvitation],
});

type Mark = "T" | "F" | "?";
type Key = `${Mark}${Mark}${Mark}`;
type Verdict = ReturnType<typeof decide>["verdict"];
type Change = "same" | "verdict" | "reason";
const allow = "allow", ask = "ask", missing = "ask_missing_evidence";

// Hand-specified expectations in member/invited/escorted order. With the same
// partial verdict, "reason" means at least one compatible complete case changes.
const oracle: Record<Key, [Verdict, Verdict, Change]> = {
  TTT: [allow, allow, "same"],
  TTF: [allow, allow, "reason"],
  "TT?": [allow, allow, "reason"],
  TFT: [allow, allow, "same"],
  TFF: [allow, allow, "same"],
  "TF?": [allow, allow, "same"],
  "T?T": [allow, allow, "same"],
  "T?F": [allow, allow, "reason"],
  "T??": [allow, allow, "reason"],
  FTT: [allow, allow, "same"],
  FTF: [allow, ask, "verdict"],
  "FT?": [allow, missing, "verdict"],
  FFT: [ask, ask, "same"],
  FFF: [ask, ask, "same"],
  "FF?": [ask, ask, "same"],
  "F?T": [missing, missing, "same"],
  "F?F": [missing, ask, "verdict"],
  "F??": [missing, missing, "reason"],
  "?TT": [allow, allow, "same"],
  "?TF": [allow, missing, "verdict"],
  "?T?": [allow, missing, "verdict"],
  "?FT": [missing, missing, "same"],
  "?FF": [missing, missing, "same"],
  "?F?": [missing, missing, "same"],
  "??T": [missing, missing, "same"],
  "??F": [missing, missing, "reason"],
  "???": [missing, missing, "reason"],
};

function factsFor(key: string) {
  const [member, invited, escorted] = Array.from(
    key,
    (mark) => mark === "?" ? null : mark === "T",
  );
  return { member, invited, escorted };
}

function keyFor(facts: Record<string, boolean | null>): Key {
  const mark = (value: boolean | null): Mark =>
    value === null ? "?" : value ? "T" : "F";
  const key: Key = `${mark(facts.member)}${mark(facts.invited)}${
    mark(facts.escorted)
  }`;
  assert.deepEqual(facts, factsFor(key));
  return key;
}

Deno.test("admission decisions match the independent 27-row table before and after the update", () => {
  for (const [key, [before, after]] of Object.entries(oracle)) {
    const facts = factsFor(key);
    assert.equal(decide(original, facts).verdict, before, `original ${key}`);
    assert.equal(decide(revised, facts).verdict, after, `revised ${key}`);
  }
});

Deno.test("diff counts match the table and each example reproduces its change", () => {
  const files: Record<string, unknown> = {
    "policy.json": original,
    "update.json": { op: "update", rule: escortedInvitation },
  };
  const diff = run(
    ["diff", "policy.json", "update.json"],
    (file) => JSON.stringify(files[String(file)]),
  );
  assert("transitions" in diff);

  const rows = Object.values(oracle);
  assert.equal(diff.assignments, rows.length);
  assert.equal(
    diff.unchanged,
    rows.filter(([, , change]) => change === "same").length,
  );
  for (
    const [kind, buckets, total] of [
      ["verdict", diff.transitions, diff.verdict_changed],
      ["reason", diff.reason_changes, diff.reason_only_changed],
    ] as const
  ) {
    const expectedCounts = new Map<string, number>();
    const changed = rows.filter(([, , change]) => change === kind);
    for (const [from, to] of changed) {
      const key = `${from}->${to}`;
      expectedCounts.set(key, (expectedCounts.get(key) ?? 0) + 1);
    }
    assert.equal(total, changed.length);
    for (const { from, to, count, example } of buckets) {
      const transition = `${from}->${to}`;
      assert.equal(count, expectedCounts.get(transition), transition);
      expectedCounts.delete(transition);
      assert.deepEqual(oracle[keyFor(example.facts)], [from, to, kind]);
      assert.deepEqual(example.before, decide(original, example.facts));
      assert.deepEqual(example.after, decide(revised, example.facts));

      const { before, after } = example.distinguishing_completion;
      assert.deepEqual(before.facts, after.facts);
      for (const [name, value] of Object.entries(example.facts)) {
        assert.equal(typeof before.facts[name], "boolean");
        if (value !== null) assert.equal(before.facts[name], value);
      }
      assert.deepEqual(before, decide(original, before.facts).witnesses[0]);
      assert.deepEqual(after, decide(revised, after.facts).witnesses[0]);
      // Exactly two complete inputs distinguish these versions. An invited,
      // unescorted member still enters, but only membership justifies admission.
      const concrete = keyFor(before.facts);
      assert.deepEqual(
        [before.verdict, after.verdict],
        oracle[concrete].slice(0, 2),
      );
      if (concrete === "TTF") {
        assert.equal(kind, "reason");
        assert.deepEqual(before.decisive_rules, ["invitation", "membership"]);
        assert.deepEqual(after.decisive_rules, ["membership"]);
      } else {
        assert.equal(concrete, "FTF");
        assert.deepEqual(before.decisive_rules, ["invitation"]);
        assert.deepEqual(after.decisive_rules, []);
      }
    }
    assert.equal(expectedCounts.size, 0, `missing ${kind} buckets`);
  }
});
