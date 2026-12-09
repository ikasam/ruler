import assert from "node:assert/strict";
import { runCommand } from "./cli.ts";
import { choose } from "./choose.ts";
import { parsePolicy } from "./engine.ts";
import catalog from "./examples/choose-plans.json" with { type: "json" };
import policy from "./examples/choose-policy.json" with { type: "json" };

async function chooseGoal(goal: string, plans: unknown = catalog) {
  const files = new Map([["policy", policy], ["plans", plans]]);
  const result = await runCommand(
    ["choose", "policy", "plans", goal],
    (path) => {
      assert(files.has(String(path)));
      return JSON.stringify(files.get(String(path)));
    },
  );
  assert("recommended" in result);
  return result;
}

Deno.test("readable catalog: both plans meet the goal and the desk copy needs zero interventions", async () => {
  const result = await chooseGoal("catalog-readable");
  assert.equal(result.goal.id, "catalog-readable");
  assert.equal(result.status, "recommended");
  assert.deepEqual(result.recommended, ["desk-copy"]);
  const desk = result.plans.find((p) => p.id === "desk-copy")!;
  const signed = result.plans.find((p) => p.id === "signed-edition")!;
  assert.deepEqual([desk.eligibility, signed.eligibility], [
    "eligible",
    "eligible",
  ]);
  assert.deepEqual([desk.interventions, signed.interventions], [0, 1]);
  assert.match(result.reason, /minimum of 0/);
  assert(desk.reasons.includes("goal_met"));
  assert.equal(desk.outcome.met, true);
  assert.equal(
    desk.outcome.evidence,
    "The desk display check opens the working copy.",
  );
  assert.equal(desk.steps[0].verdict, "allow");
  assert.equal(desk.steps[0].approval, "not_required");
  assert.deepEqual(desk.steps[0].decisive_rules, ["desk-access"]);
});

Deno.test("certified edition: the desk copy misses the goal and release requires one human signoff", async () => {
  const result = await chooseGoal("edition-certified");
  assert.equal(result.status, "recommended");
  assert.deepEqual(result.recommended, ["signed-edition"]);
  const desk = result.plans.find((p) => p.id === "desk-copy")!;
  const signed = result.plans.find((p) => p.id === "signed-edition")!;
  assert.equal(desk.eligibility, "excluded");
  assert(desk.reasons.includes("goal_not_met"));
  assert.deepEqual(desk.outcome, {
    met: false,
    evidence: "The working copy has no certification record.",
  });
  assert.equal(signed.eligibility, "eligible");
  assert.equal(signed.interventions, 1);
  assert.match(result.reason, /minimum of 1/);
  assert.deepEqual(signed.outcome, {
    met: true,
    evidence:
      "The release procedure records the curator's signoff on the edition.",
  });
  assert.equal(
    signed.steps[0].action,
    "Release the certified edition to the library desk.",
  );
  assert.equal(signed.steps[0].verdict, "ask");
  assert.equal(signed.steps[0].approval, "required");
  assert.equal(signed.steps[0].approval_reason, "confirmation_rule");
  assert.deepEqual(signed.steps[0].decisive_rules, ["curator-signoff"]);
});

Deno.test("an embargo disqualifies the cheaper plan and no plan wins if both are prohibited", async () => {
  const input = structuredClone(catalog);
  input.plans[0].steps[0].facts.embargoed = true;
  const one = await chooseGoal("catalog-readable", input);
  assert.deepEqual(one.recommended, ["signed-edition"]);
  const desk = one.plans.find((p) => p.id === "desk-copy")!;
  assert.equal(desk.eligibility, "excluded");
  assert.equal(desk.steps[0].approval, "prohibited");
  assert.deepEqual(desk.steps[0].decisive_rules, ["catalog-embargo"]);
  input.plans[1].steps[0].facts.embargoed = true;
  const none = await chooseGoal("catalog-readable", input);
  assert.equal(none.status, "no_eligible_plan");
  assert.deepEqual(none.recommended, []);
});

