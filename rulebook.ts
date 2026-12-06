import { parsePolicy, type Policy, type Rule } from "./engine.ts";

interface Entry {
  id: string;
  rev: number;
  kind: "decision" | "approval-rule";
  status: "active" | "cancelled";
  title: string;
  question: string;
  rule: string;
  terms: string[][];
  scope: Record<string, unknown>;
  sources: string[];
  coverage: string;
  branches: string[];
  unmodeled?: string;
  source_text?: unknown;
  added_by_agent?: unknown;
  review?: unknown;
  excludes?: (Record<string, unknown> & { text: string })[];
  tab_sources?: Record<string, unknown>[];
  source_kind?: string;
  why?: string;
}

interface Book {
  policy: Policy;
  records: Entry[];
}

interface Context {
  repo?: string;
  as_of?: string;
  facts?: Record<string, boolean | null>;
}

function object(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`Expected an object for ${field}`);
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== null && prototype !== Object.prototype) {
    throw new Error(`Invalid ${field} object`);
  }
  return value as Record<string, unknown>;
}

function text(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`Expected nonempty text for ${field}`);
  }
  return value;
}

function strings(value: unknown, field: string): string[] {
  if (!Array.isArray(value)) throw new Error(`Expected an array for ${field}`);
  return value.map((v) => text(v, field));
}

function parseEntry(input: unknown): Entry {
  const r = object(input, "record");
  const id = text(r.id, "id");
  const kind = r.kind;
  const status = r.status;
  if (kind !== "decision" && kind !== "approval-rule") {
    throw new Error(`Invalid kind for ${id}`);
  }
  if (status !== "active" && status !== "cancelled") {
    throw new Error(`Invalid status for ${id}`);
  }
  if (typeof r.rev !== "number" || !Number.isSafeInteger(r.rev) || r.rev < 1) {
    throw new Error(`Invalid revision for ${id}`);
  }
  const scope = object(r.scope, `${id}.scope`);
  if ("repos" in scope) strings(scope.repos, "scope.repos");
  if (!Array.isArray(r.terms)) {
    throw new Error(`Expected term groups for ${id}`);
  }
  const terms = r.terms.map((raw) => {
    const group = strings(raw, "term group");
    if (!group.length) throw new Error(`Empty term group for ${id}`);
    return group;
  });
  const coverage = text(r.coverage, "coverage");
  const statuses = status === "cancelled"
    ? ["cancelled"]
    : kind === "decision"
    ? ["decision"]
    : ["bound", "partial", "residual", "stale"];
  if (!statuses.includes(coverage)) {
    throw new Error(`Invalid coverage for ${id}`);
  }
  const branches = strings(r.branches, "branches");
  if (
    (coverage === "bound" || coverage === "partial") !== (branches.length > 0)
  ) {
    throw new Error(`Branch list disagrees with coverage for ${id}`);
  }
  const extra: Partial<Entry> = {};
  if (coverage === "partial" || Object.hasOwn(r, "unmodeled")) {
    extra.unmodeled = text(r.unmodeled, "unmodeled clause");
  }
  for (const k of ["source_text", "added_by_agent", "review"] as const) {
    if (Object.hasOwn(r, k)) extra[k] = r[k];
  }
  if (Object.hasOwn(r, "excludes")) {
    if (!Array.isArray(r.excludes)) {
      throw new Error(`Invalid excludes for ${id}`);
    }
    extra.excludes = r.excludes.map((value) => {
      const entry = object(value, "exclusion");
      return { ...entry, text: text(entry.text, "excluded question") };
    });
  }
  if (Object.hasOwn(r, "tab_sources")) {
    if (!Array.isArray(r.tab_sources)) {
      throw new Error(`Invalid tab_sources for ${id}`);
    }
    extra.tab_sources = r.tab_sources.map((value) =>
      object(value, "tab source")
    );
  }
  for (const k of ["why", "source_kind"] as const) {
    if (Object.hasOwn(r, k)) {
      if (typeof r[k] !== "string") throw new Error(`Invalid ${k} for ${id}`);
      extra[k] = r[k];
    }
  }
  return {
    id,
    rev: r.rev,
    kind,
    status,
    title: text(r.title, "title"),
    question: text(r.question, "question"),
    rule: text(r.rule, "rule"),
    terms,
    scope,
    sources: strings(r.sources, "sources"),
    coverage,
    branches,
    ...extra,
  };
}

