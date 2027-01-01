import { execFileSync, spawn } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const [command, ...args] = process.argv.slice(2);
const limits = {
  start: 2,
  run: 0,
  resume: 1,
  status: 0,
  check: 1,
  snapshot: 0,
};
const usage =
  "Usage: node .agents/local-loop.mjs start BASE BRIEF | run | resume CASES.json | status | check [--staged | COMMIT] | snapshot";
const behaviorKey = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const text = (value) => typeof value === "string" && value.trim().length > 0;
const record = (value) =>
  value && typeof value === "object" && !Array.isArray(value);
const evidenceKeys = ["passed", "blocked", "failed"];

function git(cwd, args, env = process.env) {
  return execFileSync("git", args, {
    cwd,
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function snapshot(root, directory) {
  const paths = git(root, ["ls-files", "-v", "-z"]).split("\0");
  if (
    paths.some((entry) => /^[a-zS] /.test(entry)) ||
    git(root, ["ls-files", "--unmerged"]).length
  ) {
    throw new Error(
      "Resolve index conflicts and clear sparse or assume-unchanged entries before taking a snapshot.",
    );
  }

  const temporary = mkdtempSync(path.join(directory, "snapshot-"));
  const index = path.join(temporary, "index");
  const env = { ...process.env, GIT_INDEX_FILE: index };
  try {
    const currentIndex = git(root, [
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "index",
    ]).trim();
    if (existsSync(currentIndex)) copyFileSync(currentIndex, index);
    git(
      root,
      [
        "-c",
        "core.fsmonitor=false",
        "-c",
        "core.splitIndex=false",
        "add",
        "--all",
        "--",
        ".",
      ],
      env,
    );
    const tree = git(root, ["write-tree"], env).trim();
    if (
      git(root, ["ls-tree", "-r", "-z", tree])
        .split("\0")
        .some((entry) => entry.startsWith("160000 "))
    ) {
      throw new Error(
        "The pilot requires a checkout without submodules or nested Git repositories.",
      );
    }
    return tree;
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

function readBounded(file, limit) {
  const value = readFileSync(file, "utf8");
  if (!text(value) || Buffer.byteLength(value) > limit) {
    throw new Error(
      `Expected nonempty input of at most ${limit} bytes in ${file}.`,
    );
  }
  return value;
}

function result(raw, mode, target) {
  let value;
  try {
    if (Buffer.byteLength(raw) <= 24_000) value = JSON.parse(raw);
  } catch {
    // All invalid responses stop at the current handoff.
  }
  const allowed =
    mode === "review"
      ? ["approve", "changes-requested", "needs-maintainer"]
      : ["resolved", "needs-maintainer"];
  if (
    !record(value) ||
    value.target !== target ||
    !allowed.includes(value.verdict) ||
    !text(value.reason) ||
    !Array.isArray(value.findings) ||
    !value.findings.every(
      (finding) =>
        record(finding) &&
        text(finding.behavior) &&
        behaviorKey.test(finding.behavior) &&
        ["location", "scenario", "expected", "observed"].every((key) =>
          text(finding[key]),
        ),
    ) ||
    !record(value.evidence) ||
    !evidenceKeys.every(
      (key) =>
        Array.isArray(value.evidence[key]) && value.evidence[key].every(text),
    ) ||
    (value.verdict === "changes-requested" && !value.findings.length) ||
    ((mode === "resolve" || value.verdict === "approve") &&
      value.findings.length) ||
    (value.verdict === "resolved" &&
      (!text(value.verifiedTree) ||
        value.verifiedTree.length !== target.length ||
        !/^[a-f0-9]+$/.test(value.verifiedTree) ||
        (!value.evidence.passed.length && !value.evidence.blocked.length))) ||
    (["approve", "resolved"].includes(value.verdict) &&
      value.evidence.failed.length)
  ) {
    throw new Error(
      `${mode} returned a missing, invalid, or mismatched result for tree ${target}.`,
    );
  }
  const { verdict, reason, findings, evidence, verifiedTree } = value;
  return { target, verdict, reason, findings, evidence, verifiedTree };
}

function launch(mode, handoff, root, directory) {
  const launcher = fileURLToPath(
    new URL("./run-local-agent.sh", import.meta.url),
  );
  return new Promise((resolve, reject) => {
    const child = spawn("bash", [launcher, mode], {
      cwd: root,
      stdio: ["pipe", "pipe", "inherit"],
      env: {
        ...process.env,
        SPACORY_AGENT_USAGE_LOG: path.join(directory, "usage.jsonl"),
        SPACORY_AGENT_LOCAL: "1",
        SPACORY_AGENT_HEAD: handoff.target,
        SPACORY_AGENT_PREVIOUS_HEAD: handoff.previousReview?.target ?? "",
      },
    });
    let signal;
    const handlers = ["SIGINT", "SIGTERM", "SIGHUP"].map((name) => {
      const forward = () => {
        signal = name;
        child.kill(name);
      };
      process.on(name, forward);
      return [name, forward];
    });
    let output = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      if (output.length <= 24_000) output += chunk;
    });
    child.stdin.on("error", () => {});
    child.on("error", reject);
    child.on("close", (code) => {
      for (const [name, handler] of handlers) process.off(name, handler);
      if (code === 0 && !signal) resolve(output);
      else reject(new Error(`${mode} session stopped (${signal ?? code}).`));
    });
    child.stdin.end(
      `Local ${mode} handoff (JSON)\n${JSON.stringify(handoff)}\n`,
    );
  });
}

function checkpointCases(input, { behaviors, decisionRequired }) {
  const value = JSON.parse(input);
  const cases = value?.cases ?? [];
  if (
    !record(value) ||
    !Array.isArray(cases) ||
    !cases.every(
      (entry) =>
        record(entry) &&
        text(entry.behavior) &&
        behaviorKey.test(entry.behavior) &&
        text(entry.scenario) &&
        text(entry.expected),
    ) ||
    !behaviors.every((behavior) =>
      cases.some((entry) => entry.behavior === behavior),
    ) ||
    (value.decision !== undefined && !text(value.decision))
  ) {
    throw new Error(
      "Supply observable cases and expected outcomes for all checkpoint behaviors. A scope decision, when supplied, must be nonempty.",
    );
  }
  if (decisionRequired && !text(value.decision))
    throw new Error(
      "Answer the pending maintainer question in the decision field.",
    );
  return { cases, decision: value.decision };
}

async function main() {
  if (
    !Object.hasOwn(limits, command) ||
    args.length > limits[command] ||
    (command !== "check" && args.length !== limits[command])
  ) {
    throw new Error(usage);
  }
  const root = git(process.cwd(), ["rev-parse", "--show-toplevel"]).trim();
  const runner = fileURLToPath(import.meta.url);
  const snapshotCommand =
    runner === path.join(root, ".agents", "local-loop.mjs")
      ? ["npm", "run", "--silent", "agents:snapshot"]
      : ["node", runner, "snapshot"];
  const directory = git(root, [
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "spacory-local",
  ]).trim();
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (command === "snapshot") {
    console.log(snapshot(root, directory));
    return;
  }
  const lock = path.join(directory, "lock");
  try {
    mkdirSync(lock);
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    throw new Error(`Local loop is locked at ${lock}.`);
  }

  const file = path.join(directory, "handoff.json");
  const save = (state) => {
    const next = path.join(lock, "handoff.json");
    writeFileSync(next, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
    renameSync(next, file);
  };
  const commitId = (ref) =>
    git(root, [
      "rev-parse",
      "--verify",
      "--end-of-options",
      `${ref}^{commit}`,
    ]).trim();
  const treeId = (commit) =>
    git(root, ["rev-parse", `${commit}^{tree}`]).trim();

  try {
    let state;
    if (command === "start") {
      if (existsSync(file))
        throw new Error(`A local loop already exists at ${file}.`);
      const baseline = commitId(args[0]);
      git(root, ["merge-base", "--is-ancestor", baseline, "HEAD"]);
      const cap = Number(process.env.SPACORY_MAX_ROUNDS || 5);
      if (!Number.isSafeInteger(cap) || cap < 1)
        throw new Error("SPACORY_MAX_ROUNDS must be a positive integer.");
      state = {
        baseline,
        brief: readBounded(args[1], 16_000),
        cap,
        reviewRounds: 0,
        resolveRounds: 0,
        blockingRounds: {},
        checkpoints: [],
        startedAt: new Date().toISOString(),
      };
      save(state);
    } else {
      if (!existsSync(file))
        throw new Error(
          "Start the local loop with a baseline and an issue brief.",
        );
      state = JSON.parse(readFileSync(file, "utf8"));
    }

    const currentTree = () => {
      git(root, ["merge-base", "--is-ancestor", state.baseline, "HEAD"]);
      return snapshot(root, directory);
    };
    let target = currentTree();
    const approved = state.approval?.target === target;

    if (command === "status") {
      const { brief: _brief, ...summary } = state;
      console.log(
        JSON.stringify({ ...summary, target, approved, directory }, null, 2),
      );
      return;
    }
    if (command === "check") {
      if (!approved)
        throw new Error(`Current tree ${target} has no local approval.`);
      if (args[0] === "--staged") {
        const staged = git(root, ["write-tree"]).trim();
        if (staged !== target)
          throw new Error(
            `Staged tree ${staged} does not match approved tree ${target}.`,
          );
        console.log(`Approved staged tree ${target}.`);
      } else if (args.length) {
        const commit = commitId(args[0]);
        git(root, ["merge-base", "--is-ancestor", state.baseline, commit]);
        if (treeId(commit) !== target)
          throw new Error(
            `Commit ${commit} does not match approved tree ${target}.`,
          );
        console.log(`Approved commit ${commit} matches tree ${target}.`);
      } else {
        console.log(`Approved working tree ${target}.`);
      }
      return;
    }

    if (approved) {
      if (command === "resume")
        throw new Error("There is no pending maintainer checkpoint.");
      console.log(`Approved working tree ${target}.`);
      return;
    }
    if (command === "resume") {
      if (!state.pause)
        throw new Error("There is no pending maintainer checkpoint.");
      if (state.reviewRounds >= state.cap)
        throw new Error("Review cap reached.");
      const cases = checkpointCases(readBounded(args[0], 12_000), state.pause);
      state.checkpoints.push({ ...state.pause, ...cases });
      delete state.pause;
      save(state);
    }
    if (state.pause)
      throw new Error(`Maintainer checkpoint required. ${state.pause.reason}`);

    while (state.reviewRounds < state.cap) {
      // Resume interrupted/invalid runs with a review of the current work, even
      // if an interrupted resolver left edits behind.
      const mode =
        state.pendingResolve?.target === target ? "resolve" : "review";
      const previous = state.lastReview;
      let comparison;
      if (mode === "review") {
        let from = state.baseline;
        if (previous && previous.target !== target) {
          try {
            git(root, ["cat-file", "-e", `${previous.target}^{tree}`]);
            from = previous.target;
          } catch {
            // A previous snapshot can be pruned while the loop is paused.
          }
        }
        comparison = {
          from,
          stat: git(root, [
            "diff",
            "--stat=100,72,12",
            from,
            target,
            "--",
          ]).trim(),
        };
      }
      const handoff = {
        baseline: state.baseline,
        brief: state.brief,
        target,
        comparison,
        snapshotCommand: mode === "resolve" ? snapshotCommand : undefined,
        previousReview: previous && {
          target: previous.target,
          findings: previous.findings,
        },
        blockingRounds: state.blockingRounds,
        checkpoints: state.checkpoints,
        resolution:
          state.resolution?.target === target ? state.resolution : undefined,
      };
      delete state.approval;
      delete state.pendingResolve;
      delete state.stopped;
      if (mode === "review") state.reviewRounds += 1;
      else state.resolveRounds += 1;
      save(state);
      console.error(
        `Local ${mode} for tree ${target} (review round ${state.reviewRounds}/${state.cap}).`,
      );
      const head = commitId("HEAD");
      let answer;
      let after;
      try {
        answer = result(
          await launch(mode, handoff, root, directory),
          mode,
          target,
        );
        after = currentTree();
        if (
          commitId("HEAD") !== head ||
          ((mode === "review" || answer.verdict === "needs-maintainer") &&
            after !== target)
        ) {
          throw new Error(
            `Checkout changed during ${mode}. Review the current work before continuing.`,
          );
        }
        if (
          mode === "resolve" &&
          answer.verdict === "resolved" &&
          after === target
        ) {
          throw new Error("Resolve did not change the working tree.");
        }
      } catch (error) {
        state.stopped = error.message;
        save(state);
        throw error;
      }

      if (mode === "resolve") {
        if (answer.verdict === "resolved") {
          state.resolution = {
            target: answer.verifiedTree,
            evidence: answer.evidence,
            reason: answer.reason,
          };
          target = after;
          save(state);
          continue;
        }
      } else {
        state.lastReview = answer;
        if (answer.verdict === "approve") {
          state.approval = { target, at: new Date().toISOString() };
          save(state);
          console.log(
            JSON.stringify(
              {
                approved: target,
                review: answer.evidence,
                resolve: handoff.resolution?.evidence,
              },
              null,
              2,
            ),
          );
          return;
        }
      }

      const behaviors = [
        ...new Set(answer.findings.map(({ behavior }) => behavior)),
      ];
      for (const behavior of behaviors) {
        const previous = Object.hasOwn(state.blockingRounds, behavior)
          ? state.blockingRounds[behavior]
          : 0;
        state.blockingRounds[behavior] = previous + 1;
      }
      if (state.reviewRounds === state.cap) {
        save(state);
        break;
      }
      const repeated = behaviors.filter(
        (behavior) =>
          state.blockingRounds[behavior] >= 2 &&
          !state.checkpoints.some(({ cases }) =>
            cases.some((entry) => entry.behavior === behavior),
          ),
      );
      if (answer.verdict === "changes-requested") {
        state.pendingResolve = answer;
      } else if (mode === "resolve") {
        state.pendingResolve = state.lastReview;
      }
      if (answer.verdict === "needs-maintainer" || repeated.length) {
        const reason =
          answer.verdict === "needs-maintainer"
            ? answer.reason
            : `Repeated blockers in ${repeated.join(", ")}.`;
        state.pause = {
          target,
          reason,
          behaviors: repeated.length ? repeated : behaviors,
          decisionRequired: answer.verdict === "needs-maintainer",
        };
        save(state);
        throw new Error(`Maintainer checkpoint required. ${reason}`);
      }
      save(state);
    }

    state.stopped = `Review cap reached (${state.cap}).`;
    save(state);
    throw new Error(state.stopped);
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

try {
  await main();
} catch (error) {
  console.error(`Local loop: ${error.message}`);
  process.exitCode = 1;
}
