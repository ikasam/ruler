import assert from "node:assert/strict";
import { runCommand } from "./cli.ts";

const policy = {
  facts: ["open", "ticket", "pass"],
  fixed: {},
  rules: [
    { id: "ticket", effect: "allow", when: "ticket" },
    { id: "closed", effect: "confirm", when: { not: "open" } },
    { id: "staff", effect: "allow", when: "pass", overrides: ["closed"] },
  ],
};
const files: Record<string, unknown> = {
  policy,
  evidence: { open: false },
  open: { open: true },
  update: { op: "update", rule: { ...policy.rules[1], when: true } },
};
const read = (path: string | URL) => JSON.stringify(files[String(path)]);

Deno.test("overlap search accounts for declared priority and observed scope", async () => {
  const result = await runCommand(["overlaps", "policy", "evidence"], read);
  assert("overlaps" in result);
  assert.equal(result.pairs, 2);
  assert.equal(result.disjoint, 1);
  assert.deepEqual(result.inconclusive, []);
  assert.equal(result.overlaps.length, 1);
  const [overlap] = result.overlaps;
  assert.equal(overlap.allow, "ticket");
  assert.equal(overlap.confirm, "closed");
  assert.deepEqual(overlap.witness.facts, {
    open: false,
    ticket: true,
    pass: false,
  });
  assert.deepEqual(overlap.witness.decisive_rules, ["closed"]);
});

Deno.test("diff can restrict its witnesses to a concrete operation context", async () => {
  const closed = await runCommand([
    "diff-symbolic",
    "policy",
    "update",
    "evidence",
  ], read);
  const open = await runCommand(
    ["diff-symbolic", "policy", "update", "open"],
    read,
  );
  assert("decision_change" in closed && "decision_change" in open);
  assert.equal(closed.decision_change.status, "unsat");
  assert.equal(open.decision_change.status, "sat");
});