export function parseRulebook(raw: unknown): Book {
  const book = object(raw, "rulebook");
  if (book.version !== 1 || !Array.isArray(book.records)) {
    throw new Error("Expected a version 1 rulebook with records");
  }
  const records = book.records.map(parseEntry);
  if (new Set(records.map((r) => r.id)).size !== records.length) {
    throw new Error("Duplicate record ID");
  }
  const policy = parsePolicy(book.policy);
  const unclaimed = new Set(policy.rules.map((r) => r.id));
  for (const r of records) {
    for (const branch of r.branches) {
      if (!unclaimed.delete(branch)) {
        throw new Error(`Unknown or multiply claimed branch ${branch}`);
      }
    }
  }
  const remaining = policy.rules.filter((r) => unclaimed.has(r.id));
  const guard = remaining[0];
  if (
    remaining.length !== 1 || guard.effect !== "confirm" ||
    guard.when !== true ||
    policy.rules.some((r) => r.overrides?.includes(guard.id))
  ) {
    throw new Error(
      "Rulebook policy requires one unclaimed unconditional confirmation rule that cannot be suppressed",
    );
  }
  return { records, policy };
}

// Date-only bounds are UTC midnight. Keep sub-millisecond ordering at an exact deadline.
function instant(date: string): bigint | undefined {
  const value = /^\d{4}-\d{2}-\d{2}$/.test(date) ? date + "T00:00:00Z" : date;
  const match =
    /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.(\d{1,9}))?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/
      .exec(value);
  if (!match || match[0] !== value) return undefined;
  const midnight = Date.parse(match[1] + "T00:00:00Z");
  if (
    !Number.isFinite(midnight) ||
    new Date(midnight).toISOString().slice(0, 10) !== match[1]
  ) return undefined;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return undefined;
  return BigInt(ms) * 1_000_000n +
    BigInt((match[2] ?? "").padEnd(9, "0").slice(3));
}

export function parseLookupContext(raw: unknown): Context {
  const ctx = object(raw, "lookup context");
  for (const key of Object.keys(ctx)) {
    if (!["repo", "as_of", "facts"].includes(key)) {
      throw new Error(`Unknown lookup context field ${key}`);
    }
  }
  const result: Context = {};
  if ("repo" in ctx) result.repo = text(ctx.repo, "repo");
  if ("as_of" in ctx) {
    result.as_of = text(ctx.as_of, "as_of");
    if (instant(result.as_of) === undefined) {
      throw new Error("as_of must be a valid date or zoned timestamp");
    }
  }
  if ("facts" in ctx) {
    const entries = Object.entries(object(ctx.facts, "facts")).map(([k, v]) => {
      if (typeof v !== "boolean" && v !== null) {
        throw new Error(`Invalid evidence value for ${k}`);
      }
      return [k, v] as const;
    });
    result.facts = Object.fromEntries(entries);
  }
  return result;
}

const cjk =
  /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff66-\uff9f\uac00-\ud7af]/u;
const word = /[\p{L}\p{N}_]/u;

function fold(s: string): string {
  let out = "";
  for (const c of s.normalize("NFKC")) {
    const cp = c.codePointAt(0)!;
    if (cp >= 0x30a1 && cp <= 0x30f6) out += String.fromCodePoint(cp - 0x60);
    else out += c === "ı" ? c : c.toLowerCase().toUpperCase().toLowerCase();
  }
  return out.replace(/[ー\-‐‑‒–—―−〜~]/g, "ー");
}

function forms(s: string) {
  // Python also treats U+001C–U+001F as whitespace.
  // deno-lint-ignore no-control-regex
  const folded = fold(s).replace(/[\p{White_Space}\u001c-\u001f]+/gu, " ");
  const hyphen = /(?<=[a-z0-9])ー(?=[a-z0-9])/g;
  return {
    compact: folded.replace(hyphen, "").replace(
      /[ ・/_()「」『』【】\[\],.、。:]+/gu,
      "",
    ),
    spaced: folded.replace(hyphen, " ").replace(/^ | $/g, ""),
  };
}

// Identity of an excluded question retains its case, punctuation and digits.
function exactQuestion(s: string): string {
  return s.normalize("NFC").replace(/\r\n?/g, "\n").split("\n")
    .map((line) => line.trimEnd()).join("\n").trimEnd();
}

