import assert from "node:assert/strict";
import { replay, run, runCommand } from "./cli.ts";
import { parsePolicy } from "./engine.ts";
import samplePolicy from "./examples/policy.json" with { type: "json" };
import cases from "./examples/cases.json" with { type: "json" };
import add from "./examples/add.json" with { type: "json" };
import update from "./examples/update.json" with { type: "json" };
import book from "./examples/rulebook.json" with { type: "json" };
import roomContext from "./examples/room-context.json" with { type: "json" };

Deno.test("ask returns both the recorded decision and the approval conditions", async () => {
  const read = () => JSON.stringify(book);
  const result = await runCommand([
    "ask",
    "book",
    "Where should an evening class meet?",
  ], read);
  assert("decisions" in result);
  assert.deepEqual(result.decisions.map((r) => r.id), ["reading-room"]);
  assert.equal(result.decisions[0].rule, book.records[0].rule);
  assert.deepEqual(result.approvals.map((r) => r.id), ["reservation"]);
  assert.equal(result.operation, null);
});

Deno.test("a question matching no approval still checks the entire operation policy", async () => {
  const read = (path: string | URL) =>
    JSON.stringify(path === "book" ? book : roomContext);
  const result = await runCommand(
    ["ask", "book", "reading-room", "context"],
    read,
  );
  assert("approvals" in result);
  assert.deepEqual(result.approvals, []);
  assert.equal(result.operation?.verdict, "deny");
  assert.equal(result.operation.deny.status, "sat");
  assert.deepEqual(result.operation.deny.witness.decisive_rules, [
    "closed-room",
  ]);
  await assert.rejects(() => runCommand(["ask", "book", "   "], read));
  await assert.rejects(() =>
    runCommand(["ask", "book", "evening class", "context", "extra"], read)
  );
});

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
