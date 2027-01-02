import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(fileURLToPath(new URL("../../", import.meta.url)));
const engine = path.join(root, ".agents/engine.sh");
const fixtures = [];
afterEach(() => {
  for (const dir of fixtures.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function fixture() {
  const dir = mkdtempSync(path.join(tmpdir(), "spacory-mock-"));
  fixtures.push(dir);
  const bin = path.join(dir, "bin");
  const home = path.join(dir, "selected account");
  mkdirSync(bin);
  mkdirSync(home);
  mkdirSync(path.join(dir, "common-git"));
  // A closed PATH: real Claude, Codex, gh, git, npm and curl cannot be reached.
  for (const name of [
    "cat",
    "tr",
    "mktemp",
    "rm",
    "rmdir",
    "dirname",
    "mkdir",
    "ln",
    "cp",
    "tee",
    "mkfifo",
    "cmp",
    "readlink",
  ]) {
    const source = [`/bin/${name}`, `/usr/bin/${name}`].find(existsSync);
    assert.ok(source, `missing test utility ${name}`);
    symlinkSync(source, path.join(bin, name));
  }
  symlinkSync(process.execPath, path.join(bin, "node"));
  const mock = `#!${process.execPath}
const fs = require('node:fs');
fs.appendFileSync(process.env.CALLS, JSON.stringify({cli: require('node:path').basename(process.argv[1]), args: process.argv.slice(2), home: process.env.CODEX_HOME, pid: process.pid, ppid: process.ppid}) + '\\n');
const cli = require('node:path').basename(process.argv[1]);
const args = process.argv.slice(2);
if (cli === 'gh') {
  if (process.env.GH_REPO !== 'example-org/editor-fork' || process.env.GH_HOST !== 'github.com' ||
      process.env.GITHUB_TOKEN) process.exit(2);
  const login = process.env.MOCK_GH_ACTIVE ?? 'fork-maintainer';
  if (args[0] === 'auth' && args[1] === 'token') {
    if (process.env.GH_TOKEN) process.exit(2);
    const selected = args.includes('--user') ? args[args.indexOf('--user') + 1] : login;
    console.log('fixture-' + selected);
    process.exit(0);
  }
  const actor = process.env.GH_TOKEN?.replace(/^fixture-/, '') ?? login;
  if (args[0] === 'api' && args[1] === 'user') {
    const verified = process.env.GH_TOKEN ? process.env.MOCK_LOGIN ?? actor : actor;
    if (args.includes('.login')) console.log(verified);
    else console.log(verified + ' 42');
  }
  if (args[0] === 'api' && args[1].includes('/pulls?')) console.log('[[]]');
  if (args[0] === 'auth' && args[1] === 'git-credential') {
    console.log('username=' + actor);
    console.log('password=fake-password');
  }
  if (args[0] === 'repo') console.log(process.env.MOCK_REPO_PERMISSION ?? 'ADMIN');
  if (args[0] === 'pr') {
    if (args.includes('headRefOid,statusCheckRollup')) console.log(JSON.stringify({
      headRefOid: process.env.MOCK_CI_HEAD,
      statusCheckRollup: [{__typename: 'CheckRun', workflowName: 'CI', name: 'build-and-test',
        status: 'COMPLETED', conclusion: 'SUCCESS'}],
    }));
    else console.log('a'.repeat(40) + ' ' + 'c'.repeat(40));
  }
  process.exit(0);
}
if (cli === 'git') {
  if (args[2] === 'remote') {
    const remote = args.includes('--push') ? process.env.MOCK_PUSH_REMOTE : process.env.MOCK_FETCH_REMOTE;
    console.log(remote ?? 'https://github.com/example-org/editor-fork.git');
  }
  if (args[2] === 'rev-parse') {
    if (args.includes('--git-common-dir')) console.log(require('node:path').join(process.env.TMPDIR, 'common-git'));
    else console.log(process.env.MOCK_PR_HEAD ?? 'a'.repeat(40));
  }
  if (args[2] === 'merge-base' && args[3] !== '--is-ancestor') {
    console.log(args[3]);
  }
  if (args[2] === 'diff') console.log('changed.ts | 2 +-');
  if (args[2] === 'worktree' && args[3] === 'add') {
    const dir = require('node:path').join(args.at(-2), '.agents');
    fs.mkdirSync(dir, {recursive: true});
    for (const role of ['engineer', 'product']) {
      const file = require('node:path').join(dir, 'run-' + role + '.sh');
      fs.writeFileSync(file, ['#!/bin/bash', 'exec codex stale-runner', ''].join(String.fromCharCode(10)), {mode: 0o755});
    }
  }
  if (args[2] === 'worktree' && args[3] === 'remove') fs.rmSync(args.at(-1), {recursive: true, force: true});
  process.exit(0);
}
if (cli === 'codex' && args[0] === 'mcp') {
  console.log(process.env.MOCK_MCP_CONFIG ?? '[]');
  process.exit(0);
}
if (cli === 'codex' && args[0] === 'app-server') {
  const policy = { ...JSON.parse(process.env.MOCK_SHELL_POLICY ?? '{}'), set: {} };
  const prefix = 'shell_environment_policy.set.';
  for (const arg of args.filter(argument => argument.startsWith(prefix))) {
    const equals = arg.indexOf('=');
    policy.set[arg.slice(prefix.length, equals)] = JSON.parse(arg.slice(equals + 1));
  }
  require('node:readline').createInterface({input: process.stdin}).on('line', line => {
    const request = JSON.parse(line);
    if (request.method === 'initialize') console.log(JSON.stringify({id: request.id, result: {}}));
    const config = JSON.parse(process.env.MOCK_CODEX_CONFIG ?? '{}');
    if (request.method === 'config/read') console.log(JSON.stringify({id: request.id, result: {config: {...config, shell_environment_policy: policy}}}));
    if (request.method === 'configRequirements/read') console.log(JSON.stringify({id: request.id, result: {requirements: JSON.parse(process.env.MOCK_CODEX_REQUIREMENTS ?? 'null')}}));
    if (request.method === 'thread/start') {
      const result = {
        approvalPolicy: request.params.approvalPolicy,
        activePermissionProfile: {id: request.params.permissions},
        sandbox: {type: 'workspaceWrite', networkAccess: true},
        ...JSON.parse(process.env.MOCK_CODEX_THREAD ?? '{}'),
      };
      console.log(JSON.stringify({id: request.id, ...(process.env.MOCK_CODEX_REJECT
        ? {error: {code: -32600, message: 'invalid profile'}}
        : {result})}));
    }
  });
  return;
}
const code = Number((cli === 'claude' || cli === 'codex') ? (process.env.MOCK_EXIT || 0) : 0);
if (process.env.MOCK_GATE === '1' && (cli === 'claude' || cli === 'codex')) {
  process.stdout.write('stdout-before\\n');
  process.stderr.write('stderr-before\\n');
  process.stdin.once('data', () => {
    process.stdout.write('stdout-after\\n');
    process.stderr.write('stderr-after\\n');
    process.stdin.destroy();
    process.exitCode = code;
  });
} else if (process.env.MOCK_SIGNAL_PARENT === '1' && (cli === 'claude' || cli === 'codex')) {
  process.kill(process.ppid, 'SIGTERM');
  process.stdin.resume();
} else {
  process.stdout.write(process.env.MOCK_STDOUT || '');
  process.stderr.write(process.env.MOCK_STDERR || '');
  process.exitCode = code;
}
`;
  for (const cli of ["claude", "codex", "gh", "git"]) {
    writeFileSync(path.join(bin, cli), mock, { mode: 0o755 });
  }
  const shim = path.join(dir, "role shim.md");
  writeFileSync(shim, "Role instructions\n");
  const env = {
    PATH: bin,
    HOME: dir,
    TMPDIR: dir,
    CODEX_HOME: home,
    CALLS: path.join(dir, "calls.jsonl"),
    RESULT: path.join(dir, "result"),
    SPACORY_AGENT_ISOLATED: "1",
  };
  const run = (script, overrides = {}, args = [], adapter = engine) =>
    spawnSync(
      "/bin/bash",
      [
        "-c",
        `set -euo pipefail\nsource "$1"\n${script}`,
        "test",
        adapter,
        ...args,
      ],
      {
        cwd: root,
        env: { ...env, ...overrides },
        encoding: "utf8",
        timeout: 10000,
      },
    );
  const rawCalls = () =>
    existsSync(env.CALLS)
      ? readFileSync(env.CALLS, "utf8")
          .trim()
          .split("\n")
          .filter(Boolean)
          .map(JSON.parse)
      : [];
  const calls = () =>
    rawCalls().filter(
      (call) => call.cli !== "codex" || call.args[0] === "exec",
    );
  return { dir, bin, shim, env, run, calls, rawCalls };
}

const save = `printf '%s\\0' "$SPACORY_AGENT_RESULT_PROVIDER" "$SPACORY_AGENT_RESULT_MODEL" "$SPACORY_AGENT_RESULT_ROLE" "$SPACORY_AGENT_RESULT_MODE" "$SPACORY_AGENT_RESULT_STATUS" "$SPACORY_AGENT_RESULT_EXIT_CODE" "$SPACORY_AGENT_RESULT_STDOUT" "$SPACORY_AGENT_RESULT_STDERR" > "$RESULT"`;
function launch(
  f,
  overrides = {},
  setup = "",
  permission = "acceptEdits",
  shim = f.shim,
  adapter = engine,
) {
  const selected = setup.match(
    /configure_agent (product|engineer|reviewer) (\w+)/,
  );
  const taskRole =
    selected?.[1] === "reviewer" ? "engineer" : selected?.[1] || "engineer";
  const taskMode = selected?.[2] || "implement";
  const task = `/${taskRole}-agent ${taskMode} 14\n\ntask with 'quotes'\nnext line`;
  const process = f.run(
    `${setup}\nrc=0\nlaunch_agent "$2" "$3" "$4" || rc=$?\n${save}\nexit "$rc"`,
    overrides,
    [task, shim, permission],
    adapter,
  );
  return {
    ...process,
    result: readFileSync(f.env.RESULT, "utf8").split("\0").slice(0, -1),
  };
}

test("Claude keeps exact output and raw exit status with the MCP restriction", () => {
  const f = fixture();
  const r = launch(f, {
    AGENT_MODEL: "sonnet",
    AGENT_EFFORT: "medium",
    MOCK_STDOUT: "answer\n\n",
    MOCK_STDERR: "warning\n",
  });
  assert.equal(r.status, 0);
  const [flag, prompt, ...options] = f.calls()[0].args;
  assert.equal(flag, "-p");
  assert.ok(
    prompt.endsWith(
      "/engineer-agent implement 14\n\ntask with 'quotes'\nnext line",
    ),
  );
  assert.deepEqual(options, [
    "--append-system-prompt-file",
    f.shim,
    "--permission-mode",
    "acceptEdits",
    "--strict-mcp-config",
    "--model",
    "sonnet",
    "--effort",
    "medium",
  ]);
  assert.deepEqual(r.result, [
    "claude",
    "sonnet",
    "engineer",
    "implement",
    "success",
    "0",
    "answer\n\n",
    "warning\n",
  ]);
  assert.equal(r.stdout, "answer\n\n");
  assert.equal(r.stderr, "warning\n");
  assert.ok(
    !readdirSync(f.dir).some((name) =>
      name.startsWith("spacory-agent-result."),
    ),
  );
});

test("Claude forwards custom permission modes and leaves model/effort unset by default", () => {
  const f = fixture();
  assert.equal(launch(f, {}, "", "plan").status, 0);
  assert.deepEqual(f.calls()[0].args.slice(4), [
    "--permission-mode",
    "plan",
    "--strict-mcp-config",
  ]);
});

test("provider and model resolve by mode, role, global settings, and defaults", () => {
  const f = fixture();
  const global = {
    AGENT_PROVIDER: "codex",
    AGENT_MODEL: "global",
    AGENT_EFFORT: "low",
  };
  const role = {
    ...global,
    AGENT_PRODUCT_PROVIDER: "claude",
    AGENT_PRODUCT_MODEL: "role",
  };
  const mode = {
    ...role,
    AGENT_PRODUCT_TRIAGE_PROVIDER: "codex",
    AGENT_PRODUCT_TRIAGE_MODEL: "mode",
  };
  for (const [env, provider, model, effort] of [
    [mode, "codex", "mode", "low"],
    [role, "claude", "role", "low"],
    [global, "codex", "global", "low"],
    [{}, "claude", "", undefined],
  ]) {
    const r = launch(f, env, "configure_agent product triage");
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.result.slice(0, 4), [
      provider,
      model,
      "product",
      "triage",
    ]);
    const { cli, args } = f.calls().at(-1);
    assert.equal(cli, provider);
    if (effort) {
      assert.equal(args[args.indexOf("--effort") + 1], effort);
    } else {
      assert.ok(!args.includes("--effort"));
    }
  }
});

test("Engineer and Reviewer share effort unless review overrides it", () => {
  const f = fixture();
  const settings = {
    AGENT_ENGINEER_PROVIDER: "codex",
    AGENT_REVIEWER_MODEL: "review-model",
    AGENT_EFFORT: "medium",
    REVIEWER_EFFORT: "high",
  };
  for (const mode of ["implement", "resolve", "reconcile"]) {
    const r = launch(f, settings, `configure_agent engineer ${mode}`);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.result.slice(0, 4), ["codex", "", "engineer", mode]);
    const { args } = f.calls().at(-1);
    assert.equal(args[args.indexOf("--effort") + 1], "medium");
  }
  for (const [override, effort] of [
    ["high", "high"],
    ["", "medium"],
  ]) {
    const r = launch(
      f,
      { ...settings, REVIEWER_EFFORT: override },
      "configure_agent reviewer review",
    );
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.result.slice(0, 4), [
      "claude",
      "review-model",
      "reviewer",
      "review",
    ]);
    const { args } = f.calls().at(-1);
    assert.equal(args[args.indexOf("--effort") + 1], effort);
  }
});

