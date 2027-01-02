import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const runner = fileURLToPath(new URL("../local-loop.mjs", import.meta.url));

const mockClaude = `const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const prompt = process.argv[process.argv.indexOf("-p") + 1];
const handoff = JSON.parse(prompt.slice(prompt.lastIndexOf(" handoff (JSON)\\n") + 16));
const queue = JSON.parse(fs.readFileSync(process.env.TEST_QUEUE));
const callsFile = process.env.TEST_CALLS;
const calls = JSON.parse(fs.readFileSync(callsFile));
const response = queue[calls.length];
if (!response) process.exit(10);
const { edit, lateEdit, omitVerifiedTree, wrongTarget, ...reply } = response;
fs.writeFileSync(callsFile, JSON.stringify([...calls, {
  handoff, argv: process.argv.slice(2).filter((arg) => arg !== prompt),
  route: ["GH_TOKEN", "TELEGRAM_BOT_TOKEN"].filter((key) => process.env[key]),
  localContract: prompt.includes("without following its PR, GitHub, push, or notification steps"),
  notifyContract: prompt.includes("BEGIN .agents/skills/spacory-notify"),
}]));
if (edit) fs.appendFileSync("tracked", edit);
const verifiedTree = reply.verdict === "resolved" && !omitVerifiedTree
  ? execFileSync(handoff.snapshotCommand[0], handoff.snapshotCommand.slice(1), { encoding: "utf8" }).trim()
  : undefined;
if (lateEdit) fs.appendFileSync("tracked", lateEdit);
console.log(JSON.stringify({ type: "system", subtype: "init", model: "fixture-model" }));
console.log(JSON.stringify({ type: "assistant", requestId: "test-request" }));
console.log(JSON.stringify({ type: "assistant", requestId: "test-request" }));
console.log(JSON.stringify({
  type: "result",
  result: reply.verdict && JSON.stringify({
    target: wrongTarget ? "wrong-target" : handoff.target,
    verifiedTree,
    reason: "Fixture result",
    findings: [],
    evidence: { passed: ["focused test"], blocked: ["full suite: unavailable"], failed: [] },
    ...reply,
  }),
  num_turns: 1,
  usage: { input_tokens: 4, cache_creation_input_tokens: 1, cache_read_input_tokens: 3, output_tokens: 2 },
}));
`;

function fixture(t, queue, cap = 5) {
  const parent = mkdtempSync(path.join(os.tmpdir(), "spacory-local-test-"));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const root = path.join(parent, "checkout");
  const bin = path.join(parent, "bin");
  mkdirSync(root);
  mkdirSync(bin);
  const calls = path.join(parent, "calls.json");
  const responses = path.join(parent, "responses.json");
  const brief = path.join(parent, "brief.md");
  const cases = path.join(parent, "cases.json");
  const remoteCalls = path.join(parent, "remote");
  writeFileSync(calls, "[]");
  writeFileSync(responses, JSON.stringify(queue));
  writeFileSync(brief, "Keep the approved tree tied to the exact candidate.");
  writeFileSync(path.join(root, "tracked"), "baseline\n");
  writeFileSync(path.join(root, "removed"), "remove me\n");
  writeFileSync(
    path.join(bin, "claude"),
    `#!${process.execPath}\n${mockClaude}`,
    { mode: 0o700 },
  );
  for (const cli of ["gh", "curl"]) {
    writeFileSync(
      path.join(bin, cli),
      '#!/bin/sh\necho remote >> "$TEST_REMOTE"\nexit 99\n',
      { mode: 0o700 },
    );
  }
  const git = (...args) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  git("init", "-q");
  git("add", ".");
  git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.test",
    "commit",
    "-qm",
    "baseline",
  );
  const baseline = git("rev-parse", "HEAD");
  const run = (...args) =>
    spawnSync(process.execPath, [runner, ...args], {
      cwd: root,
      encoding: "utf8",
      env: {
        PATH: `${bin}${path.delimiter}${process.env.PATH}`,
        AGENT_PROVIDER: "claude",
        AGENT_MODEL: "fixture-default",
        AGENT_REVIEWER_REVIEW_MODEL: "fixture-reviewer",
        AGENT_EFFORT: "medium",
        REVIEWER_EFFORT: "high",
        SPACORY_AGENT_RESUME_ID: "not-a-fresh-session",
        SPACORY_MAX_ROUNDS: String(cap),
        TEST_QUEUE: responses,
        TEST_CALLS: calls,
        TEST_REMOTE: remoteCalls,
        GH_TOKEN: "test-credential",
        TELEGRAM_BOT_TOKEN: "test-credential",
      },
    });
  const put = (file, contents) =>
    writeFileSync(path.join(root, file), contents);
  put("tracked", "working tree change\n");
  return {
    root,
    git,
    run,
    put,
    cases,
    start: () => run("start", baseline, brief),
    calls: () => JSON.parse(readFileSync(calls, "utf8")),
    state: () => JSON.parse(run("status").stdout),
    checkRemote: () =>
      assert.throws(() => readFileSync(remoteCalls), { code: "ENOENT" }),
  };
}

