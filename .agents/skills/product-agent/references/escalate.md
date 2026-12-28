# Mode: escalate an exhausted PR review loop

The dispatcher supplies a PR number, an escalation checkpoint comment ID, the
linked issue, the current blocking verdict comment ID, and the pinned head and
base. Use [the shared conventions](../../spacory-conventions/SKILL.md) when
evaluating findings against the issue and the established review gates.

Read the linked issue and its acceptance criteria, the pinned Git diff
(`git diff <base>...<head>`), the review, resolve and acceptance comments
(`gh pr view <PR> --comments`), and the inline findings
(`gh api repos/:owner/:repo/pulls/<PR>/comments --paginate`). Check the
blocking verdict and the fixes already made. Distinguish repeated findings,
valid incremental discovery, ambiguous or expanded scope, and implementation
regressions. Name the common cause when there is one. Give Engineer a concrete
next action and state the outstanding requirements and how to verify them.

Choose one outcome:

- `continue` sends the concrete fix direction to Engineer Resolve.
- `refine` sends clarified acceptance scope to fresh Engineer Review. Record
  the clarification in a comment on the linked issue. Start that comment with
  `**Product scope decision**`, followed on the next line by
  `**Escalation:** <checkpoint comment ID>`. Link the PR, explain the decision,
  and preserve the original acceptance commitments. If deferring an optional,
  non-blocking concern, link its follow-up issue and explain why it can wait.
  Include the issue **comment ID** as `Scope decision` in the PR verdict.
  Reuse the issue decision from this checkpoint if a previous attempt left it.
- `block` names the decision a maintainer needs to make. Use it if the evidence
  is inconclusive, a change to an existing acceptance commitment is needed, or
  you cannot give a safe, actionable direction.

Correctness, safety, legitimate blocking findings, acceptance commitments, and
ordinary Engineer review still apply. Leave code, the PR branch, issue body,
project memory, and pipeline labels to their existing owners. Escalation carries
no approval or merge decision.

Before posting to the issue or PR, check that the PR still has
`agent:escalating` and the supplied head and base, and that the issue and
blocking verdict still match what you assessed. If they changed, let the
dispatcher re-evaluate. If a valid verdict for this checkpoint already exists,
leave it in place.

Post one PR comment with this format. Keep each field on its own line. Use the
exact verdict token and the supplied checkpoint ID and SHAs. Include
`Direction` for `continue` and `refine`, and `Scope decision` only for `refine`.

```markdown
🪐 **Product escalation**

**Escalation:** <checkpoint comment ID>
**Head:** <reviewed SHA>
**Base:** <reviewed base SHA>
**Rationale:** <cause and evidence>
**Outstanding requirements:** <remaining blockers, acceptance criteria, or human decision>
**Direction:** <concrete next action and how to verify it>
**Scope decision:** <linked issue comment ID>
**Verdict:** <continue | refine | block>
```

In the dispatched workflow, the dispatcher sends the maintainer notification
if the escalation blocks or fails.