for (const permission of ["acceptEdits", "bypassPermissions"]) {
  test(`Codex loads canonical instructions and maps ${permission} with explicit account`, () => {
    const f = fixture();
    const r = launch(
      f,
      {
        AGENT_PROVIDER: "codex",
        AGENT_MODEL: "selected-model",
        AGENT_EFFORT: "medium",
      },
      "configure_agent engineer implement",
      permission,
    );
    assert.equal(r.status, 0);
    const call = f.calls()[0];
    assert.equal(call.home, f.env.CODEX_HOME);
    assert.equal(call.args[0], "exec");
    assert.ok(
      call.args[1].startsWith("Role instructions\n\nCanonical instructions"),
    );
    assert.ok(
      call.args[1].includes("BEGIN .agents/skills/engineer-agent/SKILL.md"),
    );
    assert.ok(
      call.args[1].includes(
        readFileSync(
          path.join(root, ".agents/skills/engineer-agent/SKILL.md"),
          "utf8",
        ).trimEnd(),
      ),
    );
    assert.ok(
      call.args[1].endsWith(
        "/engineer-agent implement 14\n\ntask with 'quotes'\nnext line",
      ),
    );
    assert.deepEqual(call.args.slice(2, 15), [
      "-C",
      root,
      "--skip-git-repo-check",
      "--disable",
      "apps",
      "--disable",
      "plugins",
      "-c",
      "allow_login_shell=false",
      "-m",
      "selected-model",
      "--effort",
      "medium",
    ]);
    assert.deepEqual(
      call.args.slice(15),
      permission === "acceptEdits"
        ? [
            "-c",
            "approval_policy=never",
            "--sandbox",
            "workspace-write",
            "-c",
            "sandbox_workspace_write.network_access=true",
          ]
        : [
            "-c",
            "approval_policy=never",
            "--dangerously-bypass-approvals-and-sandbox",
          ],
    );
  });
}