Deno.test("unknown evidence for a potentially cheaper plan leaves the decision open", async () => {
  const desk = catalog.plans[0];
  const step = {
    ...desk.steps[0],
    facts: { certified_edition: false, embargoed: null },
  };
  const input = {
    ...catalog,
    plans: [{ ...desk, steps: [step] }, catalog.plans[1]],
  };
  const result = await chooseGoal("catalog-readable", input);
  assert.equal(result.status, "needs_evidence");
  assert.deepEqual(result.recommended, []);
  const pending = result.plans.find((p) => p.id === "desk-copy")!;
  assert.equal(pending.steps[0].approval, "unknown");
  assert.deepEqual(pending.steps[0].missing_facts, ["embargoed"]);
});

Deno.test("manual work and approval are distinct episodes; reversing tied plans preserves the recommendation", async () => {
  const input = structuredClone(catalog);
  input.plans[0].steps[0].actor = "human";
  const tied = await chooseGoal("catalog-readable", input);
  assert.equal(tied.status, "tie");
  assert.deepEqual(tied.recommended, ["desk-copy", "signed-edition"]);
  input.plans.reverse();
  assert.deepEqual(
    (await chooseGoal("catalog-readable", input)).recommended,
    tied.recommended,
  );
  input.plans[0].steps[0].actor = "human";
  const manual = await chooseGoal("edition-certified", input);
  assert.deepEqual(manual.recommended, ["signed-edition"]);
  assert.equal(
    manual.plans.find((p) => p.id === "signed-edition")!.interventions,
    2,
  );
});

Deno.test("a known embargo rejects a plan even when other policy facts are missing", () => {
  const [desk, signed] = catalog.plans;
  const result = choose(parsePolicy(policy), {
    ...catalog,
    plans: [
      { ...desk, steps: [{ ...desk.steps[0], facts: { embargoed: true } }] },
      signed,
    ],
  }, "catalog-readable");
  assert.deepEqual(result.recommended, ["signed-edition"]);
  const blocked = result.plans[0].steps[0];
  assert.equal(blocked.verdict, "deny");
  assert.equal(blocked.verdict_basis, "every_completion");
  assert.deepEqual(blocked.missing_facts, ["certified_edition"]);
  assert.deepEqual(blocked.decisive_rules, ["catalog-embargo"]);
});

Deno.test("a mandatory approval can be settled while its justification varies", () => {
  const result = choose(
    parsePolicy({
      facts: ["signed"],
      fixed: {},
      rules: [{ id: "curator", effect: "confirm", when: "signed" }],
    }),
    {
      goals: { display: "Open the display." },
      plans: [{
        id: "open",
        outcomes: { display: { met: true, evidence: "Opening procedure" } },
        steps: [{
          id: "desk",
          action: "Open the desk",
          actor: "agent",
          facts: {},
        }],
      }],
    },
    "display",
  );
  assert.equal(result.status, "recommended");
  assert.equal(result.plans[0].interventions, 1);
  const step = result.plans[0].steps[0];
  assert.equal(step.approval, "required");
  assert.equal(step.approval_reason, "required_in_every_completion");
  assert.deepEqual(step.decisive_rules, ["curator"]);
  assert.deepEqual(step.missing_facts, ["signed"]);
});

Deno.test("the bounded comparison counts only remaining referenced facts", () => {
  const facts = Array.from({ length: 12 }, (_, index) => `flag-${index}`);
  const policyFor = (when: string[]) =>
    parsePolicy({
      facts,
      fixed: {},
      rules: [{ id: "display", effect: "allow", when: { all: when } }],
    });
  const assess = (when: string[], observed: Record<string, boolean>) =>
    choose(policyFor(when), {
      goals: { goal: "Display a copy" },
      plans: [{
        id: "desk",
        outcomes: { goal: { met: true, evidence: "Display test" } },
        steps: [{
          id: "show",
          action: "Show the copy",
          actor: "agent",
          facts: observed,
        }],
      }],
    }, "goal").plans[0].steps[0];
  const allow = assess(facts.slice(0, 1), { "flag-0": true });
  assert.equal(allow.verdict, "allow");
  assert.equal(allow.missing_facts.length, 11);
  const partial = assess(
    facts,
    Object.fromEntries(facts.slice(0, 5).map((f) => [f, true])),
  );
  assert.equal(partial.verdict_basis, "different_completions");
  assert.equal(assess(facts, {}).verdict_basis, "exhaustive_limit");
});
