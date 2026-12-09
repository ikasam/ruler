# ruler

[日本語](README-ja.md)

Ruler shows which decisions would change if you added or updated a rule. It also replays a recorded decision with corrected evidence. The CLI reads JSON files and writes its report to standard output.

## Try it

With Deno 2.8.1 or later, run these from the checkout.

```sh
deno run --no-prompt --allow-read=examples cli.ts diff examples/policy.json examples/update.json
deno run --no-prompt --allow-read=examples cli.ts diff examples/policy.json examples/add.json
deno run --no-prompt --allow-read=examples cli.ts replay examples/policy.json examples/cases.json
```

The sample catalog allows an editor to publish spelling corrections after the catalog check. The proposed update removes the check from that exception. The diff produces an input where an unchecked correction could now be published, along with the old and new verdicts and the rules responsible.

To use the command name `ruler`, install it from the checkout.

```sh
deno install --global --no-prompt --allow-read --name ruler ./cli.ts
ruler replay examples/policy.json examples/cases.json
```

## Choose a plan for a goal

`choose POLICY.json PLANS.json GOAL_ID` compares the plans on file and prints a recommendation. It reads the same operation policy used by `query`, including any confirmation or prohibition rules. With an imported ledger, use its guarded `policy.json`.

```sh
deno run --no-prompt --allow-read=examples cli.ts choose examples/choose-policy.json examples/choose-plans.json service-healthy
deno run --no-prompt --allow-read=examples cli.ts choose examples/choose-policy.json examples/choose-plans.json updated-kernel-running
```

One objective of Ruler is to minimize the human interventions needed to achieve the requested outcome. In this public operating example, only a human can reboot the machine that runs the agent. If restarting the service will restore a healthy response, `restart-service` achieves `service-healthy` with zero interventions. If the host must run an already staged kernel selected for its next boot, only `reboot-host` achieves `updated-kernel-running`. It takes one human operation. In the example, the policy permits that operator to reboot without a separate approval.

The policy's optional `human_actor_fact` names a varying fact that `choose` derives from each step's `actor`. This lets the policy prohibit an agent from performing a human-only operation. A conflicting fact in the plan is an input error. Look up the recommended IDs in `plans` for the outcome evidence, actor, execution approval and decisive rule IDs. `choose` reads the supplied facts and forecasts. A live executor must establish the actual operation, actor and current approvals before acting.

The plans file declares named goals, a forecast for each plan's outcome (`met` and its supporting `evidence`), and ordered steps with an `actor`, `action` and policy `facts`. The caller supplies these forecasts. A human-performed step counts as one intervention. A policy verdict of `ask` adds one separate approval for that step, including when no permission matches. A `deny` anywhere in the plan or a known unmet goal excludes the plan. The result lists every minimum-cost plan when several tie.

A missing outcome or `met: null` leaves goal attainment unknown. For partial step evidence, `choose` checks every combination of up to eight missing facts referenced by policy rules. If all combinations agree, it reports their common verdict and the union of their decisive rule IDs. Above that limit the step stays unresolved. If the only possible verdicts are `ask` and `deny`, proceeding with that step would require at least one approval. If an unresolved plan could beat or tie the best established plan, the command returns `needs_evidence`. Reported costs cover the submitted steps and their execution approvals.

## Ask a question about a rulebook

```sh
deno run --no-prompt --allow-read=examples cli.ts ask examples/rulebook.json "Where should an evening class meet?"
deno run --no-prompt --allow-read=examples --allow-run=z3 cli.ts ask examples/rulebook.json "Where should an evening class meet?" examples/room-context.json
```

The first command returns the decision to use the reading room, its source, and a separate record of the conditions for reserving it. The second adds evidence that the room is closed. The recorded choice of venue still matches, and the operation verdict is `deny`.

Each rulebook contains its version, the records to search, and a guarded operation policy. Ask by exact ID, recorded question or title, or use a phrase that contains one of the record's groups of terms. All terms within a group must match. The response keeps multiple candidates with their IDs, revisions, text, scope and source references. It also reports which approval conditions have been translated into formulas. Check the stated scope before relying on a candidate. A question without a match leaves the answer open.

