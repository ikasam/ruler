import assert from "node:assert/strict";
import { parsePolicy } from "./engine.ts";
import { deriveOutcome, parseStateModel } from "./state.ts";

const policy = parsePolicy({ fixed: {}, facts: [], rules: [] });

Deno.test("operation order and simultaneous assignments determine the final goal", async () => {
  const model = parseStateModel({
    initial_state: {
      left: true,
      right: false,
      recorded: false,
      untouched: true,
    },
    goals: {
      recorded: {
        description: "Record the right value",
        when: { all: ["recorded", "untouched"] },
      },
    },
    operations: {
      swap: { facts: {}, effects: { left: "right", right: "left" } },
      record: { facts: {}, effects: { recorded: "right" } },
    },
  }, policy);
  const after = await deriveOutcome(model, "recorded", ["swap", "record"]);
  assert.equal(after.met, true);
  assert.equal(after.checks.unsatisfied.status, "unsat");
  assert(after.checks.satisfied.status === "sat");
  assert.deepEqual(after.checks.satisfied.witness.final_state, {
    left: false,
    right: true,
    recorded: true,
    untouched: true,
  });
  const before = await deriveOutcome(model, "recorded", ["record", "swap"]);
  assert.equal(before.met, false);
  assert.equal(before.checks.satisfied.status, "unsat");
});

Deno.test("unknown initial values stay correlated across steps, with replayable witnesses", async () => {
  const model = parseStateModel({
    initial_state: { input: null, copy: false },
    goals: {
      ambiguous: { description: "The copied value is on", when: "copy" },
      correlated: {
        description: "The two values differ",
        when: {
          any: [{ all: ["input", { not: "copy" }] }, {
            all: [{ not: "input" }, "copy"],
          }],
        },
      },
    },
    operations: {
      save: { facts: {}, effects: { copy: "input" } },
      invert: { facts: {}, effects: { input: { not: "input" } } },
    },
  }, policy);
  const actions = ["save", "invert"];
  const certain = await deriveOutcome(model, "correlated", actions);
  assert.equal(certain.met, true);
  assert.equal(certain.checks.unsatisfied.status, "unsat");
  const ambiguous = await deriveOutcome(model, "ambiguous", actions);
  assert.equal(ambiguous.met, null);
  assert.equal(ambiguous.status, "different_completions");
  assert(ambiguous.checks.satisfied.status === "sat");
  assert(ambiguous.checks.unsatisfied.status === "sat");
  assert.equal(ambiguous.checks.satisfied.witness.initial_state.input, true);
  assert.equal(ambiguous.checks.unsatisfied.witness.initial_state.input, false);
});

Deno.test("a model rejects unspecified state, invalid evidence and malformed operations", async () => {
  const base = {
    initial_state: { ok: true },
    operations: {},
    goals: { ok: { description: "OK", when: "ok" } },
  };
  const parse = (overrides: object) =>
    parseStateModel({ ...base, ...overrides }, policy);
  assert.throws(
    () => parse({ initial_state: { ok: 0 } }),
    /true, false or null/,
  );
  assert.throws(
    () => parse({ goals: { ok: { description: "Ok", when: "missing" } } }),
    /unknown fact/,
  );
  assert.throws(
    () =>
      parse({ operations: { set: { facts: { missing: true }, effects: {} } } }),
    /unknown query fact/,
  );
  assert.throws(
    () =>
      parse({ operations: { set: { facts: {}, effects: { missing: true } } } }),
    /unknown state variable/,
  );
  assert.throws(
    () =>
      parse({ operations: { set: { facts: {}, effects: { ok: "missing" } } } }),
    /unknown fact/,
  );
  await assert.rejects(
    () => deriveOutcome(parse({}), "ok", ["missing"]),
    /Unknown operation/,
  );
});
