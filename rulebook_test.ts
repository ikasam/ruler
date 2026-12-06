import assert from "node:assert/strict";
import { lookup, parseLookupContext, parseRulebook } from "./rulebook.ts";

const guard = { id: "unresolved", effect: "confirm", when: true };
const entry = {
  id: "catalog",
  rev: 1,
  kind: "decision",
  status: "active",
  title: "Stock catalogue",
  question: "Which list contains the spare parts?",
  rule: "Consult the catalogue.",
  terms: [],
  scope: {},
  sources: ["meeting-1"],
  coverage: "decision",
  branches: [],
};

function book(records: unknown[], rules: unknown[] = [guard]) {
  return { version: 1, records, policy: { fixed: {}, facts: ["open"], rules } };
}

Deno.test("legacy rows with no terms can be found by ID, complete question or title", () => {
  const sample = book([entry]);
  for (
    const [key, query] of [
      ["id", "catalog"],
      ["question", entry.question],
      ["title", "ＳＴＯＣＫ　Catalogue"],
    ] as const
  ) {
    const result = lookup(sample, query);
    assert.equal(result.status, "matches");
    assert.deepEqual(result.decisions[0].sources, ["meeting-1"]);
    assert.equal(result.decisions[0].matched_by[key], true);
    assert.equal(result.decisions[0].rule, entry.rule);
    assert.deepEqual(result.decisions[0].matched_by.term_groups, []);
    assert.equal("verdict" in result, false);
  }
  assert.equal(lookup(sample, "spare parts").status, "no_match");
  assert.throws(() => lookup(sample, "   "), /question/);
});

Deno.test("group matching handles Unicode, punctuation and word boundaries without breaking ties", () => {
  const terms = [["アイス", "bin"], ["Straße", "zone-3"]];
  const sample = book([
    { ...entry, terms },
    { ...entry, id: "other", terms: [["bin"]] },
  ]);
  const result = lookup(sample, "あ・いすとＢＩＮ。STRASSE zone\u00853");
  assert.deepEqual(result.decisions.map((r) => r.id), ["catalog", "other"]);
  assert.deepEqual(result.decisions[0].matched_by.term_groups, terms);
  for (const query of ["binoculars", "𐐀bin", "bin_", "zone-3のみ", "ice"]) {
    assert.equal(lookup(sample, query).status, "no_match", query);
  }
});

Deno.test("approval references include formal branches, unmodeled clauses and source annotations", () => {
  const allow = { id: "__proto__", effect: "allow", when: "open" };
  const record = {
    ...entry,
    kind: "approval-rule",
    coverage: "partial",
    branches: [allow.id],
    unmodeled: "The annex needs its own key.",
    source_text: ["original wording"],
    added_by_agent: ["inferred location"],
    review: { reason: "check the annex" },
    why: "Accessibility",
    source_kind: "minutes",
  };
  const sample = book([
    record,
    { ...entry, id: "manual", kind: "approval-rule", coverage: "residual" },
    { ...entry, id: "outdated", kind: "approval-rule", coverage: "stale" },
  ], [guard, allow]);
  const result = lookup(sample, entry.question);
  assert.deepEqual(result.approvals.map((h) => h.id), [
    "catalog",
    "manual",
    "outdated",
  ]);
  assert.deepEqual(result.approvals.map((h) => h.conditions), [
    [allow],
    [],
    [],
  ]);
  assert.deepEqual(result.approvals[0].review, record.review);
  assert.deepEqual(result.approvals[0].source_text, record.source_text);
  assert.deepEqual(result.approvals[0].added_by_agent, record.added_by_agent);
  assert.equal(result.approvals[0].unmodeled, record.unmodeled);
});

