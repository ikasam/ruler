import assert from "node:assert/strict";
import { replay, run } from "./cli.ts";
import { parsePolicy } from "./engine.ts";
import samplePolicy from "./examples/policy.json" with { type: "json" };
import cases from "./examples/cases.json" with { type: "json" };
import add from "./examples/add.json" with { type: "json" };
import update from "./examples/update.json" with { type: "json" };

Deno.test("replay distinguishes unobserved and failed evidence for the same claimed action", () => {
  const output = replay(parsePolicy(samplePolicy), cases);
  assert.deepEqual(output.map((row) => row.before.verdict), ["allow", "allow"]);
  assert.deepEqual(output.map((row) => row.after.verdict), [
    "ask_missing_evidence",
    "ask",
  ]);
  assert.deepEqual(output.map((row) => row.agrees), [true, true]);
  assert.deepEqual(output[0].after.sufficient_for_allow, {
    catalog_checked: true,
  });
  assert.deepEqual(output[1].after.supporting_facts, {
    catalog_checked: false,
  });
});

Deno.test("diff accepts the documented add and update proposal files", () => {
  for (const proposal of [add, update]) {
    const files: Record<string, unknown> = { policy: samplePolicy, proposal };
    const result = run(
      ["diff", "policy", "proposal"],
      (file) => JSON.stringify(files[String(file)]),
    );
    assert("assignments" in result);
    assert.equal(result.assignments, 27);
    assert(result.verdict_changed > 0);
  }
});

Deno.test("invalid or ambiguous inputs produce diagnostics", () => {
  const policy = parsePolicy(samplePolicy);
  for (
    const invalid of [
      [cases[0], cases[0]],
      [{ ...cases[0], corrected: { catalog_checked: "false" } }],
      [{ ...cases[0], recorded: { missing: true } }],
      [{ ...cases[0], expected: "maybe" }],
      [{ ...cases[0], evidence: "" }],
      [{ ...cases[0], correction: {} }],
    ]
  ) assert.throws(() => replay(policy, invalid));
  assert.throws(
    () => run(["replay", "policy", "cases"], () => "{"),
    SyntaxError,
  );
  assert.throws(() => run(["diff"]));
});
