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
  "escalation-block",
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
  const scope = field("Scope decision");
  if (
    field("Escalation") !== String(checkpoint.commentId) ||
    field("Head") !== checkpoint.head ||
    field("Base") !== checkpoint.base ||
    !field("Rationale") ||
    !field("Outstanding requirements") ||
    (verdict === "continue" && !field("Direction")) ||
    (verdict === "refine" && (!field("Direction") || !numberId.test(scope))) ||
    !["continue", "refine", "block"].includes(verdict)
  )
    return;
  return { verdict, scope, rationale: field("Rationale") };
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
  let escalation;
  let escalationBlock;
  const interventions = [];
  const reviewCheckpoints = [];
  for (const comment of comments) {
    if (String(comment.user?.id) !== actor) continue;
    const record = recordFrom(comment.body ?? "");
    if (record) {
      if (record.action === "escalate") {
        escalation ??= { ...record, commentId: comment.id };
        continue;
      }
      if (record.action === "escalation-block") {
        escalationBlock = { ...record, commentId: comment.id };
        continue;
      }
      if (record.action === "clarification-blocked") {
        if (started.clarify) started.clarify.blocked = true;
        continue;
      }
      const action =
        record.action === "conditional-clarify" ? "clarify" : record.action;
      if (action === "review" && escalation) {
        reviewCheckpoints.push({
          id: comment.id,
          finding: currentFinding(result, pr.headRefOid),
          escalationDigest: record.escalationDigest,
        });
      }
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
    if (escalation) {
      const decision = escalationVerdict(comment.body ?? "", escalation);
      if (decision)
        interventions.push({ ...decision, id: comment.id, body: comment.body });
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
    escalation,
    interventions,
    reviewCheckpoints,
    escalationBlock,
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
      if (!/\(HTTP 404\)\s*$/.test(error.stderr ?? "")) throw error;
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

function escalationExit(timeline, escalation) {
  const start = commentPosition(timeline, escalation.commentId);
  if (start < 0) return;
  return timeline
    .slice(start + 1)
    .find(
      (entry) =>
        isStageLabel(entry) &&
        !["agent:escalate", "agent:escalating"].includes(entry.label.name),
    );
}

function escalationHandoff(timeline, state, exit) {
  if (!exit) return;
  const destination = ["changes", "resolving"].includes(state.stage)
    ? "changes"
    : "review";
  const labels = timeline.filter(isStageLabel);
  const active = labels.at(-1)?.label.name;
  if (active !== `agent:${state.stage}`) return;
  const inFlight = destination === "changes" ? "resolving" : "reviewing";
  const offset = state.stage === inFlight ? -2 : -1;
  const handoff = labels.at(offset);
  // Recover the label transition even if the decision has since been edited
  // or deleted. Subsequent loops must not reactivate this handoff.
  if (
    handoff === exit &&
    handoff.label.name === `agent:${destination}` &&
    labels.at(offset - 1)?.label.name === "agent:escalating"
  )
    return handoff;
}

function pendingEscalationBlock(
  number,
  recovery,
  evidence,
  blockDigest,
  actor,
) {
  const { state, escalationBlock: block } = recovery;
  if (!block) return;
  // Keep the source label until notification succeeds so the ordinary
  // wake and tick queues can discover an interrupted transition.
  const blocked = state.stage === "blocked";
  // Once the label is applied, finish delivering the recorded block notice.
  // Before it is applied, the evidence must still justify the transition.
  const hasSource = blocked
    ? state.extraLabels.split(",").includes(`agent:${block.stage}`)
    : state.stage === block.stage &&
      state.head === block.head &&
      state.base === block.base &&
      Boolean(blockDigest) &&
      blockDigest === block.blockDigest;
  if (!hasSource) return;
  const timeline = prTimeline(number, evidence);
  const start = commentPosition(timeline, block.commentId);
  if (start < 0) return;
  const stagesSince = timeline.slice(start + 1).filter(isStageLabel);
  const pending = blocked
    ? stagesSince.length === 1 && stagesSince[0].label.name === "agent:blocked"
    : stagesSince.length === 0;
  if (pending) return block;
  // A clarification can land while the dispatcher is writing its cap block.
  // Recover only our overlapping label write and preserve a maintainer block.
  if (
    blocked &&
    block.atCap &&
    state.extraLabels.split(",").includes("agent:clarify") &&
    stagesSince.length === 2 &&
    stagesSince.some(({ label }) => label.name === "agent:clarify") &&
    stagesSince.some(
      (entry) =>
        entry.label.name === "agent:blocked" &&
        String(entry.actor?.id) === actor,
    )
  )
    return { ...block, superseded: true };
}

function escalationState(number, recovery, actor, comments, evidence) {
  const { state, escalation, interventions, reviewCheckpoints } = recovery;
  const field = {
    escalationId: escalation?.commentId ?? "",
    escalationStatus: "",
    escalationDecision: "",
    escalationIssue: escalation?.issue ?? "",
    escalationFinding: escalation?.finding ?? "",
    escalationHandoff: false,
    escalationReason: "",
    escalationDigest: "",
  };
  if (!escalation) return field;
  const active = ["escalate", "escalating"].includes(state.stage);
  if (
    !active &&
    !["changes", "resolving", "review", "reviewing"].includes(state.stage)
  )
    return field;
  const timeline = prTimeline(number, evidence);
  const exit = escalationExit(timeline, escalation);
  if (active && exit) {
    field.escalationStatus = "spent";
    return field;
  }
  const handoff = active ? undefined : escalationHandoff(timeline, state, exit);
  if (!active && !handoff) return field;
  field.escalationHandoff = Boolean(handoff);
  field.escalationStatus = "stale";
  const handoffIndex = handoff ? timeline.indexOf(handoff) : -1;
  // Review checkpoints clear live verdicts. The first must supersede the
  // original finding, and retries must never clear a replacement finding.
  const reviews =
    handoff?.label.name === "agent:review"
      ? reviewCheckpoints.filter(
          ({ id }) => commentPosition(timeline, id) > handoffIndex,
        )
      : [];
  const finding = reviews.length ? reviews[0].finding : recovery.finding;
  if (
    state.head !== escalation.head ||
    state.base !== escalation.base ||
    String(finding?.id) !== escalation.finding ||
    reviews.slice(1).some(({ finding }) => finding) ||
    (state.stage === "review" && reviews.length && recovery.finding)
  )
    return field;
  const blocker = comments.find(({ id }) => String(id) === escalation.finding);
  const context = escalationContext(number, evidence);
  const { issue, issueBody } = context;
  if (issue !== escalation.issue) return field;
  if (issueBody === undefined) {
    field.escalationStatus = "missing-issue";
    return field;
  }
  if (escalationSpec(context, blocker) !== escalation.spec) return field;
  field.escalationStatus = "pending";
  let scopeDecisions;
  let scopeDecision;
  const intervention = interventions.find(({ id, verdict, scope }) => {
    if (handoff) {
      const position = commentPosition(timeline, id);
      if (position < 0 || position >= handoffIndex) return false;
    }
    if (verdict !== "refine") return true;
    scopeDecisions ??= paginated(`repos/:owner/:repo/issues/${issue}/comments`);
    scopeDecision = scopeDecisions.find(
      (decision) =>
        String(decision.id) === scope &&
        String(decision.user?.id) === actor &&
        decision.body?.startsWith(
          `**Product scope decision**\n**Escalation:** ${escalation.commentId}\n`,
        ),
    );
    return Boolean(scopeDecision);
  });
  if (!intervention) return field;
  const direction =
    handoff && (handoff.label.name === "agent:changes" ? "continue" : "refine");
  if (direction && intervention.verdict !== direction) return field;
  const escalationDigest = digest(
    intervention.id,
    intervention.body,
    scopeDecision?.id,
    scopeDecision?.body,
  );
  // The first checkpoint pins the direction for this handoff. A retry or
  // recovery must preserve that binding before its verdict can count.
  if (
    reviews.length &&
    (reviews[0].escalationDigest !== escalationDigest ||
      reviews.at(-1).escalationDigest !== escalationDigest)
  ) {
    field.escalationStatus = "stale";
    return field;
  }
  field.escalationDigest = escalationDigest;
  field.escalationStatus = intervention.verdict;
  field.escalationDecision = intervention.id;
  // Keep the shell's field separator and Telegram Markdown out of the notice.
  field.escalationReason = intervention.rationale
    .replace(/[|*_\x60[\]\\]/g, " ")
    .slice(0, 240);
  return field;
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
  if (command === "record") {
    const ids = requests ? requests.split(",") : [];
    if (
      !actions.has(action) ||
      action === "escalate" ||
      action === "escalation-block" ||
      !sha.test(head) ||
      !ids.every((id) => requestId.test(id)) ||
      (role && !clarificationRoles.has(role)) ||
      (escalationDigest &&
        (action !== "review" || !sha256.test(escalationDigest)))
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
  if (command !== "read" && command !== "begin-escalation")
    throw new Error(
      "Expected read, record, begin-escalation, check-actor, or ci-green",
    );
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
  if (
    command === "begin-escalation" &&
    (!active ||
      state.stage !== "escalate" ||
      state.head !== action ||
      state.base !== head ||
      recovery.escalation ||
      !recovery.finding)
  )
    return;
  const escalation = escalationState(
    number,
    recovery,
    actor,
    comments,
    evidence,
  );
  const { stage } = recovery.state;
  const escalating = stage === "escalate" || stage === "escalating";
  let blockDigest = "";
  if (
    active &&
    (escalating ||
      (action === "block" && recovery.escalation) ||
      escalation.escalationStatus === "missing-issue" ||
      stage === recovery.escalationBlock?.stage)
  ) {
    const context = escalationContext(number, evidence);
    if (escalating && !recovery.escalation && context.issue) {
      escalation.escalationIssue = context.issue;
      if (context.issueBody === undefined)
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
      // Charge the budget only for the context the cap lookup checked.
      if (blockDigest !== requests) return;
      const spec = escalationSpec(context, finding);
      if (!spec) return;
      postCheckpoint(number, {
        action: "escalate",
        head: state.head,
        base: state.base,
        requests: [],
        issue: context.issue,
        spec,
        finding: String(finding.id),
      });
      return;
    }
  }
  const pendingBlock = pendingEscalationBlock(
    number,
    recovery,
    evidence,
    blockDigest,
    actor,
  );
  console.log(
    Object.values({
      ...recovery.state,
      ...escalation,
      escalationBlockDigest: blockDigest,
      escalationBlockReason: pendingBlock?.reason ?? "",
      escalationBlockAtCap: pendingBlock?.atCap ?? false,
      escalationBlockSuperseded: pendingBlock?.superseded ?? false,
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