test("clearing effort overrides omits the Codex effort flag on resume", () => {
  const f = fixture();
  const session = "951bd111-72e7-489f-a22d-2dcb6bff6cc1";
  const r = f.run(
    `configure_agent reviewer review
launch_agent '/engineer-agent review 14' "$2" acceptEdits
unset AGENT_EFFORT REVIEWER_EFFORT
SPACORY_AGENT_RESUME_ID="$3"
launch_agent '/engineer-agent review 14' "$2" acceptEdits`,
    {
      AGENT_PROVIDER: "codex",
      AGENT_EFFORT: "low",
      REVIEWER_EFFORT: "high",
    },
    [f.shim, session],
  );
  assert.equal(r.status, 0, r.stderr);
  const [fresh, resumed] = f.calls();
  assert.equal(fresh.args[fresh.args.indexOf("--effort") + 1], "high");
  assert.equal(resumed.args[resumed.args.indexOf("resume") + 1], session);
  assert.ok(!resumed.args.includes("--effort"));
});

for (const [resumed, source, settings] of [
  [
    false,
    "account",
    { MOCK_CODEX_CONFIG: '{"default_permissions":"git runner"}' },
  ],
  [
    true,
    "account",
    { MOCK_CODEX_CONFIG: '{"default_permissions":"git runner"}' },
  ],
  [
    true,
    "managed",
    { MOCK_CODEX_REQUIREMENTS: '{"defaultPermissions":"git runner"}' },
  ],
]) {
  test(`Codex explicitly selects the ${source} native profile for a ${resumed ? "resumed" : "fresh"} session`, () => {
    const f = fixture();
    const session = "951bd111-72e7-489f-a22d-2dcb6bff6cc1";
    const result = launch(
      f,
      {
        AGENT_PROVIDER: "codex",
        REVIEWER_EFFORT: resumed ? "high" : "",
        SPACORY_AGENT_RESUME_ID: resumed ? session : "",
        ...settings,
      },
      "configure_agent reviewer review",
    );
    assert.equal(result.status, 0, result.stderr);
    const args = f.calls().at(-1).args;
    const permissions = [
      "-c",
      "approval_policy=never",
      "-c",
      'default_permissions="git runner"',
    ];
    if (resumed) {
      assert.deepEqual(args.slice(0, 9), [
        "exec",
        "-C",
        root,
        ...permissions,
        "resume",
        session,
      ]);
      assert.deepEqual(args.slice(-2), ["--effort", "high"]);
    } else {
      assert.deepEqual(args.slice(-4), permissions);
      assert.ok(!args.includes("--effort"));
    }
    assert.ok(!args.includes("--sandbox"));
    assert.ok(!args.includes("sandbox_workspace_write.network_access=true"));
    assert.ok(!args.includes("--dangerously-bypass-approvals-and-sandbox"));
  });
}

for (const [name, overrides, mode, message] of [
  [
    "missing profile",
    { MOCK_CODEX_REJECT: "1" },
    "acceptEdits",
    /rejected the selected/,
  ],
  [
    "mixed sandbox mode",
    {
      MOCK_CODEX_CONFIG:
        '{"default_permissions":"runner","sandbox_mode":"workspace-write"}',
    },
    "acceptEdits",
    /remove legacy/,
  ],
  [
    "mixed workspace settings",
    {
      MOCK_CODEX_CONFIG:
        '{"default_permissions":"runner","sandbox_workspace_write":{}}',
    },
    "acceptEdits",
    /remove legacy/,
  ],
  ["bypass", {}, "bypassPermissions", /use acceptEdits/],
  [
    "network disabled",
    {
      MOCK_CODEX_THREAD:
        '{"sandbox":{"type":"workspaceWrite","networkAccess":false}}',
    },
    "acceptEdits",
    /network access/,
  ],
  [
    "unrestricted filesystem",
    { MOCK_CODEX_THREAD: '{"sandbox":{"type":"dangerFullAccess"}}' },
    "acceptEdits",
    /restricted workspace writes/,
  ],
  [
    "managed approval required",
    { MOCK_CODEX_REQUIREMENTS: '{"allowedApprovalPolicies":["on-request"]}' },
    "acceptEdits",
    /must allow approval_policy=never/,
  ],
  [
    "approval required",
    { MOCK_CODEX_THREAD: '{"approvalPolicy":"on-request"}' },
    "acceptEdits",
    /approval_policy=never/,
  ],
]) {
  test(`Codex rejects incompatible native permissions: ${name}`, () => {
    const f = fixture();
    const result = launch(
      f,
      {
        AGENT_PROVIDER: "codex",
        MOCK_CODEX_CONFIG: '{"default_permissions":"runner"}',
        ...overrides,
      },
      "configure_agent engineer implement",
      mode,
    );
    assert.equal(result.status, 1);
    assert.match(result.stderr, message);
    assert.ok(!f.calls().some(({ args }) => args[0] === "exec"));
  });
}

for (const [env, permission, message] of [
  [{ AGENT_PROVIDER: "invalid" }, "acceptEdits", "unknown agent provider"],
  [
    { AGENT_PROVIDER: "codex", CODEX_HOME: "" },
    "acceptEdits",
    "set CODEX_HOME explicitly",
  ],
  [
    { AGENT_PROVIDER: "codex", CODEX_HOME: "relative" },
    "acceptEdits",
    "absolute path",
  ],
  [
    {
      AGENT_PROVIDER: "codex",
      CODEX_HOME: "/nonexistent-spacory-test-account",
    },
    "acceptEdits",
    "existing accessible directory",
  ],
  [{ AGENT_PROVIDER: "codex" }, "plan", "unsupported Codex permission"],
]) {
  test(`preflight rejects ${message} without launching CLI`, () => {
    const f = fixture();
    const r = launch(f, env, "", permission);
    assert.equal(r.status, 1);
    assert.equal(r.result[4], "configuration_error");
    assert.ok(r.stderr.includes(message));
    assert.deepEqual(f.calls(), []);
  });
}

test("missing CLI, missing shim, invalid role/mode and bad interface fail before launch", () => {
  for (const type of ["cli", "shim", "role", "arguments"]) {
    const f = fixture();
    if (type === "cli") rmSync(path.join(f.bin, "claude"));
    if (type === "role" || type === "arguments") {
      const command =
        type === "role" ? "configure_agent engineer nonsense" : "launch_agent";
      const r = f.run(`rc=0; ${command} || rc=$?\n${save}\nexit "$rc"`);
      assert.equal(r.status, 1);
    } else {
      const r = launch(
        f,
        {},
        "",
        "acceptEdits",
        type === "shim" ? path.join(f.dir, "absent") : f.shim,
      );
      assert.equal(r.status, 1);
      assert.equal(r.result[4], "configuration_error");
    }
    assert.deepEqual(f.calls(), []);
  }
});

for (const provider of ["claude", "codex"]) {
  for (const [stderr, status] of [
    ["Authentication failed: invalid API key\n", "authentication_error"],
    ["Not logged in\n", "authentication_error"],
    ["Error loading config: invalid model\n", "configuration_error"],
    ["unexpected argument '--bad'\n", "configuration_error"],
    ["network connection reset\n", "execution_error"],
  ]) {
    test(`${provider}: ${status} retains process exit 23`, () => {
      const f = fixture();
      const r = launch(f, {
        AGENT_PROVIDER: provider,
        MOCK_EXIT: "23",
        MOCK_STDERR: stderr,
      });
      assert.equal(r.status, 23);
      assert.equal(r.result[4], status);
      assert.equal(r.result[5], "23");
      assert.equal(r.stderr, stderr);
    });
  }
}

test("success is not confused with diagnostic-like agent prose; stdout failures classify", () => {
  const f = fixture();
  assert.equal(
    launch(f, { MOCK_STDOUT: "not logged in" }).result[4],
    "success",
  );
  assert.equal(
    launch(f, { MOCK_STDOUT: "authentication_error", MOCK_EXIT: "7" })
      .result[4],
    "authentication_error",
  );
});