const approve = { verdict: "approve" };
const resolved = { verdict: "resolved", edit: "resolved\n" };
const blocking = {
  verdict: "changes-requested",
  findings: [
    {
      behavior: "round-limit",
      location: "tracked:1",
      scenario: "Start at the final round.",
      expected: "Do not schedule resolve.",
      observed: "The fixture scheduled resolve.",
    },
  ],
};

test("local approval uses the complete working tree and verifies the published commit", (t) => {
  const f = fixture(t, [approve]);
  f.git("add", "tracked");
  f.put("tracked", "working version to review\n");
  f.put("new file", "untracked included\n");
  rmSync(path.join(f.root, "removed"));
  const staged = f.git("diff", "--cached");
  const start = f.start();
  assert.equal(start.status, 0, start.stderr);
  const call = f.calls()[0];
  const target = call.handoff.target;
  assert.equal(f.git("show", `${target}:tracked`), "working version to review");
  assert.equal(f.git("show", `${target}:new file`), "untracked included");
  assert.equal(f.git("ls-tree", "--name-only", target), "new file\ntracked");
  assert.equal(f.git("diff", "--cached"), staged);
  assert.deepEqual(call.route, []);
  assert.ok(call.localContract);
  assert.equal(call.notifyContract, false);
  assert.ok(!call.argv.includes("--resume"));
  assert.equal(call.argv[call.argv.indexOf("--model") + 1], "fixture-reviewer");
  assert.equal(call.argv[call.argv.indexOf("--effort") + 1], "high");
  f.checkRemote();
  assert.equal(f.run("check").status, 0);
  assert.match(
    f.run("check", "--staged").stderr,
    /does not match approved tree/,
  );
  assert.equal(f.run("check", "HEAD").status, 1);
  f.git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.test",
    "commit",
    "-qm",
    "wrong staged tree",
  );
  assert.match(f.run("check", "HEAD").stderr, /does not match approved tree/);
  f.git("add", "-A");
  assert.equal(f.run("check", "--staged").status, 0);
  f.git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.test",
    "commit",
    "-qm",
    "approved tree",
  );
  assert.equal(f.run("check", "HEAD").status, 0);
  f.put("tracked", "edited after approval\n");
  assert.equal(f.state().approved, false);
  assert.match(f.run("check", "HEAD").stderr, /has no local approval/);
  const usage = JSON.parse(
    readFileSync(path.join(f.state().directory, "usage.jsonl"), "utf8"),
  );
  assert.equal(usage.head, target);
  assert.equal(usage.configuredModel, "fixture-reviewer");
  assert.equal(usage.model, "fixture-model");
  assert.equal(usage.actualModel, "fixture-model");
  assert.equal(usage.reasoningEffort, "high");
  assert.equal(usage.modelRequests, 1);
  assert.equal(usage.input, 8);
  assert.equal(usage.cachedInput, 3);
  assert.equal(usage.uncachedInput, 5);
  assert.equal(usage.output, 2);
});

