import {
  completeVerdicts,
  fields,
  knownFacts,
  name,
  object,
  type Policy,
} from "./engine.ts";
import { deriveOutcome, parseStateModel, type StateModel } from "./state.ts";
import { symbolicDecide } from "./symbolic.ts";

interface Forecast {
  met: boolean | null;
  evidence: string | null;
  source?: never;
}

type Eligibility = "eligible" | "excluded" | "unknown";
type Status =
  | "recommended"
  | "tie"
  | "needs_evidence"
  | "inconclusive"
  | "no_eligible_plan";

async function assessOperation(
  policy: Policy,
  observed: Record<string, boolean>,
  missing: string[],
) {
  const result = await symbolicDecide(policy, observed, true);
  const solver_status = {
    allow: result.allow.status,
    ask: result.ask.status,
    deny: result.deny.status,
  };
  const inconclusive = result.verdict === "inconclusive";
  const possible = inconclusive
    ? null
    : completeVerdicts.filter((v) => solver_status[v] === "sat");
  const unresolved = inconclusive || result.verdict === "ask_missing_evidence";
  const basis = inconclusive
    ? "solver_inconclusive"
    : unresolved
    ? "different_completions"
    : missing.length
    ? "every_completion"
    : "complete_evidence";
  return {
    verdict: result.verdict === "inconclusive" ||
        result.verdict === "ask_missing_evidence"
      ? "unknown" as const
      : result.verdict,
    possible_verdicts: possible,
    rules: "decisive_rules" in result ? result.decisive_rules : [],
    rules_complete: "decisive_rules_complete" in result
      ? result.decisive_rules_complete
      : null,
    basis,
    solver_status,
  };
}

function uniqueId(raw: unknown, seen: Set<string>, path: string): string {
  const id = name(raw, path);
  if (seen.has(id)) throw new Error(`${path}: duplicate ID ${id}`);
  seen.add(id);
  return id;
}

async function evaluateStep(
  policy: Policy,
  raw: unknown,
  ids: Set<string>,
  path: string,
  model?: StateModel,
) {
  const step = model
    ? fields(raw, ["id", "action", "actor"], path, ["facts"])
    : fields(raw, ["id", "action", "actor", "facts"], path);
  const id = uniqueId(step.id, ids, path + ".id");
  const action = name(step.action, path + ".action");
  const actor = step.actor;
  if (actor !== "agent" && actor !== "human") {
    throw new Error(`${path}.actor must be agent or human`);
  }
  let observed = knownFacts(policy, "facts" in step ? step.facts : {});
  if (model) {
    const operation = model.operations.get(action);
    if (!operation) {
      throw new Error(`${path}.action: unknown operation ${action}`);
    }
    const bound = knownFacts(policy, operation.facts);
    for (const [key, value] of Object.entries(bound)) {
      if (Object.hasOwn(observed, key) && observed[key] !== value) {
        throw new Error(`${path}.facts.${key} contradicts operation ${action}`);
      }
    }
    observed = { ...observed, ...bound };
  }
  const humanActorFact = policy.human_actor_fact;
  if (humanActorFact !== undefined) {
    const isHuman = actor === "human";
    if (
      Object.hasOwn(observed, humanActorFact) &&
      observed[humanActorFact] !== isHuman
    ) {
      throw new Error(
        `${path}.facts.${humanActorFact} contradicts the step actor`,
      );
    }
    observed = { ...observed, [humanActorFact]: isHuman };
  }
  const missing = policy.facts.filter((key) => !Object.hasOwn(observed, key));
  const assessment = await assessOperation(policy, observed, missing);
  const verdict = assessment.verdict;
  const approvals = {
    allow: "not_required",
    ask: "required",
    deny: "prohibited",
    unknown: "unknown",
  } as const;
  let approvalReason = null;
  if (verdict === "ask") {
    if (assessment.rules_complete === false) {
      approvalReason = "required_in_every_completion";
    } else if (!assessment.rules.length) {
      approvalReason = "no_effective_permission";
    } else if (assessment.basis === "every_completion") {
      approvalReason = "required_in_every_completion";
    } else approvalReason = "confirmation_rule";
  }
  return {
    id,
    action,
    actor,
    verdict,
    possible_verdicts: assessment.possible_verdicts,
    approval: approvals[verdict],
    approval_reason: approvalReason,
    verdict_basis: assessment.basis,
    solver_status: assessment.solver_status,
    decisive_rules_complete: assessment.rules_complete,
    decisive_rules: assessment.rules,
    missing_facts: missing,
    facts: { ...policy.fixed, ...observed },
  };
}

function forecast(
  raw: unknown,
  goals: ReadonlyMap<string, string>,
  goalId: string,
  path: string,
): Forecast {
  let outcome: Forecast = { met: null, evidence: null };
  for (
    const [key, value] of Object.entries(
      object(raw, path + ".outcomes"),
    )
  ) {
    if (!goals.has(key)) {
      throw new Error(`${path}.outcomes: unknown goal ${key}`);
    }
    const at = `${path}.outcomes.${key}`;
    const entry = fields(value, ["met", "evidence"], at);
    if (entry.met !== null && typeof entry.met !== "boolean") {
      throw new Error(`${at}.met must be true, false, or null`);
    }
    const evidence = name(entry.evidence, at + ".evidence");
    if (key === goalId) outcome = { met: entry.met, evidence };
  }
  return outcome;
}