const conventions = "skills/spacory-conventions/SKILL.md";
const verify = "skills/spacory-verify/SKILL.md";
const notify = "skills/spacory-notify/SKILL.md";
const memory = "skills/product-agent/references/memory.md";
const issueWriting = "skills/product-agent/references/issue-writing.md";
const reviewer = "instructions/reviewer.md";
const modeContracts = [
  ["product", "cycle", [memory, issueWriting, conventions, verify]],
  ["product", "acceptance", [conventions]],
  ["product", "clarify", [memory]],
  ["product", "triage", [memory, issueWriting, conventions, verify]],
  ["engineer", "implement", [conventions, verify]],
  ["engineer", "review", [reviewer, conventions, verify]],
  ["engineer", "resolve", [conventions, verify]],
  ["engineer", "reconcile", [conventions, verify]],
  ["engineer", "clarify", [conventions]],
];

function assertContracts(prompt, runner, mode, extras) {
  const skill = `skills/${runner}-agent`;
  const paths = [
    `${skill}/SKILL.md`,
    `${skill}/references/${mode}.md`,
    ...extras,
    notify,
  ];
  assert.deepEqual(
    [...prompt.matchAll(/^BEGIN \.agents\/([^\n]+\.md)$/gm)].map(
      (match) => match[1],
    ),
    paths,
  );
  for (const file of paths) {
    const content = readFileSync(
      path.join(root, ".agents", file),
      "utf8",
    ).trimEnd();
    assert.ok(
      prompt.includes(`BEGIN .agents/${file}\n${content}\nEND .agents/${file}`),
      file,
    );
  }
  const role = mode === "review" ? "reviewer" : runner;
  assert.ok(prompt.includes(`role=${role} mode=${mode}`));
}

for (const [runner, mode, extras] of modeContracts) {
  for (const provider of ["claude", "codex"]) {
    test(`${runner} ${mode}: the ${provider} runner sends exactly the selected contracts`, () => {
      const f = fixture();
      const args =
        mode === "cycle" ? [] : mode === "implement" ? ["14"] : [mode, "14"];
      const mockExit = mode === "cycle" || mode === "implement" ? 19 : 0;
      const r = spawnSync(
        "/bin/bash",
        [path.join(root, `.agents/run-${runner}.sh`), ...args],
        {
          cwd: f.dir,
          env: {
            ...f.env,
            AGENT_PROVIDER: provider,
            MOCK_EXIT: String(mockExit),
          },
          encoding: "utf8",
          timeout: 10000,
        },
      );
      assert.equal(r.status, mockExit, r.stderr);
      const call = f.calls().find((c) => c.cli === provider);
      assert.ok(call);
      const prompt = call.args[1];
      assertContracts(prompt, runner, mode, extras);
      assert.ok(
        prompt.includes(
          `\n/${runner}-agent ${mode}${mode === "cycle" ? "" : " 14"}\n`,
        ),
      );
      const fetches = f
        .calls()
        .filter((c) => c.cli === "git" && c.args[2] === "fetch");
      if (mode === "review" || mode === "acceptance") {
        assert.equal(fetches.length, 1);
        assert.equal(fetches[0].args.at(-1), "refs/pull/14/head");
        assert.ok(prompt.includes(`**Head:** ${"a".repeat(40)}`));
        assert.ok(prompt.includes(`${"c".repeat(40)}...${"a".repeat(40)}`));
        assert.ok(
          f.calls().findIndex((c) => c.args[2] === "fetch") <
            f.calls().findIndex((c) => c.cli === provider),
        );
      } else {
        assert.deepEqual(fetches, []);
      }
    });
  }
}

test("GitHub API and credential helper keep the pinned account after an active login change", () => {
  const f = fixture();
  const r = f.run(
    `require_spacory_github "$PWD"
export MOCK_GH_ACTIVE=someone-else
require_spacory_github "$PWD"
gh api user --jq .login
gh auth git-credential get
test -z "\${GH_TOKEN+x}"`,
    {},
    [],
    path.join(root, ".agents/github.sh"),
  );
  assert.equal(r.status, 0, r.stderr);
  assert.equal(
    r.stdout,
    "fork-maintainer\nusername=fork-maintainer\npassword=fake-password\n",
  );
});

test("GitHub preflight supports a fork origin and a deployment-selected account", () => {
  const f = fixture();
  const r = f.run(
    `require_spacory_github "$PWD"
printf '%s\\n' "$GH_REPO"
gh api user --jq .login`,
    {
      GH_REPO: "upstream/other-repo",
      MOCK_GH_ACTIVE: "another-account",
      MOCK_PUSH_REMOTE: "https://github.com/Example-Org/Editor-Fork",
      SPACORY_GITHUB_LOGIN: "deployment-maintainer",
    },
    [],
    path.join(root, ".agents/github.sh"),
  );
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "example-org/editor-fork\ndeployment-maintainer\n");
});

test("Git uses the pinned credential helper after a provider shell rewrites PATH", () => {
  const f = fixture();
  const scripts = path.join(f.dir, "reviewer's scripts");
  cpSync(path.join(root, ".agents/bin"), path.join(scripts, "bin"), {
    recursive: true,
  });
  const auth = path.join(scripts, "github.sh");
  cpSync(path.join(root, ".agents/github.sh"), auth);
  cpSync(
    path.join(root, ".agents/pr-state.mjs"),
    path.join(scripts, "pr-state.mjs"),
  );
  const git = spawnSync("/bin/bash", ["-c", "type -P git"], {
    encoding: "utf8",
    timeout: 10000,
  });
  assert.equal(git.status, 0, git.stderr);
  const r = f.run(
    `require_spacory_github "$PWD"
export PATH="$2" MOCK_GH_ACTIVE=someone-else
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null
cd "$TMPDIR"
gh api user --jq .login
printf 'protocol=https\\nhost=github.com\\n\\n' | "$3" credential fill`,
    {},
    [f.bin, git.stdout.trim()],
    auth,
  );
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^someone-else\n/);
  assert.match(r.stdout, /^username=fork-maintainer$/m);
});

for (const [role, mode] of [
  ["engineer", "review"],
  ["product", "acceptance"],
]) {
  test(`${role} isolation keeps the current revision gate with an older runner in the worktree`, () => {
    const f = fixture();
    const r = spawnSync(
      "/bin/bash",
      [path.join(root, `.agents/run-${role}.sh`), mode, "14"],
      {
        cwd: root,
        env: {
          ...f.env,
          SPACORY_AGENT_ISOLATED: "",
          SPACORY_AGENT_HEAD: "b".repeat(40),
          SPACORY_AGENT_BASE: "c".repeat(40),
        },
        encoding: "utf8",
        timeout: 10000,
      },
    );
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /moved before review/);
    const fetch = f.calls().find((c) => c.args.at(-1) === "refs/pull/14/head");
    assert.ok(fetch);
    assert.match(
      path.relative(f.dir, fetch.args[1]),
      /^spacory-agent-worktrees\//,
    );
    assert.ok(!f.calls().some((c) => c.cli === "codex" || c.cli === "claude"));
  });
}

for (const [runner, mode, provider, extras] of [
  ["engineer", "review", "claude", [reviewer, conventions, verify]],
  ["product", "acceptance", "codex", [conventions]],
]) {
  test(`${provider} receives ${mode} instructions in the isolated worktree`, () => {
    const f = fixture();
    const r = spawnSync(
      "/bin/bash",
      [path.join(root, `.agents/run-${runner}.sh`), mode, "14"],
      {
        cwd: root,
        env: {
          ...f.env,
          SPACORY_AGENT_ISOLATED: "",
          AGENT_PROVIDER: provider,
        },
        encoding: "utf8",
        timeout: 10000,
      },
    );
    assert.equal(r.status, 0, r.stderr);
    const fetch = f.calls().find((c) => c.args.at(-1) === "refs/pull/14/head");
    assert.match(
      path.relative(f.dir, fetch.args[1]),
      /^spacory-agent-worktrees\//,
    );
    const invocation = f.calls().find((c) => c.cli === provider);
    assertContracts(invocation.args[1], runner, mode, extras);
    if (provider === "codex") {
      assert.equal(
        invocation.args[invocation.args.indexOf("-C") + 1],
        fetch.args[1],
      );
    }
    assert.ok(!existsSync(fetch.args[1]));
  });
}

