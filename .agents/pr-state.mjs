import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

const prefix = "<!-- spacory-dispatch ";
const actions = new Set([
  "review",
  "acceptance",
  "resolve",
  "reconcile",
  "clarify",
  "conditional-clarify",
  "clarification-blocked",
  "clarified",
  "escalate",
  "escalation-launch",
  "escalation-result",
  "escalation-block",
  "escalation-notified",
]);
const escalationBlockStages = new Set([
  "escalate",
  "escalating",
  "changes",
  "resolving",
  "review",
  "reviewing",
]);
const stages = new Set([
  "agent:blocked",
  "agent:clarify",
  "agent:clarifying",
  "agent:escalate",
  "agent:escalating",
  "agent:conflict",
  "agent:reconciling",
  "agent:changes",
  "agent:resolving",
  "agent:review",
  "agent:reviewing",
  "agent:accepted",
]);
const sha = /^[0-9a-f]{40}$/;
const sha256 = /^[0-9a-f]{64}$/;
const numberId = /^[1-9][0-9]*$/;
const requestId = /^(?:comment|inline)-[0-9]+$/;
const maintainer = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
const clarificationRoles = new Set(["engineer", "product", "both"]);

function gh(...args) {
  return execFileSync("gh", args, {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
}

function recordFrom(body) {
  if (!body.startsWith(prefix) || !body.endsWith(" -->")) return;
  try {
    const record = JSON.parse(body.slice(prefix.length, -4));
    if (
      actions.has(record.action) &&
      sha.test(record.head) &&
      Array.isArray(record.requests) &&
      record.requests.every((id) => requestId.test(id)) &&
      (record.role === undefined || clarificationRoles.has(record.role)) &&
      (record.escalationDigest === undefined ||
        sha256.test(record.escalationDigest)) &&
      (!["escalation-launch", "escalation-result"].includes(record.action) ||
        (numberId.test(record.ticket) &&
          Number.isSafeInteger(record.attempt) &&
          record.attempt > 0 &&
          (record.action !== "escalation-result" ||
            ["retry", "finished"].includes(record.outcome)))) &&
      (record.action !== "escalation-notified" ||
        (numberId.test(record.block) && typeof record.overlap === "boolean")) &&
      (record.action !== "escalation-block" ||
        (escalationBlockStages.has(record.stage) &&
          typeof record.reason === "string" &&
          record.reason.length > 0 &&
          (record.blockDigest === undefined ||
            sha256.test(record.blockDigest)) &&
          (record.atCap === undefined || record.atCap === true) &&
          (record.base === undefined || sha.test(record.base)))) &&
      (record.action !== "escalate" ||
        (sha.test(record.base) &&
          numberId.test(record.issue) &&
          numberId.test(record.finding) &&
          sha256.test(record.spec)))
    )
      return record;
  } catch {
    // An incomplete marker is not a checkpoint.
  }
}

function escalationVerdict(body, checkpoint) {
  const [heading, ...lines] = body.split("\n");
  if (!/^(?:🪐 )?\*\*Product escalation\*\*$/.test(heading)) return;
  const field = (name) => {
    const prefix = `**${name}:** `;
    const matches = lines.filter((line) => line.startsWith(prefix));
    return matches.length === 1 ? matches[0].slice(prefix.length).trim() : "";
  };
  const verdict = field("Verdict");
  if (
    field("Escalation") !== String(checkpoint.commentId) ||
    field("Head") !== checkpoint.head ||
    field("Base") !== checkpoint.base ||
    !field("Rationale") ||
    !field("Outstanding requirements") ||
    (verdict === "continue" && !field("Direction")) ||
    (verdict === "needs maintainer" && !field("Direction")) ||
    !["continue", "needs maintainer"].includes(verdict)
  )
    return;
  return { verdict, reason: field("Direction") };
}

function verdictFrom(body) {
  const heading = body.split("\n", 1)[0];
  const role = /\*\*Engineer review\*\*/.test(heading)
    ? "review"
    : /\*\*Product acceptance\*\*/.test(heading)
      ? "acceptance"
      : null;
  if (!role) return;
  const head = body.match(/^\*\*Head:\*\* ([a-f0-9]{40})[ \t]*$/m)?.[1];
  const result = body
    .match(
      /^\*\*Verdict:\*\* (accepted pending non-code fix(?:es)?|approve pending non-code fix(?:es)?|changes requested|accepted|approve)(?=[ \t]*(?:[—–:-]|\.?[ \t]*$))/im,
    )?.[1]
    .toLowerCase();
  if (!head || !result) return;
  const clarify =
    body.match(/^\*\*Clarify:\*\* (engineer|product|both)[ \t]*$/m)?.[1] ??
    "both";
  return {
    role,
    head,
    clarify,
    verdict: result.includes("pending")
      ? "defer"
      : result === "changes requested"
        ? "changes"
        : "pass",
  };
}

function clarificationRequest(comment, inline, command) {
  if (!maintainer.has(comment.author_association)) return;
  if (command) return command[1] ?? "both";
  const body = comment.body ?? "";
  // Inline replies and agent runs use the same GitHub account as a maintainer.
  // Inline requests use an explicit command; ordinary PR comments use the label.
  if (inline || body.startsWith(prefix) || !body.trim()) return;
  if (/^\s*\S*\s*\*\*(?:Engineer|Product)\b/.test(body)) return;
  return "both";
}

function combinedRole(roles) {
  const unique = new Set(roles);
  return unique.size > 1 ? "both" : ([...unique][0] ?? "");
}

function reviewRequestedAfterBlock(timeline, clarification) {
  const lastLabeled = (name) =>
    timeline.findLastIndex(
      (entry) => entry.event === "labeled" && entry.label?.name === name,
    );
  const blocked = lastLabeled("agent:blocked");
  if (blocked < 0 || lastLabeled("agent:review") <= blocked) return false;
  const checkpoint = timeline.findIndex(
    (entry) =>
      entry.event === "commented" && entry.id === clarification.commentId,
  );
  // Timeline position distinguishes a fresh label from an earlier one even
  // when GitHub recorded the checkpoint and the label in the same second.
  return checkpoint >= 0
    ? checkpoint < blocked
    : (timeline[blocked].created_at ?? "") > clarification.createdAt;
}

function currentFinding(result, head) {
  return [result.review, result.acceptance].find(
    (verdict) => verdict?.head === head && verdict.verdict === "changes",
  );
}

function readPrState(pr, comments, inlineComments, actor, labelHistory = []) {
  const result = {};
  const started = {};
  const handled = new Set();
  let previous;
  let lastProgress = "";
  let lastChanges;
  let clarifyReplies = new Set();
  let reservation;
  let launch;
  let launchResult;
  let escalationBlock;
  let notices = new Set();
  for (const comment of comments) {
    if (String(comment.user?.id) !== actor) continue;
    const record = recordFrom(comment.body ?? "");
    if (record) {
      if (record.action === "escalate") {
        if (!launch) {
          reservation = { ...record, commentId: comment.id };
          // Earlier dispatcher versions spent the attempt at this checkpoint.
          if (!record.budget) launch = { commentId: comment.id, attempt: 1 };
        }
        continue;
      }
      if (record.action === "escalation-launch") {
        if (
          record.ticket === String(reservation?.commentId) &&
          (!launch ||
            (launchResult === "retry" && record.attempt === launch.attempt + 1))
        ) {
          launch = { ...record, commentId: comment.id };
          launchResult = undefined;
        }
        continue;
      }
      if (record.action === "escalation-result") {
        if (
          record.ticket === String(reservation?.commentId) &&
          record.attempt === launch?.attempt
        )
          launchResult = record.outcome;
        continue;
      }
      if (record.action === "escalation-block") {
        escalationBlock = { ...record, commentId: comment.id };
        notices = new Set();
        continue;
      }
      if (record.action === "escalation-notified") {
        if (record.block === String(escalationBlock?.commentId))
          notices.add(record.overlap);
        continue;
      }
      if (record.action === "clarification-blocked") {
        if (started.clarify) started.clarify.blocked = true;
        continue;
      }
      const action =
        record.action === "conditional-clarify" ? "clarify" : record.action;
      started[action] = {
        ...record,
        commentId: comment.id,
        createdAt: comment.created_at,
      };
      delete result[action];
      if (action === "review") {
        delete result.acceptance;
        delete started.acceptance;
        delete started.clarify;
        delete started.clarified;
      }
      if (action === "clarify") clarifyReplies = new Set();
      if (action === "clarified") {
        for (const id of record.requests) handled.add(id);
        previous = undefined;
        lastChanges = undefined;
        delete result.review;
        delete result.acceptance;
        delete started.review;
        delete started.acceptance;
        delete started.clarify;
      }
      // Clarification marks its own comment IDs handled. Preserve other requests
      // posted before the batch finished until the next review starts.
      if (action !== "clarify" && action !== "clarified")
        lastProgress = comment.created_at;
      continue;
    }
    if (started.clarify) {
      const reply = (comment.body ?? "")
        .split("\n", 1)[0]
        .match(/\*\*(Engineer|Product) clarification\*\*/)?.[1];
      if (reply) clarifyReplies.add(reply.toLowerCase());
    }
    const verdict = verdictFrom(comment.body ?? "");
    if (!verdict || started[verdict.role]?.head !== verdict.head) continue;
    result[verdict.role] = { ...verdict, id: comment.id };
    if (verdict.verdict === "changes")
      lastChanges = { ...verdict, checkpoint: started[verdict.role] };
    if (verdict.role === "review") previous = result.review;
  }
  const requests = new Map();
  const matching = (role) =>
    result[role]?.head === pr.headRefOid ? result[role] : undefined;
  const engineer = matching("review");
  const product = matching("acceptance");
  const finding = currentFinding(result, pr.headRefOid);
  const deferred = [engineer, product].find(
    (review) => review?.verdict === "defer",
  );
  if (deferred) {
    requests.set(`comment-${deferred.id}`, deferred.clarify);
  } else {
    for (const [list, kind] of [
      [comments, "comment"],
      [inlineComments, "inline"],
    ]) {
      for (const comment of list) {
        const id = `${kind}-${comment.id}`;
        if (handled.has(id)) continue;
        const command = (comment.body ?? "").match(
          /^\/agent clarify(?:[ \t]+(engineer|product|both))?[ \t]*$/m,
        );
        if (
          !command &&
          comment.created_at < lastProgress &&
          !started.clarify?.requests.includes(id)
        )
          continue;
        const role = clarificationRequest(comment, kind === "inline", command);
        if (!role) continue;
        requests.set(id, role);
      }
    }
  }
  const labels = pipelineLabels(pr);
  // Outgoing and incoming labels can coexist if a process died during a swap.
  // Use the most recently applied active label to recover the intended stage.
  const active = labels.includes("agent:blocked")
    ? "agent:blocked"
    : (labelHistory.findLast(
        (entry) =>
          entry.event === "labeled" && labels.includes(entry.label?.name),
      )?.label.name ?? labels[0]);
  const stage = active?.slice(6) ?? "";
  const conditionalClarifyHead =
    started.clarify?.action === "conditional-clarify"
      ? started.clarify.head
      : "";
  const conditionalExpired =
    conditionalClarifyHead !== "" && conditionalClarifyHead !== pr.headRefOid;
  const reviewOverridesClarification =
    stage === "review" &&
    started.clarify &&
    (started.clarify.blocked ||
      reviewRequestedAfterBlock(labelHistory, started.clarify));
  const activeClarification =
    conditionalExpired || reviewOverridesClarification
      ? undefined
      : started.clarify;
  const activeRequests = activeClarification?.requests ?? [];
  const activeRole =
    activeClarification?.role ??
    combinedRole(activeRequests.map((id) => requests.get(id) ?? "both"));
  for (const id of activeRequests) requests.delete(id);
  const state = {
    stage,
    head: pr.headRefOid,
    base: pr.baseRefOid,
    eligible: pr.state === "OPEN" && !pr.isDraft && !pr.isCrossRepository,
    engineer: engineer?.verdict ?? "none",
    product: product?.verdict ?? "none",
    engineerId: engineer?.id ?? "",
    previousHead: previous?.head ?? "",
    previousId: previous?.id ?? "",
    changeHead: lastChanges?.head ?? "",
    resolveHead: started.resolve?.head ?? "",
    reconcileHead: started.reconcile?.head ?? "",
    clarifyRole: combinedRole(requests.values()),
    requests: [...requests.keys()].join(","),
    clarifyEnded:
      !reviewOverridesClarification &&
      (Boolean(started.clarified && !started.clarify) || conditionalExpired),
    activeClarification: activeRequests.join(","),
    activeClarifyRole: activeRole,
    clarifyReplies: [...clarifyReplies].join(","),
    extraLabels: labels.filter((label) => label !== active).join(","),
    conditionalClarifyHead,
  };
  return {
    state,
    reservation,
    launch,
    launchResult,
    resolve: started.resolve,
    escalationBlock,
    notices,
    finding,
    checkpoint: checkpointForRecovery(
      state,
      started,
      lastChanges,
      activeClarification,
      comments,
    ),
  };
}

export function prState(pr, comments, inlineComments, actor, labelHistory) {
  return readPrState(pr, comments, inlineComments, actor, labelHistory).state;
}

// Select the evidence the dispatcher can still use at the live stage.
function checkpointForRecovery(
  state,
  started,
  lastChanges,
  activeClarification,
  comments,
) {
  switch (state.stage) {
    case "review":
    case "clarify":
      if (activeClarification?.requests.length) return activeClarification;
      if (state.stage === "review" && state.clarifyEnded && state.requests)
        return state.conditionalClarifyHead
          ? started.clarify
          : started.clarified;
      return undefined;
    case "clarifying":
      return activeClarification ?? started.clarified ?? started.clarify;
    case "resolving":
      // A completed push moves the head before its in-flight label is replaced.
      return started.resolve;
    case "reconciling":
      return started.reconcile;
    case "changes":
      return lastChanges?.checkpoint;
    case "reviewing":
    case "accepted": {
      if (state.stage === "reviewing" && activeClarification?.requests.length)
        return activeClarification;
      const current = [started.review, started.acceptance].filter(
        (checkpoint) => checkpoint?.head === state.head,
      );
      const latest = comments.findLast((comment) =>
        current.some((checkpoint) => checkpoint.commentId === comment.id),
      );
      return current.find((checkpoint) => checkpoint.commentId === latest?.id);
    }
  }
}

function pipelineLabels(pr) {
  return pr.labels.map(({ name }) => name).filter((name) => stages.has(name));
}

function paginated(endpoint) {
  return JSON.parse(gh("api", endpoint, "--paginate", "--slurp")).flat();
}

function prTimeline(number, evidence) {
  evidence.timeline ??= paginated(
    `repos/:owner/:repo/issues/${number}/timeline`,
  );
  return evidence.timeline;
}

function loadRecoveryState(pr, number, comments, actor, evidence = {}) {
  const hasOverlappingLabels = pipelineLabels(pr).length > 1;
  let labelHistory = hasOverlappingLabels ? prTimeline(number, evidence) : [];
  let recovery = readPrState(pr, comments, [], actor, labelHistory);
  if (
    !hasOverlappingLabels &&
    recovery.state.stage === "review" &&
    (recovery.state.activeClarification ||
      recovery.state.conditionalClarifyHead)
  ) {
    labelHistory = prTimeline(number, evidence);
    recovery = readPrState(pr, comments, [], actor, labelHistory);
  }
  const { state } = recovery;
  if (
    state.stage === "clarify" ||
    state.stage === "clarifying" ||
    (state.stage === "review" &&
      (state.clarifyEnded || state.activeClarification)) ||
    (state.stage === "reviewing" && state.activeClarification)
  ) {
    evidence.inline ??= paginated(
      `repos/:owner/:repo/pulls/${number}/comments`,
    );
    if (evidence.inline.length)
      recovery = readPrState(
        pr,
        comments,
        evidence.inline,
        actor,
        labelHistory,
      );
  }
  return recovery;
}

function digest(...values) {
  return createHash("sha256").update(JSON.stringify(values)).digest("hex");
}

// Reuse the same linked-issue evidence for decisions and pending blocks.
function escalationContext(number, evidence) {
  if (evidence.escalationContext) return evidence.escalationContext;
  const { body } = JSON.parse(gh("pr", "view", number, "--json", "body"));
  const issue = body?.match(
    /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?) +#([1-9][0-9]*)\b/i,
  )?.[1];
  let issueBody;
  if (issue) {
    try {
      const linked = JSON.parse(
        gh("api", `repos/:owner/:repo/issues/${issue}`),
      );
      if (!linked.pull_request) issueBody = linked.body ?? "";
    } catch (error) {
      if (!/\(HTTP 404\)\s*$/.test(error.stderr ?? "")) {
        evidence.escalationContext = { unavailable: true };
        return evidence.escalationContext;
      }
    }
  }
  evidence.escalationContext = { body, issue, issueBody };
  return evidence.escalationContext;
}

function escalationSpec({ body, issueBody }, finding) {
  if (issueBody !== undefined && finding)
    return digest(body, issueBody, finding.body);
}

function commentPosition(timeline, id) {
  return timeline.findIndex(
    (entry) => entry.event === "commented" && entry.id === id,
  );
}

function isStageLabel({ event, label }) {
  return event === "labeled" && stages.has(label?.name);
}

function pendingEscalationBlock(number, recovery, evidence, blockDigest) {
  const { state, escalationBlock: block, notices } = recovery;
  if (!block) return;
  const blocked = state.stage === "blocked";
  if (
    !blocked &&
    (state.stage !== block.stage ||
      state.head !== block.head ||
      state.base !== block.base ||
      blockDigest !== block.blockDigest)
  )
    return;

  const timeline = prTimeline(number, evidence);
  const start = commentPosition(timeline, block.commentId);
  if (start < 0) return;
  const since = timeline.slice(start + 1);
  if (!blocked) {
    if (!since.some(isStageLabel)) return block;
    return;
  }

  // Associate the notice with the first block after its checkpoint. A later
  // block after explicit resumption must never replay this checkpoint.
  const applied = since.findIndex(
    (entry) => isStageLabel(entry) && entry.label.name === "agent:blocked",
  );
  if (
    applied < 0 ||
    since
      .slice(applied + 1)
      .some(
        (entry) =>
          entry.event === "unlabeled" && entry.label?.name === "agent:blocked",
      )
  )
    return;
  const labels = state.extraLabels.split(",");
  const overlap = labels.includes("agent:clarify");
  const source = labels.includes(`agent:${block.stage}`)
    ? `agent:${block.stage}`
    : "";
  if (!notices.has(overlap) && !(notices.has(true) && !overlap))
    return { ...block, overlap, source, notify: true };
  if (source) return { ...block, overlap, source };
}

function escalationState(number, recovery, actor, comments, evidence) {
  const { state, reservation, launch, launchResult, resolve } = recovery;
  const active = ["escalate", "escalating"].includes(state.stage);
  const fields = {
    escalationId: reservation?.commentId ?? "",
    escalationStatus: "",
    escalationDecision: "",
    escalationIssue: reservation?.issue ?? "",
    escalationFinding: reservation?.finding ?? "",
    escalationHandoff: false,
    escalationReason: "",
    escalationDigest: "",
    escalationSpent: Boolean(launch),
    escalationAttempt: launch?.attempt ?? 0,
    escalationBudget: reservation?.budget ?? "",
  };
  if (
    !reservation ||
    !(active || ["changes", "resolving"].includes(state.stage))
  )
    return fields;

  const timeline = prTimeline(number, evidence);
  const origin = commentPosition(timeline, (launch ?? reservation).commentId);
  const next = timeline
    .slice(origin + 1)
    .find(
      (entry) =>
        isStageLabel(entry) &&
        !["agent:escalate", "agent:escalating"].includes(entry.label.name),
    );
  if (active && next) {
    if (launch) fields.escalationStatus = "spent";
    else {
      fields.escalationId = "";
      fields.escalationBudget = "";
    }
    return fields;
  }
  const labels = timeline.filter(isStageLabel);
  const offset = state.stage === "resolving" ? -2 : -1;
  const handoff =
    launch &&
    !active &&
    next &&
    labels.at(-1)?.label.name === `agent:${state.stage}` &&
    labels.at(offset) === next &&
    next.label.name === "agent:changes" &&
    labels.at(offset - 1)?.label.name === "agent:escalating";
  if (!active && !handoff) return fields;
  fields.escalationHandoff = Boolean(handoff);

  const handoffPosition = handoff ? timeline.indexOf(next) : -1;
  let decision;
  if (launch) {
    for (const comment of comments) {
      if (String(comment.user?.id) !== actor) continue;
      const verdict = escalationVerdict(comment.body ?? "", reservation);
      if (!verdict) continue;
      const position = commentPosition(timeline, comment.id);
      if (position <= origin || (handoff && position >= handoffPosition))
        continue;
      decision = { ...verdict, id: comment.id, body: comment.body };
      break;
    }
  }

  if (active && launch && !launchResult && !decision) {
    fields.escalationStatus = "uncertain";
    return fields;
  }
  fields.escalationStatus = "stale";
  if (
    origin < 0 ||
    state.head !== reservation.head ||
    state.base !== reservation.base ||
    String(recovery.finding?.id) !== reservation.finding
  )
    return fields;
  const blocker = comments.find(({ id }) => String(id) === reservation.finding);
  const context = escalationContext(number, evidence);
  if (context.unavailable) {
    fields.escalationStatus = "unavailable";
    return fields;
  }
  if (context.issue !== reservation.issue) return fields;
  if (context.issueBody === undefined) {
    fields.escalationStatus = "missing-issue";
    return fields;
  }
  if (escalationSpec(context, blocker) !== reservation.spec) return fields;
  if (!decision) {
    fields.escalationStatus = !launch
      ? "reserved"
      : launchResult === "retry" && !handoff
        ? "retry"
        : "inconclusive";
    return fields;
  }
  fields.escalationDigest = digest(decision.id, decision.body);
  if (
    handoff &&
    (decision.verdict !== "continue" ||
      (state.stage === "resolving" &&
        resolve?.escalationDigest !== fields.escalationDigest))
  )
    return fields;
  fields.escalationStatus = decision.verdict;
  fields.escalationDecision = decision.id;
  fields.escalationReason = decision.reason
    .replace(/[|*_`[\]\\]/g, " ")
    .slice(0, 240);
  return fields;
}

function checkExistingActor(actor) {
  const prs = paginated("repos/:owner/:repo/pulls?state=open&per_page=100");
  for (const pr of prs) {
    const labels = pipelineLabels(pr);
    if (pr.head?.repo?.id !== pr.base?.repo?.id) continue;
    const comments = paginated(
      `repos/:owner/:repo/issues/${pr.number}/comments`,
    );
    const spent = comments.find(
      (comment) =>
        maintainer.has(comment.author_association) &&
        recordFrom(comment.body ?? "")?.action === "escalate",
    );
    if (spent && String(spent.user?.id) !== actor) {
      throw new Error(
        "The selected GitHub account differs from an existing escalation checkpoint. Select the original saved login with SPACORY_GITHUB_LOGIN.",
      );
    }
    if (labels.length === 0 || labels.includes("agent:blocked")) continue;
    const authors = new Set(
      comments
        .filter(
          (comment) =>
            maintainer.has(comment.author_association) &&
            recordFrom(comment.body ?? ""),
        )
        .map((comment) => String(comment.user?.id)),
    );
    if (authors.size === 0) continue;
    if (!sha.test(pr.head?.sha))
      throw new Error("Missing PR head for checkpoint recovery");
    const livePr = {
      ...pr,
      state: "OPEN",
      isDraft: pr.draft,
      headRefOid: pr.head.sha,
      baseRefOid: pr.base?.sha,
    };
    const evidence = {};
    const checkpoints = new Set();
    for (const author of authors) {
      const { checkpoint } = loadRecoveryState(
        livePr,
        pr.number,
        comments,
        author,
        evidence,
      );
      if (checkpoint) checkpoints.add(checkpoint.commentId);
    }
    const current = comments.findLast((comment) => checkpoints.has(comment.id));
    if (current && String(current.user?.id) !== actor) {
      throw new Error(
        "The selected GitHub account differs from an existing orchestration checkpoint. Select the original saved login with SPACORY_GITHUB_LOGIN before starting recovery.",
      );
    }
  }
}

function ciGreen(number, approvedHead) {
  const { headRefOid, statusCheckRollup } = JSON.parse(
    gh("pr", "view", number, "--json", "headRefOid,statusCheckRollup"),
  );
  if (headRefOid !== approvedHead || !Array.isArray(statusCheckRollup))
    return false;

  const checks = statusCheckRollup.filter(
    (check) =>
      check.__typename === "CheckRun" || check.__typename === "StatusContext",
  );
  const builds = checks.filter(
    (check) =>
      check.__typename === "CheckRun" &&
      check.workflowName === "CI" &&
      check.name === "build-and-test",
  );
  const passing = new Set(["SUCCESS", "NEUTRAL", "SKIPPED"]);
  return (
    builds.length > 0 &&
    builds.every(
      (build) => build.status === "COMPLETED" && build.conclusion === "SUCCESS",
    ) &&
    checks.every((check) => passing.has(check.conclusion ?? check.state))
  );
}

function postCheckpoint(number, record) {
  const encoded = JSON.stringify(record).replace(/-->/g, "--\\u003e");
  gh("pr", "comment", number, "--body", `${prefix}${encoded} -->`);
}

function main([
  command,
  number,
  action,
  head,
  requests = "",
  role,
  escalationDigest = "",
  cap,
]) {
  if (!/^[1-9][0-9]*$/.test(number)) throw new Error("Invalid GitHub number");
  if (command === "check-actor") {
    checkExistingActor(number);
    return;
  }
  if (command === "ci-green") {
    if (!sha.test(action)) throw new Error("Invalid approved PR head");
    process.exitCode = ciGreen(number, action) ? 0 : 1;
    return;
  }
  if (command === "block-escalation") {
    const [revision, stage, reason, base, blockDigest] = [
      action,
      head,
      requests,
      role,
      escalationDigest,
    ];
    if (
      !sha.test(revision) ||
      !escalationBlockStages.has(stage) ||
      !reason ||
      !sha.test(base) ||
      !sha256.test(blockDigest)
    )
      throw new Error("Invalid escalation block checkpoint");
    postCheckpoint(number, {
      action: "escalation-block",
      head: revision,
      requests: [],
      stage,
      base,
      blockDigest,
      atCap: cap === "cap" || undefined,
      reason: reason.replace(/[|\r\n]/g, " "),
    });
    return;
  }
  if (command === "escalation-result" || command === "escalation-notified") {
    if (!sha.test(action) || !numberId.test(head))
      throw new Error("Invalid escalation checkpoint reference");
    const payload =
      command === "escalation-result"
        ? { ticket: head, attempt: Number(requests), outcome: role }
        : { block: head, overlap: requests === "true" };
    postCheckpoint(number, {
      action: command,
      head: action,
      requests: [],
      ...payload,
    });
    return;
  }
  if (command === "record") {
    const ids = requests ? requests.split(",") : [];
    if (
      !actions.has(action) ||
      action === "escalate" ||
      action.startsWith("escalation-") ||
      !sha.test(head) ||
      !ids.every((id) => requestId.test(id)) ||
      (role && !clarificationRoles.has(role)) ||
      (escalationDigest &&
        (action !== "resolve" || !sha256.test(escalationDigest)))
    ) {
      throw new Error("Invalid dispatcher checkpoint");
    }
    postCheckpoint(number, {
      action,
      head,
      requests: ids,
      role: role || undefined,
      escalationDigest: escalationDigest || undefined,
    });
    return;
  }
  if (!["read", "begin-escalation", "launch-escalation"].includes(command))
    throw new Error("Unknown PR state command");
  const pr = JSON.parse(
    gh(
      "pr",
      "view",
      number,
      "--json",
      "state,isDraft,isCrossRepository,labels,headRefOid,baseRefOid",
    ),
  );
  if (!sha.test(pr.headRefOid) || !sha.test(pr.baseRefOid))
    throw new Error("Missing PR head or base SHA");
  const active = pr.state === "OPEN" && !pr.isDraft && !pr.isCrossRepository;
  const actor = active ? gh("api", "user", "--jq", ".id").trim() : "";
  const comments = active
    ? paginated(`repos/:owner/:repo/issues/${number}/comments`)
    : [];
  const evidence = {};
  const recovery = active
    ? loadRecoveryState(pr, number, comments, actor, evidence)
    : readPrState(pr, [], [], actor);
  const { state } = recovery;
  const escalation = escalationState(
    number,
    recovery,
    actor,
    comments,
    evidence,
  );
  const { stage } = state;
  const escalating = stage === "escalate" || stage === "escalating";
  let blockDigest = "";
  if (
    active &&
    (escalating ||
      (action === "block" && recovery.launch) ||
      escalation.escalationHandoff ||
      stage === recovery.escalationBlock?.stage)
  ) {
    const context = escalationContext(number, evidence);
    if (context.unavailable) escalation.escalationStatus = "unavailable";
    if (escalating && !context.unavailable) {
      escalation.escalationIssue = context.issue ?? "";
      if (
        !escalation.escalationId &&
        context.issue &&
        context.issueBody === undefined
      )
        escalation.escalationStatus = "missing-issue";
    }
    const finding = comments.find(({ id }) => id === recovery.finding?.id);
    blockDigest = digest(
      context,
      finding?.id,
      finding?.body,
      escalation.escalationId,
      escalation.escalationStatus,
      escalation.escalationDigest,
    );
    if (command === "begin-escalation") {
      const spec = escalationSpec(context, finding);
      if (
        stage !== "escalate" ||
        state.head !== action ||
        state.base !== head ||
        blockDigest !== requests ||
        recovery.launch ||
        escalation.escalationId ||
        !spec
      )
        return;
      postCheckpoint(number, {
        action: "escalate",
        head: state.head,
        base: state.base,
        requests: [],
        issue: context.issue,
        spec,
        finding: String(finding.id),
        budget: role,
      });
      return;
    }
    if (command === "launch-escalation") {
      const status = escalation.escalationStatus;
      if (
        stage !== "escalating" ||
        state.head !== action ||
        state.base !== head ||
        blockDigest !== requests ||
        !["reserved", "retry"].includes(status) ||
        (status === "reserved" && role !== escalation.escalationBudget)
      )
        return;
      const attempt = escalation.escalationAttempt + 1;
      postCheckpoint(number, {
        action: "escalation-launch",
        head: state.head,
        requests: [],
        ticket: String(escalation.escalationId),
        attempt,
      });
      console.log(attempt);
      return;
    }
  }
  if (command !== "read") return;
  const pendingBlock = pendingEscalationBlock(
    number,
    recovery,
    evidence,
    blockDigest,
  );
  console.log(
    Object.values({
      ...recovery.state,
      ...escalation,
      escalationBlockDigest: blockDigest,
      escalationBlockReason: pendingBlock?.reason ?? "",
      escalationBlockAtCap: pendingBlock?.atCap ?? false,
      escalationBlockId: pendingBlock?.commentId ?? "",
      escalationBlockOverlap: pendingBlock?.overlap ?? false,
      escalationBlockSource: pendingBlock?.source ?? "",
      escalationBlockNotify: pendingBlock?.notify ?? false,
    }).join("|"),
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href
) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`GitHub PR state: ${error.message}`);
    process.exitCode = 1;
  }
}