function isContinuation(c: string | undefined): boolean {
  return c !== undefined && word.test(c) && !cjk.test(c);
}

function termMatches(term: string, query: ReturnType<typeof forms>): boolean {
  const needle = forms(term);
  if (cjk.test(term.normalize("NFKC"))) {
    return needle.compact.length > 0 && query.compact.includes(needle.compact);
  }
  if (!needle.spaced) return false;
  const s = query.spaced;
  for (
    let i = s.indexOf(needle.spaced);
    i >= 0;
    i = s.indexOf(needle.spaced, i + 1)
  ) {
    // Take complete Unicode code points on either side of the matched term.
    const prefix = s.slice(Math.max(0, i - 2), i);
    const before = Array.from(prefix).at(-1);
    const end = i + needle.spaced.length;
    const cp = s.codePointAt(end);
    if (
      !isContinuation(before) &&
      !isContinuation(cp === undefined ? undefined : String.fromCodePoint(cp))
    ) return true;
  }
  return false;
}

function scopeIssues(
  scope: Record<string, unknown>,
  ctx: Context,
  now: bigint,
) {
  const issues: string[] = [];
  if (Array.isArray(scope.repos)) {
    if (!scope.repos.length || !ctx.repo) issues.push("repo_unknown");
    else if (!scope.repos.includes(ctx.repo)) issues.push("repo_mismatch");
  }
  for (const key of ["until", "revisit_when"]) {
    if (!Object.hasOwn(scope, key)) continue;
    const value = scope[key];
    if (typeof value !== "string" || !value.trim()) {
      issues.push(key + "_invalid");
      continue;
    }
    const deadline = instant(value);
    if (deadline !== undefined && deadline <= now) {
      issues.push(key + "_reached");
    } else if (
      deadline === undefined && /^\s*\d{4}-\d{2}-\d{2}(?:$|[T ])/u.test(value)
    ) {
      issues.push(key + "_invalid");
    }
  }
  return issues;
}

export function lookupBook(book: Book, question: string, ctx: Context) {
  const topic = text(question, "question").trim();
  const query = forms(topic);
  const exact = exactQuestion(question);
  const now = ctx.as_of ? instant(ctx.as_of)! : BigInt(Date.now()) * 1_000_000n;
  const rules = new Map(book.policy.rules.map((rule) => [rule.id, rule]));
  type Hit = Entry & {
    matched_by: {
      id: boolean;
      question: boolean;
      title: boolean;
      exclusion: boolean;
      term_groups: string[][];
    };
    scope_issues: string[];
    conditions: Rule[];
  };
  const decisions: Hit[] = [],
    approvals: Hit[] = [],
    review_candidates: Hit[] = [];
  for (const r of book.records) {
    if (r.status === "cancelled") continue;
    const matched_by = {
      id: topic === r.id,
      question: query.spaced !== "" &&
        query.spaced === forms(r.question).spaced,
      title: query.spaced !== "" && query.spaced === forms(r.title).spaced,
      exclusion: r.excludes?.some((entry) =>
        exactQuestion(entry.text) === exact &&
        (!ctx.repo || !Object.hasOwn(entry, "repo") || entry.repo === ctx.repo)
      ) ?? false,
      term_groups: r.terms.filter((group) =>
        group.every((term) =>
          termMatches(term, query)
        )
      ),
    };
    if (
      !matched_by.id && !matched_by.question && !matched_by.title &&
      !matched_by.exclusion &&
      !matched_by.term_groups.length
    ) continue;
    const scope_issues = scopeIssues(r.scope, ctx, now);
    if (matched_by.exclusion) scope_issues.push("excluded_question");
    const hit = {
      ...r,
      matched_by,
      scope_issues,
      conditions: r.branches.map((id) => rules.get(id)!),
    };
    if (scope_issues.length) review_candidates.push(hit);
    else if (r.kind === "decision") decisions.push(hit);
    else approvals.push(hit);
  }
  const status = decisions.length || approvals.length
    ? "matches"
    : review_candidates.length
    ? "review_required"
    : "no_match";
  return { question: topic, status, decisions, approvals, review_candidates };
}

export function lookup(
  rawBook: unknown,
  question: string,
  context: unknown = {},
) {
  return lookupBook(
    parseRulebook(rawBook),
    question,
    parseLookupContext(context),
  );
}