for (const [label, reviewedBase] of [
  ["the same base", "c".repeat(40)],
  ["a retargeted PR", "d".repeat(40)],
  ["an unknown previous base", ""],
]) {
  test(`re-review chooses the pinned range for ${label} and passes only current CI evidence`, () => {
    const f = fixture();
    const head = "a".repeat(40);
    const previous = "b".repeat(40);
    const base = "c".repeat(40);
    const fallback = reviewedBase !== base;
    const r = spawnSync(
      "/bin/bash",
      [path.join(root, ".agents/run-engineer.sh"), "review", "14"],
      {
        cwd: root,
        env: {
          ...f.env,
          SPACORY_AGENT_HEAD: head,
          SPACORY_AGENT_BASE: base,
          SPACORY_AGENT_PREVIOUS_HEAD: previous,
          SPACORY_AGENT_PREVIOUS_BASE: reviewedBase,
          MOCK_CI_HEAD: fallback ? previous : head,
        },
        encoding: "utf8",
        timeout: 10000,
      },
    );
    assert.equal(r.status, 0, r.stderr);
    const range = fallback ? `${base}...${head}` : `${previous}..${head}`;
    const diff = f.calls().find((call) => call.args[2] === "diff");
    const prompt = f.calls().find((call) => call.cli === "claude").args[1];
    assert.deepEqual(diff.args.slice(3), ["--stat=100,72,12", range, "--"]);
    assert.ok(prompt.includes(`Pinned review range: ${range}.`));
    assert.ok(prompt.includes(`Base: ${base}.`));
    assert.ok(prompt.includes("changed.ts | 2 +-"));
    assert.equal(
      prompt.includes("has passing GitHub CI and checks"),
      !fallback,
    );
  });
}

test("Codex disables configured MCP servers, including GitHub aliases", () => {
  const f = fixture();
  const r = launch(
    f,
    {
      AGENT_PROVIDER: "codex",
      SPACORY_GH_BIN: path.join(f.bin, "gh"),
      SPACORY_GH_LOGIN: "fixture-login",
      GH_HOST: "github.com",
      GH_REPO: "example-org/editor-fork",
      GH_CONFIG_DIR: f.env.HOME,
      SPACORY_GIT_HELPER_CONFIG: "fixture-helper",
      GIT_CONFIG_PARAMETERS: "unrelated-git-config",
      MOCK_SHELL_POLICY: JSON.stringify({ include_only: ["*"] }),
      MOCK_MCP_CONFIG: JSON.stringify([
        { name: "github", enabled: true },
        { name: "other-name", enabled: true },
        { name: "already-disabled", enabled: false },
      ]),
    },
    "configure_agent engineer implement",
  );
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(
    f.rawCalls().map((call) => call.args[0]),
    ["mcp", "app-server", "exec"],
  );
  assert.ok(f.calls()[0].args.includes("mcp_servers.github.enabled=false"));
  assert.ok(f.calls()[0].args.includes("mcp_servers.other-name.enabled=false"));
  const config = f.calls()[0].args;
  for (const [key, value] of Object.entries({
    PATH: f.bin,
    SPACORY_GH_BIN: path.join(f.bin, "gh"),
    SPACORY_GH_LOGIN: "fixture-login",
    GH_HOST: "github.com",
    GH_REPO: "example-org/editor-fork",
    GH_CONFIG_DIR: f.env.HOME,
    GIT_CONFIG_PARAMETERS: "fixture-helper",
  })) {
    assert.ok(
      config.includes(
        `shell_environment_policy.set.${key}=${JSON.stringify(value)}`,
      ),
    );
  }
  assert.ok(
    config.includes("shell_environment_policy.experimental_use_profile=false"),
  );
  assert.ok(
    config.every((argument) => !argument.includes("unrelated-git-config")),
  );
});

for (const [label, policy] of [
  ["legacy include-only policy", { include_only: ["PATH", "HOME"] }],
  ["named include filters", { filters: { PATH: "include", HOME: "include" } }],
]) {
  test(`Codex rejects a ${label} that removes its GitHub route before inference`, () => {
    const f = fixture();
    const r = launch(
      f,
      {
        AGENT_PROVIDER: "codex",
        SPACORY_GH_BIN: path.join(f.bin, "gh"),
        SPACORY_GH_LOGIN: "fixture-login",
        GH_HOST: "github.com",
        GH_REPO: "example-org/editor-fork",
        SPACORY_GIT_HELPER_CONFIG: "fixture-helper",
        MOCK_SHELL_POLICY: JSON.stringify(policy),
      },
      "configure_agent engineer implement",
    );
    assert.equal(r.status, 1, r.stderr);
    assert.equal(r.result[4], "configuration_error");
    assert.match(r.stderr, /required routing variable/);
    assert.deepEqual(
      f.rawCalls().map((call) => call.args[0]),
      ["mcp", "app-server"],
    );
  });
}

test("Codex stops before inference when MCP configuration cannot be listed", () => {
  const f = fixture();
  const r = launch(
    f,
    {
      AGENT_PROVIDER: "codex",
      MOCK_MCP_CONFIG: "invalid JSON",
    },
    "configure_agent engineer implement",
  );
  assert.equal(r.status, 1);
  assert.equal(r.result[4], "configuration_error");
  assert.deepEqual(
    f.rawCalls().map((call) => call.args[0]),
    ["mcp"],
  );
});

test("runner preflight errors precede GitHub/worktree operations", () => {
  const f = fixture();
  const r = spawnSync(
    "/bin/bash",
    [path.join(root, ".agents/run-engineer.sh"), "review", "14"],
    {
      cwd: root,
      env: { ...f.env, AGENT_REVIEWER_PROVIDER: "codex", CODEX_HOME: "" },
      encoding: "utf8",
      timeout: 10000,
    },
  );
  assert.equal(r.status, 1);
  assert.deepEqual(f.calls(), []);
});

for (const [overrides, error] of [
  [
    { MOCK_LOGIN: "other-account" },
    /could not verify the selected GitHub CLI login/,
  ],
  [{ MOCK_REPO_PERMISSION: "READ" }, /needs write access/],
  [
    { MOCK_PUSH_REMOTE: "https://github.com/other/spacory.git" },
    /origin fetch and push/,
  ],
  [
    { SPACORY_GH_REPO: "different-org/different-fork" },
    /origin changed during the orchestration run/,
  ],
  [{ SPACORY_AGENT_HEAD: "b".repeat(40) }, /moved before review/],
]) {
  test(`review runner stops before the provider when it detects ${error.source}`, () => {
    const f = fixture();
    const r = spawnSync(
      "/bin/bash",
      [path.join(root, ".agents/run-engineer.sh"), "review", "14"],
      {
        cwd: root,
        env: {
          ...f.env,
          GH_REPO: "other/spacory",
          GH_HOST: "example.com",
          GH_TOKEN: "ignored",
          GITHUB_TOKEN: "ignored",
          ...overrides,
        },
        encoding: "utf8",
        timeout: 10000,
      },
    );
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, error);
    assert.ok(!f.calls().some((c) => c.cli === "claude" || c.cli === "codex"));
  });
}

