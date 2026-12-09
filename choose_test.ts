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
  assert.deepEqual(service.outcome, {
    met: true,
    evidence: "Scenario: restarting the service restores its health check.",
  });
  assert.equal(service.steps[0].actor, "agent");
  assert.equal(service.steps[0].facts.human_operator, false);
  assert.equal(service.steps[0].verdict, "allow");
  assert.equal(service.steps[0].approval, "not_required");
  assert.deepEqual(service.steps[0].decisive_rules, [
    "service-restart-permitted",
  ]);
});

Deno.test("updated kernel: a service restart cannot meet the goal, and rebooting the host requires a human", async () => {
  const result = await chooseGoal("updated-kernel-running");
  assert.equal(result.status, "recommended");
  assert.deepEqual(result.recommended, ["reboot-host"]);
  const service = result.plans.find((p) => p.id === "restart-service")!;
  const host = result.plans.find((p) => p.id === "reboot-host")!;
  assert.equal(service.eligibility, "excluded");
  assert(service.reasons.includes("goal_not_met"));
  assert.deepEqual(service.outcome, {
    met: false,
    evidence:
      "The running kernel is older than the staged update. Restarting the service keeps that kernel running.",
  });
  assert.equal(host.eligibility, "eligible");
  assert.equal(host.interventions, 1);
  assert.match(result.reason, /minimum of 1/);
  assert.deepEqual(host.outcome, {
    met: true,
    evidence:
      "Scenario: the compatible update is staged and selected for the next boot. After a successful reboot, verify the running version against it.",
  });
  const reboot = host.steps[0];
  assert.equal(reboot.action, "Reboot the host.");
  assert.equal(reboot.actor, "human");
  assert.equal(reboot.facts.human_operator, true);
  assert.equal(reboot.verdict, "allow");
  assert.equal(reboot.approval, "not_required");
  assert.deepEqual(reboot.decisive_rules, ["human-operated-host-reboot"]);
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
});

Deno.test("unknown operation evidence for a potentially cheaper plan leaves the decision open", async () => {
  const service = scenario.plans[0];
  const step = {
    ...service.steps[0],
    facts: { ...service.steps[0].facts, host_reboot: null },
  };
  const result = await chooseGoal("service-healthy", {
    ...scenario,
    plans: [{ ...service, steps: [step] }, scenario.plans[1]],
  });
  assert.equal(result.status, "needs_evidence");
  assert.deepEqual(result.recommended, []);
  const pending = result.plans.find((p) => p.id === "restart-service")!;
  assert.equal(pending.steps[0].approval, "unknown");
  assert.deepEqual(pending.steps[0].missing_facts, ["host_reboot"]);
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
      ...scenario,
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

Deno.test("a known human-only prohibition rejects an agent reboot even when approval facts are missing", async () => {
  const [service, host] = scenario.plans;
  const attempted = {
    ...host.steps[0],
    actor: "agent",
    facts: { service_restart: false, host_reboot: true },
  };
  const result = await chooseGoal("service-healthy", {
    ...scenario,
    plans: [service, { ...host, steps: [attempted] }],
  });
  assert.deepEqual(result.recommended, ["restart-service"]);
  const blocked = result.plans.find((p) => p.id === "reboot-host")!.steps[0];
  assert.equal(blocked.verdict, "deny");
  assert.equal(blocked.verdict_basis, "every_completion");
  assert.deepEqual(blocked.missing_facts, ["extra_approval"]);
  assert.deepEqual(blocked.decisive_rules, ["human-only-host-reboot"]);
});

Deno.test("an unrecognized maintenance operation requires confirmation", async () => {
  const service = scenario.plans[0];
  const step = {
    ...service.steps[0],
    id: "restore",
    action: "Restore a service snapshot.",
    facts: { ...service.steps[0].facts, service_restart: false },
  };
  const result = await chooseGoal("service-healthy", {
    ...scenario,
    plans: [{ ...service, steps: [step] }],
  });
  const assessed = result.plans[0].steps[0];
  assert.equal(assessed.approval, "required");
  assert.equal(assessed.approval_reason, "no_effective_permission");
  assert.deepEqual(assessed.decisive_rules, []);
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
  const limited = assess(facts, {});
  assert.equal(limited.verdict_basis, "exhaustive_limit");
  assert.equal(limited.possible_verdicts, null);
});
