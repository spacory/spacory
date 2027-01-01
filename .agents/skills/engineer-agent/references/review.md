# Mode: review a PR

Read the [shared conventions](../../spacory-conventions/SKILL.md) and the
[definition of done](../../spacory-verify/SKILL.md).

Read the [Reviewer contract](../../../instructions/reviewer.md).

You are given **one PR number**. You are reviewing code you did **not** write and
will **not** change this run. Your output is one PR comment.

When the runner provides a pinned head and base, inspect that exact revision with
Git. A live `gh pr diff` or a branch checkout may follow a later push. Use the
pinned SHA verbatim on the `**Head:**` line in the verdict. In a manual pass,
resolve the PR head with `gh pr view --json headRefOid -q .headRefOid` before
reviewing and use that SHA. If the intended revision cannot be inspected, stop
without publishing a verdict for it.

### Step 1 — Read the PR and its spec

For an initial review, read the PR, its linked issue, and their discussion.

```bash
gh pr view <PR_NUMBER> --comments        # description, discussion, the "Closes #N" link
# Use the local Git diff for the runner's pinned revision.
gh issue view <ISSUE_NUMBER> --comments   # the issue the PR closes — the original spec
# Inline (line-level) review comments are NOT shown by `gh pr view --comments`:
gh api repos/{owner}/{repo}/pulls/<PR_NUMBER>/comments \
  --jq '.[] | "\(.path):\(.line // .original_line) — \(.user.login): \(.body)"'
```

For a re-review, start with the supplied diff stat, prior findings, and pinned
comparison range. Inspect the relevant hunks, callers, and tests for each open
finding and for regressions in the changes. Check for changes to the spec or PR
body and address open discussion, including inline feedback. Fetch the relevant
comments and any older context needed to interpret them. Widen the review when
the spec changes. If no comparable previous revision is available, use the
full pinned diff.

Reuse resolver or CI verification for routine checks when it covers the target
revision. Inspect more context or run focused tests when the evidence leaves a
material question open. You may check out the pinned commit to verify a claim.

### Step 2 — Judge correctness and convention adherence

Review for real bugs, missed edge cases, and adherence to this repo's conventions
(the `spacory-conventions` skill): every plan edit through `commit()` in the single
store; pure logic in tested modules, not components; cm coordinates; formatting is
Biome's job.

For spatial editing changes, verify the affected entities and operations against
the shared [capability parity contract](../../../../docs/WEBMCP.md#capability-parity-gate).
Check tests of the registered WebMCP callbacks or an explicit product deferral
for each affected capability.

This is the **engineering** lens — correctness, design, tests, conventions. Leave
user-value / UX / scope judgments to the Product Agent's acceptance pass.

#### Check behavior and recovery

1. Match the affected acceptance criteria to outcomes at the normal entry point.
   Check what the existing tests actually assert. Use a focused test or a
   temporary local reproduction when the suite misses a material case.
2. For stateful or event-driven changes, trace each affected handoff through its
   side effects and every write used for recovery. Reconstruct the state left by
   an interruption between separate writes, such as a checkpoint and a label
   update, or after a runner replies and before completion is recorded. Resume
   through the normal entry point with and without a new request waiting. Where
   relevant, also replay duplicate or out-of-order events and introduce a newer
   revision mid-run. Verify that pending work runs, completed work stays complete,
   and only current evidence advances the workflow.
3. On re-review, verify the previous findings on the new head and repeat these
   checks across the affected handoff, including entry, completion, and recovery.
   A fix that adds a write or a new route creates a new interruption point to
   check.

After finding a blocker, finish reviewing the affected behavior before posting a
verdict. Report all blockers you can verify on the revision under review in one
review comment.

Block on an unmet agreed requirement or a material regression in any feature
Spacory provides. Name the affected requirement or feature, describe a supported
scenario and its observable impact, and verify that the existing code leaves the
problem unresolved. Use a focused reproduction when the code trace leaves
doubt. State material verification gaps. If a blocker first appears in a
re-review, say when it was introduced if you can establish it.

On re-review of a challenged revision, answer Engineer's evidence directly.
Withdraw the finding if the evidence addresses it, or explain what supported
scenario still fails. Refer any remaining disagreement to the maintainer.

### Step 3 — Post one review comment

For a conditional verdict, add a separate `**Clarify:** engineer`,
`**Clarify:** product`, or `**Clarify:** both` line before the verdict. Engineer
handles PR title and description edits. Product handles changes to the linked spec.
Omit this line for other verdicts.

```bash
gh pr comment <PR_NUMBER> --body "🛠️ **Engineer review**

<one or two lines: is the change correct, and the one thing that matters most>

**Blocking** (omit this whole section when nothing blocks)
- <file:line> — <the problem, and just enough why to fix it>

**Head:** <40-character SHA reviewed>

**Verdict:** <approve / changes requested / approve pending non-code fixes> — <one-line rationale>"
```

Open with a one- or two-line read of the change, then list **Blocking** findings
**only if there are any** — each cited to `file:line` with just enough reasoning
to act on. These route to `resolve`, so they must be actionable; when nothing
blocks, drop the section and say so in the opening line. **Do not** modify code,
approve via `gh`, or merge. If the thread has open questions/suggestions (from
anyone), answer them concisely here too (see *Answering the thread*) rather than
leaving them hanging.

**Nits are optional and written for a human, not an agent.** The resolve pass is
driven by *blocking* findings, so a nit is never something the loop fixes on its
own — it's a note a person may choose to turn into a fresh `agent:changes`
request. So: raise a nit only if a human might actually want it acted on, phrase
it so they can decide at a glance, and prefer **no nits** over a dump of
everything you noticed. If no agent will ever action it and no human will care,
leave it out. A handful of genuinely useful nits is fine; a wall of them is
exactly the noise this section is trying to prevent.

**A conditional approval is NOT an `approve` — the verdict word decides what the
loop does next, so it must carry the condition.** The dispatcher parses only the
`**Verdict:**` line, so "approve — but fix the PR body first" is read as a clean
approve and the "but…" is silently dropped; the PR goes to `agent:accepted` and a
human can merge on the unmet condition (this is a real failure that has happened).
So:

- A **blocking code** finding → `changes requested` (routes to `resolve`).
- The code is right, but a **non-code artifact must be fixed before merge** — the
  **PR body/title no longer matches what shipped**, or the change deviated from the
  linked issue so the **issue spec must be corrected** — → `approve pending non-code
  fixes`. The dispatcher routes that to a `clarify` pass (which edits exactly those
  artifacts: Engineer→PR metadata, Product→issue body), then re-reviews. Name the
  specific artifact and the exact edit needed in the body.
- Only when **nothing** is outstanding — code, PR body, and spec all consistent —
  use a plain `approve`.

## Wrap-up

```bash
# review — done:
.agents/notify.sh "🛠️ *Spacory Engineer Agent*
🔎 Reviewed PR #<n> — <approve / changes requested> (commented on the PR)."
```