test("installer requires an explicit account; link/copy installation is isolated and repeatable", () => {
  const f = fixture();
  const installer = path.join(root, ".agents/codex/install-prompts.sh");
  const run = (env, args = []) =>
    spawnSync("/bin/bash", [installer, ...args], {
      env: { ...f.env, ...env },
      encoding: "utf8",
      timeout: 10000,
    });
  assert.equal(run({ CODEX_HOME: "" }).status, 1);
  assert.ok(!existsSync(path.join(f.env.HOME, ".codex")));
  assert.equal(run({}).status, 0);
  assert.equal(run({}).status, 0);
  for (const name of ["product", "engineer"]) {
    const installed = path.join(f.env.CODEX_HOME, `prompts/${name}-agent.md`);
    assert.equal(
      readFileSync(installed, "utf8"),
      readFileSync(
        path.join(root, `.agents/codex/prompts/${name}-agent.md`),
        "utf8",
      ),
    );
    rmSync(installed);
  }
  assert.equal(run({}, ["--copy"]).status, 0);
  assert.equal(run({}, ["--copy"]).status, 0);
  assert.equal(run({}, ["--bogus"]).status, 2);
  assert.deepEqual(f.calls(), []);
});

test("Claude skills and legacy Codex contract paths link to the canonical skills", () => {
  for (const name of [
    "product-agent",
    "engineer-agent",
    "spacory-conventions",
    "spacory-verify",
    "spacory-notify",
  ]) {
    const claudeLink = path.join(root, ".claude/skills", name);
    const legacyCodexLink = path.join(
      root,
      ".agents/instructions",
      `${name}.md`,
    );
    const canonical = path.join(root, ".agents/skills", name, "SKILL.md");
    assert.ok(!path.isAbsolute(readlinkSync(claudeLink)));
    assert.ok(!path.isAbsolute(readlinkSync(legacyCodexLink)));
    assert.equal(realpathSync(path.join(claudeLink, "SKILL.md")), canonical);
    assert.equal(realpathSync(legacyCodexLink), canonical);
  }
});

test("interactive entry points resolve each mode and its linked contracts", () => {
  for (const [runner, mode, extras] of modeContracts) {
    const skill = `${runner}-agent`;
    const base = path.join(root, ".agents/skills", skill);
    const claude = path.join(root, ".claude/skills", skill);
    const ref = `references/${mode}.md`;
    const codex = readFileSync(
      path.join(root, ".agents/codex/prompts", `${skill}.md`),
      "utf8",
    );
    assert.ok(codex.includes(`.agents/skills/${skill}/SKILL.md`));
    assert.ok(codex.includes("$ARGUMENTS"));
    assert.equal(realpathSync(path.join(claude, ref)), path.join(base, ref));

    // Both interactive entry points follow links from the canonical SKILL.md.
    const roleFile = path.join(base, "SKILL.md");
    const notifyFile = path.join(root, ".agents", notify);
    const roleText = readFileSync(roleFile, "utf8");
    assert.ok(roleText.includes(`[${mode}](${ref})`));
    assert.ok(roleText.includes(path.relative(base, notifyFile)));
    const pending = [path.join(base, ref)];
    const seen = new Set([...pending, roleFile, notifyFile]);
    while (pending.length) {
      const current = pending.pop();
      const content = readFileSync(current, "utf8");
      for (const [, link] of content.matchAll(
        /\]\(([^)#]+\.md)(?:#[^)]*)?\)/g,
      )) {
        const target = path.resolve(path.dirname(current), link);
        assert.ok(existsSync(target), `${current} links to missing ${target}`);
        if (seen.has(target) || !target.startsWith(path.join(root, ".agents/")))
          continue;
        seen.add(target);
        pending.push(target);
      }
    }
    assert.deepEqual(
      [...seen].sort(),
      [
        roleFile,
        path.join(base, ref),
        notifyFile,
        ...extras.map((file) => path.join(root, ".agents", file)),
      ].sort(),
    );
  }
});

test("generated provider command rules match the command policy", () => {
  const r = spawnSync(
    process.execPath,
    [path.join(root, ".agents/sync-command-policy.mjs"), "--check"],
    { encoding: "utf8", timeout: 10000 },
  );
  assert.equal(r.status, 0, r.stderr);
});

test("provider selection can change between launches in the same shell", () => {
  const f = fixture();
  const r = f.run(
    `launch_agent task "$2" acceptEdits\nAGENT_PROVIDER=codex\nconfigure_agent engineer implement\nlaunch_agent task "$2" acceptEdits\n${save}`,
    {},
    [f.shim],
  );
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(
    f.calls().map((c) => c.cli),
    ["claude", "codex"],
  );
});

test("stdout and stderr stream before the mock CLI is allowed to finish", async () => {
  const f = fixture();
  const child = spawn(
    "/bin/bash",
    [
      "-c",
      `set -euo pipefail
source "$1"
rc=0
launch_agent task "$2" acceptEdits || rc=$?
${save}
exit "$rc"`,
      "stream-test",
      engine,
      f.shim,
    ],
    {
      cwd: root,
      env: { ...f.env, MOCK_GATE: "1", MOCK_EXIT: "17" },
    },
  );
  let stdout = "";
  let stderr = "";
  let released = false;
  const release = () => {
    if (
      !released &&
      stdout.includes("stdout-before\n") &&
      stderr.includes("stderr-before\n")
    ) {
      released = true;
      child.stdin.end("continue\n");
    }
  };
  child.stdout.on("data", (data) => {
    stdout += data;
    release();
  });
  child.stderr.on("data", (data) => {
    stderr += data;
    release();
  });
  const timer = setTimeout(() => child.kill("SIGKILL"), 10000);
  try {
    const code = await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });
    assert.ok(
      released,
      "both streams must arrive while the CLI is waiting for input",
    );
    assert.equal(code, 17);
    const result = readFileSync(f.env.RESULT, "utf8").split("\0");
    assert.equal(stdout, "stdout-before\nstdout-after\n");
    assert.equal(stderr, "stderr-before\nstderr-after\n");
    assert.equal(result[6], stdout);
    assert.equal(result[7], stderr);
    assert.ok(
      !readdirSync(f.dir).some((name) =>
        name.startsWith("spacory-agent-result."),
      ),
    );
  } finally {
    clearTimeout(timer);
  }
});

test("capture cleans up on interruption and preserves caller traps", () => {
  const f = fixture();
  const trapResult = path.join(f.dir, "caller-trap");
  const r = f.run(
    `trap 'printf caller-exit > "$TRAP_RESULT"' EXIT
trap ':' TERM
trap -p EXIT TERM > "$TMPDIR/traps-before"
rc=0
launch_agent task "$2" acceptEdits || rc=$?
trap -p EXIT TERM > "$TMPDIR/traps-after"
${save}
exit "$rc"`,
    { MOCK_SIGNAL_PARENT: "1", TRAP_RESULT: trapResult },
    [f.shim],
  );
  assert.equal(r.status, 143, r.stderr);
  assert.equal(readFileSync(trapResult, "utf8"), "caller-exit");
  assert.equal(
    readFileSync(path.join(f.dir, "traps-before"), "utf8"),
    readFileSync(path.join(f.dir, "traps-after"), "utf8"),
  );
  assert.ok(
    !readdirSync(f.dir).some((name) =>
      name.startsWith("spacory-agent-result."),
    ),
    r.stderr,
  );
});

test("stream capture quotes agent text as data and cleans up after setup failure", () => {
  const f = fixture();
  const text = "quotes '\" `ignored` $(ignored) \\ ";
  const r = launch(f, {
    MOCK_STDOUT: `${text}\n\n`,
    MOCK_STDERR: `${text}\n`,
    MOCK_EXIT: "29",
  });
  assert.equal(r.status, 29);
  assert.equal(r.result[6], `${text}\n\n`);
  assert.equal(r.result[7], `${text}\n`);
  rmSync(path.join(f.bin, "mkfifo"));
  writeFileSync(path.join(f.bin, "mkfifo"), "#!/bin/bash\nexit 1\n", {
    mode: 0o755,
  });
  const failed = launch(f);
  assert.equal(failed.status, 1, failed.stderr);
  assert.ok(
    !readdirSync(f.dir).some((name) =>
      name.startsWith("spacory-agent-result."),
    ),
    r.stderr,
  );
});