An optional context file can supply `repo`, `as_of` and/or `facts`. The lookup uses the current time unless you set `as_of`. A record with a missing or mismatched repository, a reached deadline, or an explicitly excluded question appears under `review_candidates`. Free-text scope conditions remain visible for the caller to check.

Supplying `facts` starts Z3. It evaluates the entire guarded policy, including prohibitions outside the text matches. A match by itself grants no permission. Inputs for further questions or evidence collection stay with the calling agent.

## Write a policy and compare a proposal

Use a policy file for the evaluation commands below. Use a rulebook when an agent also needs recorded answers and their sources.

- `fixed` sets Boolean facts for the entire analysis. `facts` lists independently varying facts. Rules have a unique `id`, an `effect` of `allow`, `confirm`, or `deny`, and a `when` expression. Expressions accept fact names, Boolean literals, or nested `all`, `any`, and `not`.
- An optional `overrides` array names rules to suppress when this rule is effective. If a higher-priority rule suppresses this one, its own overrides cease to apply. Rule order is immaterial. A `deny` rule is absolute. Naming one as an override target is an error, as are cycles and unknown targets.
- A proposal contains `op` (`add` or `update`) and a complete `rule`. An update replaces the rule with the same ID for that comparison.
- A matching `deny` prohibits the action even when a permission or confirmation also matches. Its ID appears in `decisive_rules`; `matching_rules` retains every match. Otherwise an effective confirmation or the absence of a permission yields `ask`. Remaining effective permissions yield `allow`. With partial evidence, different possible outcomes yield `ask_missing_evidence`. Establish the missing facts before acting. An approval cannot waive a matching prohibition.
- `diff` checks true, false and unknown for each varying fact. It counts verdict changes, changes in which rules or completions determine an unchanged verdict, and unchanged inputs. Each transition group includes a concrete witness. The counts describe the declared input space, with all combinations treated as possible.

## Check a larger policy with Z3

The exhaustive `diff` and `replay` commands support up to eight varying facts. For larger policies, put the Z3 executable on your PATH and grant Deno permission to launch it. CI uses the binary from the `z3-solver==4.15.4.0` Python wheel. These commands run locally.

```sh
deno run --no-prompt --allow-read=examples --allow-run=z3 cli.ts query examples/policy.json examples/evidence.json
deno run --no-prompt --allow-read=examples --allow-run=z3 cli.ts diff-symbolic examples/policy.json examples/update.json
deno run --no-prompt --allow-read=examples --allow-run=z3 cli.ts overlaps examples/policy.json examples/evidence.json
```

- `query` checks `allow`, `ask`, and `deny` independently. Each feasible outcome has a witness. For example, when a gallery is closed and the visitor has a pass, a closure prohibition can produce `deny: sat`, `allow: unsat`, and `ask: unsat`. Omit a fact or use `null` to leave it unknown.
- `diff-symbolic` searches for two complete inputs, one where the verdict changes and one where only the set of decisive rule IDs changes. An optional fourth argument supplies evidence to restrict the search to a particular operation.
- `overlaps` checks effective allow/confirm pairs. For allow/deny and confirm/deny pairs it compares the original conditions, so the witness shows which matching permission or confirmation the prohibition blocks. Provide `{}` for an unrestricted search.

Each search returns `sat` with a witness checked against the concrete evaluator, `unsat` when no such input exists, or `unknown` when Z3 cannot decide within its search budget. An inconclusive query requires human review. These results cover the Boolean combinations admitted by the model. Facts established by people or external tools, constraints on which inputs can occur, and the translation from a source rule to a formula must be justified separately.

## Replay evidence

Each case contains an `id`, the `recorded` fact values, a `corrected` subset that replaces selected values, and an `evidence` note. An optional `expected` value records an independently established action (`allow`, `ask`, or `deny`). A missing fact or explicit `null` leaves the varying fact unknown. A request for missing facts counts as a referral (`ask`) in replay. A settled `deny` agrees only with an expected `deny`. Ruler explains the decision conditional on the supplied evidence. The caller establishes the provenance of that evidence.

With Z3 on PATH, run the tests with `deno test --no-prompt --allow-run=z3`. The name comes from the Ruler Servant class in TYPE-MOON's Fate series.