test("repeat blockers pause once the same behavior is blocked twice and resume with observable cases", (t) => {
  const f = fixture(t, [blocking, resolved, blocking, resolved, approve]);
  f.put("initial-only", "initial addition\n");
  const start = f.start();
  assert.match(start.stderr, /Maintainer checkpoint required.*round-limit/);
  assert.equal(f.calls().length, 3);
  assert.deepEqual(f.state().pause.behaviors, ["round-limit"]);
  assert.match(f.run("run").stderr, /Maintainer checkpoint required/);
  assert.equal(f.calls().length, 3);
  writeFileSync(f.cases, JSON.stringify({ cases: [] }));
  assert.match(f.run("resume", f.cases).stderr, /Supply observable cases/);
  const agreed = [
    {
      behavior: "round-limit",
      scenario: "Reach five reviews.",
      expected: "Stop before resolve.",
    },
  ];
  writeFileSync(f.cases, JSON.stringify({ cases: agreed }));
  const finish = f.run("resume", f.cases);
  assert.equal(finish.status, 0, finish.stderr);
  const calls = f.calls();
  assert.equal(calls.length, 5);
  assert.match(calls[0].handoff.comparison.stat, /initial-only/);
  const { argv } = calls[3];
  assert.equal(argv[argv.indexOf("--model") + 1], "fixture-default");
  assert.equal(argv[argv.indexOf("--effort") + 1], "medium");
  assert.deepEqual(calls[3].handoff.blockingRounds, { "round-limit": 2 });
  assert.deepEqual(calls[3].handoff.checkpoints[0].cases, agreed);
  assert.deepEqual(calls[4].handoff.resolution.evidence.passed, [
    "focused test",
  ]);
  assert.deepEqual(calls[4].handoff.resolution.evidence.blocked, [
    "full suite: unavailable",
  ]);
  const { comparison, previousReview, resolution } = calls[4].handoff;
  assert.deepEqual(previousReview, {
    target: calls[2].handoff.target,
    findings: blocking.findings,
  });
  assert.equal(comparison.from, previousReview.target);
  assert.match(comparison.stat, /tracked/);
  assert.doesNotMatch(comparison.stat, /initial-only/);
  assert.equal(resolution.target, calls[4].handoff.target);
  const state = f.state();
  assert.equal(state.reviewRounds, 3);
  assert.equal(state.resolveRounds, 2);
  assert.equal(state.approved, true);
  const usage = readFileSync(path.join(state.directory, "usage.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map(JSON.parse);
  assert.deepEqual(
    usage.map(({ reasoningEffort }) => reasoningEffort),
    ["high", "medium", "high", "medium", "high"],
  );
});

test("a maintainer decision resumes by reviewing a newer tree before any resolve", (t) => {
  const f = fixture(t, [blocking, resolved, blocking, approve]);
  assert.match(f.start().stderr, /Maintainer checkpoint required/);
  appendFileSync(path.join(f.root, "tracked"), "maintainer edit\n");
  writeFileSync(
    f.cases,
    JSON.stringify({
      cases: [
        {
          behavior: "round-limit",
          scenario: "Reach the cap.",
          expected: "Stop.",
        },
      ],
      decision: "Use the existing cap for this behavior.",
    }),
  );
  assert.equal(f.run("resume", f.cases).status, 0);
  assert.equal(f.state().resolveRounds, 1);
  assert.equal(f.calls().length, 4);
  assert.equal(f.calls()[3].handoff.checkpoints.length, 1);
  assert.equal(f.calls()[3].handoff.resolution, undefined);
});

test("a resolver's checks stay with the tree captured before a later edit", (t) => {
  const f = fixture(t, [
    blocking,
    { ...resolved, lateEdit: "changed after verification\n" },
    approve,
  ]);
  const start = f.start();
  assert.equal(start.status, 0, start.stderr);
  const { target, resolution } = f.calls()[2].handoff;
  assert.equal(resolution, undefined);
  const checkedTree = f.state().resolution.target;
  assert.notEqual(checkedTree, target);
  assert.doesNotMatch(
    f.git("show", `${checkedTree}:tracked`),
    /changed after verification/,
  );
});

test("a resolver's question requires a maintainer decision", (t) => {
  const f = fixture(t, [
    blocking,
    { verdict: "needs-maintainer", reason: "Can recovery be deferred?" },
    resolved,
    approve,
  ]);
  assert.match(f.start().stderr, /Can recovery be deferred/);
  writeFileSync(
    f.cases,
    JSON.stringify({
      cases: [
        {
          behavior: "unrelated",
          scenario: "Open the app.",
          expected: "Show the editor.",
        },
      ],
    }),
  );
  assert.match(
    f.run("resume", f.cases).stderr,
    /Answer the pending maintainer question/,
  );
  assert.equal(f.calls().length, 2);
  const decision = "Keep recovery in scope.";
  writeFileSync(f.cases, JSON.stringify({ decision }));
  const resume = f.run("resume", f.cases);
  assert.equal(resume.status, 0, resume.stderr);
  assert.equal(f.calls()[2].handoff.checkpoints[0].decision, decision);
});

for (const [label, invalid, diagnostic] of [
  ["missing", {}, /missing, invalid, or mismatched/],
  [
    "wrong tree",
    { ...approve, wrongTarget: true },
    /missing, invalid, or mismatched/,
  ],
  [
    "edits during review",
    { ...approve, edit: "edited during review\n" },
    /Checkout changed during review/,
  ],
  [
    "failed evidence",
    {
      ...approve,
      evidence: { passed: [], blocked: [], failed: ["test failed"] },
    },
    /missing, invalid, or mismatched/,
  ],
]) {
  test(`stops without approval after ${label}`, (t) => {
    const f = fixture(t, [invalid, approve], 2);
    assert.match(f.start().stderr, diagnostic);
    assert.equal(f.calls().length, 1);
    assert.equal(f.state().approved, false);
    assert.equal(f.run("check").status, 1);
    const retry = f.run("run");
    assert.equal(retry.status, 0, retry.stderr);
    assert.equal(f.state().reviewRounds, 2);
  });
}

test("a resolver without a verified tree stops and preserves its edits for a fresh review", (t) => {
  const f = fixture(t, [
    blocking,
    { ...resolved, edit: "partial fix\n", omitVerifiedTree: true },
    approve,
  ]);
  assert.match(
    f.start().stderr,
    /resolve returned a missing, invalid, or mismatched/,
  );
  assert.equal(f.calls().length, 2);
  assert.equal(f.state().approved, false);
  assert.equal(f.run("run").status, 0);
  assert.equal(f.calls().length, 3);
  assert.equal(f.state().resolveRounds, 1);
  assert.match(
    readFileSync(path.join(f.root, "tracked"), "utf8"),
    /partial fix/,
  );
});

test("the cap stops before another resolve and cannot be reset by rerunning or resuming", (t) => {
  const f = fixture(t, [blocking, resolved, blocking], 2);
  assert.match(f.start().stderr, /Review cap reached \(2\)/);
  assert.match(f.run("run").stderr, /Review cap reached/);
  assert.equal(f.run("resume", f.cases).status, 1);
  assert.equal(f.calls().length, 3);
  assert.equal(f.state().reviewRounds, 2);
  assert.equal(f.state().resolveRounds, 1);
  assert.equal(f.state().approved, false);
});

test("a resolver without a working-tree change cannot spin the loop", (t) => {
  const f = fixture(t, [blocking, { verdict: "resolved" }]);
  assert.match(f.start().stderr, /did not change the working tree/);
  assert.equal(f.calls().length, 2);
  assert.equal(f.state().approved, false);
});