for (const provider of ["claude", "codex"]) {
  test(`${provider}: explicit role and mode select contracts independently of cwd and task text`, () => {
    const f = fixture();
    const r = f.run(
      `configure_agent product clarify
cd "$TMPDIR"
launch_agent '/engineer-agent review 14' "$2" acceptEdits`,
      { AGENT_PROVIDER: provider },
      [f.shim],
    );
    assert.equal(r.status, 0, r.stderr);
    assertContracts(f.calls()[0].args[1], "product", "clarify", [memory]);
  });

  for (const [command, role, mode, extras] of [
    [
      "/product-agent",
      "product",
      "cycle",
      [memory, issueWriting, conventions, verify],
    ],
    ["/engineer-agent 14", "engineer", "implement", [conventions, verify]],
  ]) {
    test(`${provider}: legacy ${command} selects ${mode}`, () => {
      const f = fixture();
      const task = `${command}\n\nExtra instructions for this run.`;
      const r = f.run(
        'launch_agent "$2" "$3" acceptEdits',
        { AGENT_PROVIDER: provider },
        [task, f.shim],
      );
      assert.equal(r.status, 0, r.stderr);
      const [call] = f.calls();
      assert.equal(call.cli, provider);
      const prompt = call.args[1];
      assertContracts(prompt, role, mode, extras);
      assert.ok(prompt.endsWith(task));
    });
  }

  for (const [role, mode, contract, damage] of [
    ["product", "cycle", "skills/product-agent/SKILL.md", "missing"],
    [
      "engineer",
      "implement",
      "skills/engineer-agent/references/implement.md",
      "empty",
    ],
    [
      "reviewer",
      "review",
      "skills/engineer-agent/references/review.md",
      "newline-only",
    ],
    [
      "reviewer",
      "review",
      "skills/engineer-agent/references/review.md",
      "whitespace-only",
    ],
    ["reviewer", "review", reviewer, "missing"],
    ["product", "triage", issueWriting, "missing"],
    ["product", "clarify", memory, "missing"],
    ["engineer", "resolve", verify, "directory"],
    ["engineer", "clarify", conventions, "missing"],
    ["product", "acceptance", notify, "missing"],
  ]) {
    test(`${provider} rejects ${damage} ${contract} before invoking any CLI`, () => {
      const f = fixture();
      const copy = path.join(f.dir, "checkout/.agents");
      mkdirSync(copy, { recursive: true });
      for (const file of [
        "engine.sh",
        "contracts.sh",
        "providers",
        "instructions",
        "skills",
      ]) {
        cpSync(path.join(root, ".agents", file), path.join(copy, file), {
          recursive: true,
        });
      }
      const file = path.join(copy, contract);
      rmSync(file);
      if (damage === "empty") writeFileSync(file, "");
      if (damage === "newline-only") writeFileSync(file, "\n");
      if (damage === "whitespace-only") writeFileSync(file, " \t\r\n");
      if (damage === "directory") mkdirSync(file);
      const r = launch(
        f,
        { AGENT_PROVIDER: provider },
        `configure_agent ${role} ${mode}`,
        "acceptEdits",
        f.shim,
        path.join(copy, "engine.sh"),
      );
      assert.equal(r.status, 1, r.stderr);
      assert.equal(r.result[4], "configuration_error");
      assert.ok(r.stderr.includes(contract));
      assert.deepEqual(f.rawCalls(), []);
    });
  }

  test(`${provider} rejects an unknown or missing mode in a legacy slash prompt`, () => {
    const f = fixture();
    for (const task of ["/product-agent invalid 14", "/engineer-agent"]) {
      const r = f.run(
        `rc=0; launch_agent "$2" "$3" acceptEdits || rc=$?\n${save}\nexit "$rc"`,
        { AGENT_PROVIDER: provider },
        [task, f.shim],
      );
      assert.equal(r.status, 1);
      assert.match(r.stderr, /explicit valid role\/mode/);
      assert.deepEqual(f.rawCalls(), []);
    }
  });
}

test("Codex refuses an ambiguous legacy prompt rather than guessing a contract", () => {
  const f = fixture();
  const r = f.run(
    `rc=0; launch_agent 'unstructured task' "$2" acceptEdits || rc=$?\n${save}\nexit "$rc"`,
    { AGENT_PROVIDER: "codex" },
    [f.shim],
  );
  assert.equal(r.status, 1);
  assert.ok(r.stderr.includes("explicit valid role/mode"));
  assert.deepEqual(f.calls(), []);
});

for (const kind of ["file", "symlink", "dangling", "directory"]) {
  test(`installer preserves unrelated ${kind} destinations and preflights both prompts`, () => {
    const f = fixture();
    const prompts = path.join(f.env.CODEX_HOME, "prompts");
    mkdirSync(prompts);
    const dest = path.join(prompts, "product-agent.md");
    const target = path.join(f.dir, "unrelated-target");
    if (kind === "file") writeFileSync(dest, "unrelated");
    if (kind === "directory") mkdirSync(dest);
    if (kind === "symlink") writeFileSync(target, "unrelated target");
    if (["symlink", "dangling"].includes(kind)) symlinkSync(target, dest);
    const installer = path.join(root, ".agents/codex/install-prompts.sh");
    const run = (args = []) =>
      spawnSync("/bin/bash", [installer, ...args], {
        env: f.env,
        encoding: "utf8",
        timeout: 10000,
      });
    assert.equal(run().status, 1);
    assert.ok(
      !existsSync(path.join(prompts, "engineer-agent.md")),
      "preflight must avoid partial installation",
    );
    if (kind === "file") assert.equal(readFileSync(dest, "utf8"), "unrelated");
    if (["symlink", "dangling"].includes(kind))
      assert.equal(readlinkSync(dest), target);
    if (kind === "symlink")
      assert.equal(readFileSync(target, "utf8"), "unrelated target");
    assert.equal(
      run(["--force", "--copy"]).status,
      kind === "directory" ? 1 : 0,
    );
    if (kind === "symlink")
      assert.equal(readFileSync(target, "utf8"), "unrelated target");
    assert.deepEqual(f.calls(), []);
  });
}

test("installer safely converts owned links to copies and refuses symlinked prompt directories", () => {
  const f = fixture();
  const installer = path.join(root, ".agents/codex/install-prompts.sh");
  const run = (args = []) =>
    spawnSync("/bin/bash", [installer, ...args], {
      env: f.env,
      encoding: "utf8",
      timeout: 10000,
    });
  assert.equal(run().status, 0);
  assert.equal(run(["--copy"]).status, 0);
  assert.equal(run().status, 0);
  const prompts = path.join(f.env.CODEX_HOME, "prompts");
  rmSync(prompts, { recursive: true });
  const unrelated = path.join(f.dir, "unrelated-prompts");
  mkdirSync(unrelated);
  symlinkSync(unrelated, prompts);
  assert.equal(run(["--force"]).status, 1);
  assert.deepEqual(readdirSync(unrelated), []);
});

test("stream readers drain large outputs without changing the raw failure exit", () => {
  const f = fixture();
  const stdout = `${"out'\"\\$".repeat(4096)}\n\n`;
  const stderr = `${"err'\"\\$".repeat(4096)}\n\n`;
  const r = launch(f, {
    MOCK_STDOUT: stdout,
    MOCK_STDERR: stderr,
    MOCK_EXIT: "31",
  });
  assert.equal(r.status, 31);
  assert.equal(r.stdout, stdout);
  assert.equal(r.stderr, stderr);
  assert.equal(r.result[6], stdout);
  assert.equal(r.result[7], stderr);
  assert.ok(
    !readdirSync(f.dir).some((name) =>
      name.startsWith("spacory-agent-result."),
    ),
  );
});