async function evaluatePlan(
  policy: Policy,
  raw: unknown,
  ids: Set<string>,
  goals: ReadonlyMap<string, string>,
  goalId: string,
  path: string,
  model?: StateModel,
) {
  const plan = fields(
    raw,
    model ? ["id", "steps"] : ["id", "outcomes", "steps"],
    path,
  );
  const id = uniqueId(plan.id, ids, path + ".id");
  if (!Array.isArray(plan.steps)) {
    throw new Error(`${path}.steps must be an array`);
  }
  if (!model && !plan.steps.length) {
    throw new Error(`${path}.steps must be a nonempty array`);
  }
  const stepIds = new Set<string>();
  const steps = [];
  for (const [i, step] of plan.steps.entries()) {
    steps.push(
      await evaluateStep(policy, step, stepIds, `${path}.steps[${i}]`, model),
    );
  }
  const outcome: Forecast | Awaited<ReturnType<typeof deriveOutcome>> = model
    ? await deriveOutcome(model, goalId, steps.map((step) => step.action))
    : forecast(plan.outcomes, goals, goalId, path);
  const reasons: string[] = [];
  if (outcome.met === false) reasons.push("goal_not_met");
  if (steps.some((step) => step.verdict === "deny")) {
    reasons.push("prohibited_step");
  }
  let eligibility: Eligibility = reasons.length ? "excluded" : "eligible";
  if (outcome.met === null) {
    reasons.push(
      "status" in outcome && outcome.status === "solver_unknown"
        ? "goal_solver_inconclusive"
        : "goal_evidence_missing",
    );
  }
  if (steps.some((step) => step.verdict_basis === "solver_inconclusive")) {
    reasons.push("policy_solver_inconclusive");
  }
  if (steps.some((step) => step.verdict_basis === "different_completions")) {
    reasons.push("policy_evidence_missing");
  }
  if (eligibility === "eligible" && reasons.length) eligibility = "unknown";
  if (eligibility === "eligible") {
    reasons.push("goal_met", "steps_permitted_or_require_approval");
  }
  const manual = steps.filter((step) => step.actor === "human").length;
  // If every executable completion asks, its approval is a lower bound even
  // when other completions would prohibit the step entirely.
  const approvals =
    steps.filter(({ solver_status }) =>
      solver_status.allow === "unsat" && solver_status.ask !== "unsat"
    ).length;
  const minimum = manual + approvals;
  return {
    id,
    outcome,
    eligibility,
    reasons,
    interventions: eligibility === "eligible" ? minimum : null,
    minimum_interventions: minimum,
    steps,
  };
}

/** Compare submitted plans for one shared goal without executing any step. */
export async function choose(policy: Policy, raw: unknown, goalId: string) {
  const input = fields(raw, ["goals", "plans"], "choice", [
    "initial_state",
    "operations",
  ]);
  const model = "initial_state" in input || "operations" in input
    ? parseStateModel(input, policy)
    : undefined;
  const goals = new Map<string, string>();
  if (model) {
    for (const [key, goal] of model.goals) goals.set(key, goal.description);
  } else {
    for (
      const [key, description] of Object.entries(
        object(input.goals, "choice.goals"),
      )
    ) {
      goals.set(name(key, "goal ID"), name(description, `choice.goals.${key}`));
    }
  }
  const description = goals.get(goalId);
  if (description === undefined) throw new Error(`Unknown goal: ${goalId}`);
  if (!Array.isArray(input.plans)) {
    throw new Error("choice.plans must be an array");
  }
  const ids = new Set<string>();
  const plans = [];
  for (const [i, plan] of input.plans.entries()) {
    plans.push(
      await evaluatePlan(
        policy,
        plan,
        ids,
        goals,
        goalId,
        `choice.plans[${i}]`,
        model,
      ),
    );
  }
  plans.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const eligible = plans.filter((p) => p.eligibility === "eligible");
  const cheapest = eligible.reduce(
    (min, p) => Math.min(min, p.minimum_interventions),
    Infinity,
  );
  const unresolved = plans.filter((p) =>
    p.eligibility === "unknown" && p.minimum_interventions <= cheapest
  );
  let status: Status;
  let reason: string;
  const recommended: string[] = [];
  if (
    unresolved.some((p) =>
      p.reasons.includes("goal_solver_inconclusive") ||
      p.reasons.includes("policy_solver_inconclusive")
    )
  ) {
    status = "inconclusive";
    reason =
      "A solver check was inconclusive for a plan that could change the recommendation.";
  } else if (unresolved.length) {
    status = "needs_evidence";
    reason =
      "Missing evidence could change which plans achieve the goal with the fewest interventions.";
  } else if (!eligible.length) {
    status = "no_eligible_plan";
    reason = "No supplied plan can be recommended for this goal.";
  } else {
    for (const p of eligible) {
      if (p.minimum_interventions === cheapest) recommended.push(p.id);
    }
    status = recommended.length === 1 ? "recommended" : "tie";
    reason =
      `The recommended plans meet the goal with the minimum of ${cheapest} additional human interventions among the supplied plans.`;
  }
  return {
    goal: { id: goalId, description },
    objective: "minimize_human_interventions",
    status,
    recommended,
    reason,
    plans,
  };
}