Deno.test("repo restrictions, expiry boundaries and cancellation also apply to exact IDs", () => {
  const scope = {
    repos: ["alpha"],
    until: "2031-07-03T03:00:00.000000007+03:00",
    excludes: "temporary labels",
  };
  const sample = book([{ ...entry, scope }]);
  const as_of = "2031-07-03T00:00:00.000000006Z";
  const active = lookup(sample, entry.id, { repo: "alpha", as_of });
  assert.deepEqual(active.decisions[0].scope, scope);
  for (
    const [ctx, issue] of [
      [{ as_of }, "repo_unknown"],
      [{ as_of, repo: "beta" }, "repo_mismatch"],
      [{ as_of: scope.until, repo: "alpha" }, "until_reached"],
      [{ as_of: "2032-01-01", repo: "alpha" }, "until_reached"],
    ] as const
  ) {
    const result = lookup(sample, entry.id, ctx);
    assert.equal(result.status, "review_required");
    assert.equal(result.decisions.length, 0);
    assert.deepEqual(result.review_candidates[0].scope_issues, [issue]);
  }
  for (const query of [entry.id, entry.question, entry.title, "rare part"]) {
    const retired = {
      ...entry,
      status: "cancelled",
      coverage: "cancelled",
      terms: [["rare", "part"]],
    };
    assert.equal(lookup(book([retired]), query).status, "no_match");
  }
  const badDate = { ...entry, scope: { revisit_when: "2030-02-30" } };
  assert.deepEqual(
    lookup(book([badDate]), entry.id).review_candidates[0].scope_issues,
    ["revisit_when_invalid"],
  );
});

Deno.test("explicit exclusions retain their provenance and send exact questions to review", () => {
  const excludes = [{
    text: "Café $1.00?\nReserve V1",
    repo: "city",
    gate: "decision-3",
  }];
  const tab_sources = [{
    task: "visit",
    comment: "note-1",
    source_at: "2030-01-12T11:30:00Z",
    text: "Check the inventory.",
  }];
  const sample = book([{
    ...entry,
    terms: [["reserve"]],
    excludes,
    tab_sources,
  }]);
  const question = "Cafe\u0301 $1.00?  \r\nReserve V1\n";
  const result = lookup(sample, question, { repo: "city" });
  assert.equal(result.status, "review_required");
  assert.deepEqual(result.review_candidates[0].scope_issues, [
    "excluded_question",
  ]);
  assert.deepEqual(result.review_candidates[0].excludes, excludes);
  assert.deepEqual(result.review_candidates[0].tab_sources, tab_sources);
  assert.equal(
    lookup(sample, question).review_candidates[0].matched_by.exclusion,
    true,
  );
  for (const other of ["Café $100?\nReserve V1", "Café $1.00?\nReserve v1"]) {
    assert.equal(lookup(sample, other, { repo: "city" }).status, "matches");
  }
  assert.equal(lookup(sample, question, { repo: "village" }).status, "matches");
  const noTerms = book([{ ...entry, excludes }]);
  assert.equal(lookup(noTerms, question).status, "review_required");
});

Deno.test("rulebook validates ownership, retired records and an unsuppressible confirmation guard", () => {
  const allow = { id: "checkout", effect: "allow", when: "open" };
  const bound = {
    ...entry,
    kind: "approval-rule",
    coverage: "bound",
    branches: ["checkout"],
  };
  for (
    const sample of [
      book([entry, entry]),
      book([{ ...entry, rev: 0 }]),
      book([{ ...entry, terms: [[]] }]),
      book([{ ...entry, scope: { repos: "alpha" } }]),
      book([{ ...bound, branches: [] }], [guard, allow]),
      book([{ ...bound, coverage: "partial" }], [guard, allow]),
      book([{ ...bound, status: "cancelled" }], [guard, allow]),
      book([{ ...bound, branches: ["missing"] }], [guard, allow]),
      book([bound, { ...bound, id: "also-claims" }], [guard, allow]),
      book([entry], []),
      book([entry], [guard, allow]),
      book([bound], [guard, { ...allow, overrides: [guard.id] }]),
      book([entry], [{ ...guard, when: false }]),
    ]
  ) assert.throws(() => parseRulebook(sample));
});

Deno.test("context rejects malformed clocks and facts, and keeps prototype-like identifiers as data", () => {
  const sample = book([{ ...entry, id: "constructor" }]);
  assert.equal(lookup(sample, "constructor").decisions[0].id, "constructor");
  assert.equal(lookup(sample, "toString").status, "no_match");
  const context = parseLookupContext({
    facts: { ["__proto__"]: true, constructor: null },
  });
  assert.equal(Object.hasOwn(context.facts!, "__proto__"), true);
  assert.equal(context.facts!["__proto__"], true);
  for (
    const ctx of [
      { facts: { open: "true" } },
      { repo: 1 },
      { reop: "alpha" },
      { as_of: "2031-02-29" },
      { as_of: "2031-03-01T10:00:00" },
      { as_of: "tomorrow" },
    ]
  ) assert.throws(() => parseLookupContext(ctx));
});