// Signal only the public runner PID, not the capture worker or process group.
// A detached group gives failed tests a bounded, mock-only cleanup fallback.
async function cancellationFixture(provider, script) {
  const f = fixture();
  const child = spawn(
    "/bin/bash",
    script
      ? ["-c", script, "caller", engine, f.shim]
      : [path.join(root, ".agents/run-engineer.sh"), "implement", "14"],
    {
      cwd: root,
      env: { ...f.env, AGENT_PROVIDER: provider, MOCK_GATE: "1" },
      detached: true,
    },
  );
  const exited = once(child, "exit");
  let stdout = "";
  let stderr = "";
  let readyResolve;
  const ready = new Promise((resolve) => {
    readyResolve = resolve;
  });
  const checkReady = () => {
    if (
      stdout.includes("stdout-before\n") &&
      stderr.includes("stderr-before\n")
    )
      readyResolve();
  };
  child.stdout.on("data", (data) => {
    stdout += data;
    checkReady();
  });
  child.stderr.on("data", (data) => {
    stderr += data;
    checkReady();
  });
  const stopGroup = () => {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
    }
  };
  const timer = setTimeout(stopGroup, 10000);
  try {
    await Promise.race([
      ready,
      exited.then(() => {
        throw new Error(`runner exited before mock CLI was ready: ${stderr}`);
      }),
    ]);
  } catch (error) {
    clearTimeout(timer);
    stopGroup();
    throw error;
  }
  return {
    ...f,
    child,
    exited,
    finish: () => {
      clearTimeout(timer);
      stopGroup();
    },
  };
}

for (const [provider, signal, code] of [
  ["claude", "SIGTERM", 143],
  ["claude", "SIGINT", 130],
  ["claude", "SIGHUP", 129],
  ["codex", "SIGTERM", 143],
]) {
  test(`${provider}: ${signal} to the public runner stops the CLI and removes captures`, async () => {
    const f = await cancellationFixture(provider);
    try {
      const cli = f.calls().find((call) => call.cli === provider);
      assert.ok(cli);
      f.child.kill(signal);
      const [exitCode, exitSignal] = await f.exited;
      assert.equal(exitCode, code);
      assert.equal(exitSignal, null);
      for (const pid of [cli.pid, cli.ppid]) {
        assert.throws(
          () => process.kill(pid, 0),
          { code: "ESRCH" },
          `process ${pid} must be reaped before the runner exits`,
        );
      }
      assert.ok(
        !readdirSync(f.dir).some((name) =>
          name.startsWith("spacory-agent-result."),
        ),
      );
    } finally {
      f.finish();
    }
  });
}

test("runner cancellation invokes the original signal handler after cleanup and restores traps", async () => {
  const f = await cancellationFixture(
    "claude",
    `set -euo pipefail
source "$1"
trap 'printf exit > "$TMPDIR/caller-exit"' EXIT
trap 'for dir in "$TMPDIR"/spacory-agent-result.*; do [ ! -d "$dir" ] || exit 99; done; printf term > "$TMPDIR/caller-term"' TERM
trap -p EXIT HUP INT TERM > "$TMPDIR/traps-before"
rc=0
launch_agent task "$2" acceptEdits || rc=$?
trap -p EXIT HUP INT TERM > "$TMPDIR/traps-after"
exit "$rc"`,
  );
  try {
    f.child.kill("SIGTERM");
    const [code] = await f.exited;
    assert.equal(code, 143);
    assert.equal(readFileSync(path.join(f.dir, "caller-term"), "utf8"), "term");
    assert.equal(readFileSync(path.join(f.dir, "caller-exit"), "utf8"), "exit");
    assert.equal(
      readFileSync(path.join(f.dir, "traps-before"), "utf8"),
      readFileSync(path.join(f.dir, "traps-after"), "utf8"),
    );
    assert.ok(
      !readdirSync(f.dir).some((name) =>
        name.startsWith("spacory-agent-result."),
      ),
    );
  } finally {
    f.finish();
  }
});

test("an explicitly ignored caller signal remains ignored during execution", async () => {
  const f = await cancellationFixture(
    "claude",
    `set -euo pipefail
source "$1"
trap '' TERM
trap -p EXIT HUP INT TERM > "$TMPDIR/traps-before"
rc=0
launch_agent task "$2" acceptEdits || rc=$?
trap -p EXIT HUP INT TERM > "$TMPDIR/traps-after"
exit "$rc"`,
  );
  try {
    f.child.kill("SIGTERM");
    f.child.stdin.end("continue\n");
    const [code, signal] = await f.exited;
    assert.equal(code, 0);
    assert.equal(signal, null);
    assert.equal(
      readFileSync(path.join(f.dir, "traps-before"), "utf8"),
      readFileSync(path.join(f.dir, "traps-after"), "utf8"),
    );
    assert.ok(
      !readdirSync(f.dir).some((name) =>
        name.startsWith("spacory-agent-result."),
      ),
    );
  } finally {
    f.finish();
  }
});

for (const provider of ["claude", "codex"]) {
  test(`${provider} tracks provider usage and resumes only the configured reviewer`, () => {
    const f = fixture();
    const session = "951bd111-72e7-489f-a22d-2dcb6bff6cc1";
    const usage = path.join(f.dir, "usage.jsonl");
    const events =
      provider === "claude"
        ? [
            {
              type: "system",
              subtype: "init",
              model: "resolved-claude",
              session_id: session,
            },
            {
              type: "result",
              result: "review done",
              session_id: session,
              usage: {
                input_tokens: 2,
                cache_read_input_tokens: 3,
                cache_creation_input_tokens: 5,
                output_tokens: 4,
              },
            },
          ]
        : [
            { type: "thread.started", thread_id: session },
            {
              type: "item.completed",
              item: { type: "agent_message", text: "review done" },
            },
            {
              type: "turn.completed",
              usage: {
                input_tokens: 10,
                cached_input_tokens: 3,
                output_tokens: 4,
              },
            },
          ];
    const result = launch(
      f,
      {
        AGENT_PROVIDER: provider,
        AGENT_MODEL: "configured",
        AGENT_EFFORT: "medium",
        REVIEWER_EFFORT: "high",
        SPACORY_AGENT_PILOT_MEASUREMENT: "1",
        SPACORY_AGENT_USAGE_LOG: usage,
        SPACORY_AGENT_PR: "14",
        SPACORY_AGENT_RESUME_ID: session,
        MOCK_MCP_CONFIG: '[{"name":"github","enabled":true}]',
        MOCK_STDOUT: events.map((event) => JSON.stringify(event)).join("\n"),
      },
      "configure_agent reviewer review",
    );
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "review done\n");
    const invocation = f.calls().at(-1).args;
    assert.ok(invocation.includes(session));
    assert.equal(invocation[invocation.indexOf("--effort") + 1], "high");
    assert.ok(
      invocation.includes(provider === "claude" ? "stream-json" : "--json"),
    );
    if (provider === "codex") {
      assert.deepEqual(invocation.slice(0, 11), [
        "exec",
        "-C",
        root,
        "-c",
        "approval_policy=never",
        "--sandbox",
        "workspace-write",
        "-c",
        "sandbox_workspace_write.network_access=true",
        "resume",
        session,
      ]);
      assert.ok(invocation.includes("mcp_servers.github.enabled=false"));
      assert.ok(invocation.includes("allow_login_shell=false"));
    } else {
      assert.ok(invocation[1].includes("\n/engineer-agent review 14\n"));
      assertContracts(invocation[1], "engineer", "review", [
        reviewer,
        conventions,
        verify,
      ]);
    }
    const row = JSON.parse(readFileSync(usage, "utf8"));
    assert.deepEqual(
      [
        row.provider,
        row.model,
        row.role,
        row.session,
        row.pr,
        row.input,
        row.cachedInput,
        row.output,
        row.resumed,
      ],
      [
        provider,
        provider === "claude" ? "resolved-claude" : "configured",
        "reviewer",
        session,
        14,
        10,
        3,
        4,
        true,
      ],
    );
    assert.equal(typeof row.elapsedSeconds, "number");
    assert.equal(row.local, false);
    assert.equal(row.reasoningEffort, "high");
  });
}
