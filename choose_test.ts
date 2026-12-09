import assert from "node:assert/strict";
import { runCommand } from "./cli.ts";
import { choose } from "./choose.ts";
import { parsePolicy } from "./engine.ts";
import scenario from "./examples/choose-plans.json" with { type: "json" };
import policy from "./examples/choose-policy.json" with { type: "json" };

async function chooseGoal(
  goal: string,
  plans: unknown = scenario,
  rules: unknown = policy,
) {
  const files = new Map([["policy", rules], ["plans", plans]]);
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

Deno.test("service health: both plans reach the goal, and an agent can restart the service with zero interventions", async () => {
  const result = await chooseGoal("service-healthy");
  assert.equal(result.objective, "minimize_human_interventions");
  assert.equal(result.goal.id, "service-healthy");
  assert.equal(result.status, "recommended");
  assert.deepEqual(result.recommended, ["restart-service"]);
  const service = result.plans.find((p) => p.id === "restart-service")!;
  const host = result.plans.find((p) => p.id === "reboot-host")!;
  assert.deepEqual([service.eligibility, host.eligibility], [
    "eligible",
    "eligible",
  ]);
  assert.deepEqual([service.interventions, host.interventions], [0, 1]);
  assert.match(result.reason, /minimum of 0/);
  assert(service.reasons.includes("goal_met"));
  assert.equal(service.outcome.met, true);
  assert.equal(host.outcome.met, true);
  assert("checks" in service.outcome);
  assert.equal(service.outcome.source, "state_model");
  assert.deepEqual(service.outcome.actions, ["restart-service"]);
  assert.equal(service.outcome.condition, "service_healthy");
  assert.equal(service.outcome.checks.unsatisfied.status, "unsat");
  const satisfied = service.outcome.checks.satisfied;
  assert(satisfied.status === "sat");
  assert.equal(satisfied.witness.initial_state.service_healthy, false);
  assert.equal(satisfied.witness.final_state.service_healthy, true);
  assert.equal(service.steps[0].actor, "agent");
  assert.equal(service.steps[0].facts.human_operator, false);
  assert.equal(service.steps[0].verdict, "allow");
  assert.equal(service.steps[0].approval, "not_required");
  assert.deepEqual(service.steps[0].decisive_rules, [
    "service-restart-permitted",
  ]);
});

Deno.test("a zero-step modeled plan meets exactly the goals already true initially", async () => {
  const plans = [{ id: "keep-state", steps: [] }];
  const input = { ...scenario, plans };
  const unmet = await chooseGoal("updated-kernel-running", input);
  assert.equal(unmet.status, "no_eligible_plan");
  assert.equal(unmet.plans[0].outcome.met, false);
  const met = await chooseGoal("updated-kernel-running", {
    ...input,
    initial_state: { ...input.initial_state, running_updated_kernel: true },
  });
  assert.deepEqual(met.recommended, ["keep-state"]);
  assert.equal(met.plans[0].interventions, 0);
  assert.equal(met.plans[0].outcome.met, true);
});

Deno.test("updated kernel: a service restart cannot meet the goal, and rebooting the host requires a human", async () => {
  const result = await chooseGoal("updated-kernel-running");
  assert.equal(result.status, "recommended");
  assert.deepEqual(result.recommended, ["reboot-host"]);
  const service = result.plans.find((p) => p.id === "restart-service")!;
  const host = result.plans.find((p) => p.id === "reboot-host")!;
  assert.equal(service.eligibility, "excluded");
  assert(service.reasons.includes("goal_not_met"));
  assert.equal(service.outcome.met, false);
  assert("checks" in service.outcome);
  assert.equal(service.outcome.checks.satisfied.status, "unsat");
  const unmet = service.outcome.checks.unsatisfied;
  assert(unmet.status === "sat");
  assert.equal(unmet.witness.final_state.running_updated_kernel, false);
  assert.equal(host.eligibility, "eligible");
  assert.equal(host.interventions, 1);
  assert.match(result.reason, /minimum of 1/);
  assert.equal(host.outcome.met, true);
  assert("checks" in host.outcome);
  const met = host.outcome.checks.satisfied;
  assert(met.status === "sat");
  assert.equal(met.witness.initial_state.running_updated_kernel, false);
  assert.equal(met.witness.final_state.running_updated_kernel, true);
  const reboot = host.steps[0];
  assert.equal(reboot.action, "reboot-host");
  assert.equal(reboot.actor, "human");
  assert.equal(reboot.facts.human_operator, true);
  assert.equal(reboot.verdict, "allow");
  assert.equal(reboot.approval, "not_required");
  assert.deepEqual(reboot.decisive_rules, ["human-operated-host-reboot"]);
});

Deno.test("the same reboot plan reaches the kernel goal only when the staged update is selected at boot", async () => {
  const chooseKernel = (selected: boolean | null) =>
    chooseGoal("updated-kernel-running", {
      ...scenario,
      initial_state: {
        ...scenario.initial_state,
        next_boot_uses_update: selected,
      },
    });
  const unavailable = await chooseKernel(false);
  assert.equal(unavailable.status, "no_eligible_plan");
  assert(unavailable.plans.every((p) => p.outcome.met === false));

  const uncertain = await chooseKernel(null);
  assert.equal(uncertain.status, "needs_evidence");
  assert.deepEqual(uncertain.recommended, []);
  const pending = uncertain.plans.find((p) => p.id === "reboot-host")!;
  assert.equal(pending.outcome.met, null);
  assert("checks" in pending.outcome);
  assert.equal(pending.outcome.status, "different_completions");
  assert.equal(pending.outcome.checks.satisfied.status, "sat");
  assert.equal(pending.outcome.checks.unsatisfied.status, "sat");
});

Deno.test("an agent cannot reboot the host even under a broad allow or with inconsistent actor evidence", async () => {
  const input = structuredClone(scenario);
  const reboot = input.plans[1].steps[0];
  reboot.actor = "agent";
  const broad = {
    ...policy,
    rules: [...policy.rules, {
      id: "maintenance",
      effect: "allow",
      when: true,
    }],
  };
  const result = await chooseGoal("updated-kernel-running", input, broad);
  assert.equal(result.status, "no_eligible_plan");
  assert.deepEqual(result.recommended, []);
  const host = result.plans.find((p) => p.id === "reboot-host")!;
  assert.equal(host.eligibility, "excluded");
  assert.equal(host.steps[0].verdict, "deny");
  assert.equal(host.steps[0].approval, "prohibited");
  assert.deepEqual(host.steps[0].decisive_rules, ["human-only-host-reboot"]);
  const inconsistent = {
    ...reboot,
    facts: { ...reboot.facts, human_operator: true },
  };
  await assert.rejects(() =>
    chooseGoal("updated-kernel-running", {
      ...scenario,
      plans: [{ ...scenario.plans[1], steps: [inconsistent] }],
    }), /contradicts.*actor/);
  const maskedReboot = {
    ...reboot,
    facts: { ...reboot.facts, host_reboot: false },
  };
  await assert.rejects(() =>
    chooseGoal("updated-kernel-running", {
      ...scenario,
      plans: [{ ...scenario.plans[1], steps: [maskedReboot] }],
    }), /host_reboot/);
});

Deno.test("unknown operation evidence for a potentially cheaper plan leaves the decision open", async () => {
  const service = scenario.plans[0];
  const step = {
    ...service.steps[0],
    facts: { ...service.steps[0].facts, extra_approval: null },
  };
  const result = await chooseGoal("service-healthy", {
    ...scenario,
    plans: [{ ...service, steps: [step] }, scenario.plans[1]],
  });
  assert.equal(result.status, "needs_evidence");
  assert.deepEqual(result.recommended, []);
  const pending = result.plans.find((p) => p.id === "restart-service")!;
  assert.equal(pending.steps[0].approval, "unknown");
  assert.deepEqual(pending.steps[0].missing_facts, ["extra_approval"]);
});

Deno.test("an additional signoff is a separate episode from the human reboot", async () => {
  const input = structuredClone(scenario);
  input.plans[0].steps[0].facts.extra_approval = true;
  const tied = await chooseGoal("service-healthy", input);
  assert.equal(tied.status, "tie");
  assert.deepEqual(tied.recommended, ["reboot-host", "restart-service"]);
  input.plans.reverse();
  assert.deepEqual(
    (await chooseGoal("service-healthy", input)).recommended,
    tied.recommended,
  );
  input.plans[0].steps[0].facts.extra_approval = true;
  const approved = await chooseGoal("updated-kernel-running", input);
  assert.deepEqual(approved.recommended, ["reboot-host"]);
  const host = approved.plans.find((p) => p.id === "reboot-host")!;
  assert.equal(host.interventions, 2);
  assert.equal(host.steps[0].actor, "human");
  assert.equal(host.steps[0].approval, "required");
  assert.equal(host.steps[0].approval_reason, "confirmation_rule");
  assert.deepEqual(host.steps[0].decisive_rules, ["operations-signoff"]);
});

Deno.test("count approval if every executable completion of an uncertain step requires it", async () => {
  const service = scenario.plans[0];
  const offer = (
    id: string,
    hostReboot: boolean | null,
    extraApproval: boolean,
  ) => ({
    ...service,
    id,
    outcomes: {
      "service-healthy": { met: true, evidence: "Service recovery forecast" },
    },
    steps: [{
      ...service.steps[0],
      facts: {
        service_restart: true,
        host_reboot: hostReboot,
        extra_approval: extraApproval,
      },
    }],
  });
  for (
    const sample of [
      {
        knownApproval: false,
        pendingApproval: true,
        possible: ["ask", "deny"],
        lower: 1,
        status: "recommended",
      },
      {
        knownApproval: true,
        pendingApproval: true,
        possible: ["ask", "deny"],
        lower: 1,
        status: "needs_evidence",
      },
      {
        knownApproval: true,
        pendingApproval: false,
        possible: ["allow", "deny"],
        lower: 0,
        status: "needs_evidence",
      },
    ]
  ) {
    const result = await chooseGoal("service-healthy", {
      goals: { "service-healthy": "The service passes its health check." },
      plans: [
        offer("known", false, sample.knownApproval),
        offer("pending", null, sample.pendingApproval),
      ],
    });
    assert.equal(result.status, sample.status);
    assert.deepEqual(
      result.recommended,
      sample.status === "recommended" ? ["known"] : [],
    );
    const pending = result.plans.find((p) => p.id === "pending")!;
    assert.equal(pending.minimum_interventions, sample.lower);
    assert.equal(pending.interventions, null);
    assert.equal(pending.steps[0].approval, "unknown");
    assert.deepEqual(pending.steps[0].possible_verdicts, sample.possible);
  }
});

Deno.test("Z3 rules out allow and ask for an agent host reboot despite nine unobserved approval facts", async () => {
  const flags = Array.from({ length: 9 }, (_, i) => `review-flag-${i + 1}`);
  const rules = {
    ...policy,
    facts: [...policy.facts, ...flags],
    rules: [...policy.rules, {
      id: "additional-review",
      effect: "confirm",
      when: { any: flags },
    }],
  };
  const host = scenario.plans[1];
  const result = await chooseGoal("updated-kernel-running", {
    ...scenario,
    plans: [{ ...host, steps: [{ ...host.steps[0], actor: "agent" }] }],
  }, rules);
  assert.equal(result.status, "no_eligible_plan");
  assert.deepEqual(result.recommended, []);
  const blocked = result.plans[0].steps[0];
  assert.equal(blocked.verdict, "deny");
  assert.equal(blocked.approval, "prohibited");
  assert.equal(blocked.verdict_basis, "every_completion");
  assert.deepEqual(blocked.missing_facts, flags);
  assert.deepEqual(blocked.solver_status, {
    allow: "unsat",
    ask: "unsat",
    deny: "sat",
  });
  assert.deepEqual(blocked.decisive_rules, ["human-only-host-reboot"]);
});

Deno.test("an unrecognized maintenance operation requires confirmation", async () => {
  const service = scenario.plans[0];
  const step = {
    ...service.steps[0],
    id: "restore",
    action: "restore-snapshot",
  };
  const result = await chooseGoal("service-healthy", {
    ...scenario,
    operations: {
      ...scenario.operations,
      "restore-snapshot": {
        facts: { service_restart: false, host_reboot: false },
        effects: { service_healthy: true },
      },
    },
    plans: [{ ...service, steps: [step] }],
  });
  const assessed = result.plans[0].steps[0];
  assert.equal(assessed.approval, "required");
  assert.equal(assessed.approval_reason, "no_effective_permission");
  assert.deepEqual(assessed.decisive_rules, []);
});

Deno.test("a mandatory approval can be settled while its justification varies", async () => {
  const result = await choose(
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

Deno.test("a legacy forecast uses Z3 for steps with a dozen unknown facts", async () => {
  const facts = Array.from({ length: 12 }, (_, index) => `flag-${index}`);
  const policyFor = (when: string[]) =>
    parsePolicy({
      facts,
      fixed: {},
      rules: [{ id: "display", effect: "allow", when: { all: when } }],
    });
  const assess = async (when: string[], observed: Record<string, boolean>) =>
    (await choose(policyFor(when), {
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
    }, "goal")).plans[0].steps[0];
  const allow = await assess(facts.slice(0, 1), { "flag-0": true });
  assert.equal(allow.verdict, "allow");
  assert.equal(allow.missing_facts.length, 11);
  const partial = await assess(
    facts,
    Object.fromEntries(facts.slice(0, 5).map((f) => [f, true])),
  );
  assert.equal(partial.verdict_basis, "different_completions");
  const uncertain = await assess(facts, {});
  assert.equal(uncertain.verdict_basis, "different_completions");
  assert.deepEqual(uncertain.possible_verdicts, ["allow", "ask"]);
});
