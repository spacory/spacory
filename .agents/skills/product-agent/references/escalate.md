# Mode: escalate an exhausted PR review loop

The dispatcher authorizes the run and supplies a PR number, the reservation
comment ID, the linked issue, the current blocking verdict comment ID, and the pinned head and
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

Choose one outcome.

- `continue` gives Engineer Resolve a concrete fix and verification steps under
  the existing acceptance criteria.
- `needs maintainer` names the decision required for a scope change, deferral,
  or inconclusive result. Use the existing maintainer or clarification workflow
  for any subsequent scope decision.

Correctness, safety, legitimate blocking findings, acceptance commitments, and
ordinary Engineer review still apply. Leave code, the PR branch, issue body,
project memory, and pipeline labels to their existing owners. Escalation carries
no approval or merge decision.

Before posting to the PR, check that the PR still has
`agent:escalating` and the supplied head and base, and that the issue and
blocking verdict still match what you assessed. If they changed, let the
dispatcher re-evaluate. If a valid verdict for this checkpoint already exists,
leave it in place.

Post one PR comment with this format. Keep each field on its own line. Use the
exact verdict token and the supplied checkpoint ID and SHAs. Use `Direction`
for the fix and verification steps or the decision the maintainer needs to make.

```markdown
🪐 **Product escalation**

**Escalation:** <checkpoint comment ID>
**Head:** <reviewed SHA>
**Base:** <reviewed base SHA>
**Rationale:** <cause and evidence>
**Outstanding requirements:** <remaining blockers, acceptance criteria, or human decision>
**Direction:** <fix and verification steps, or maintainer decision required>
**Verdict:** <continue | needs maintainer>
```

In the dispatched workflow, the dispatcher sends the maintainer notification
if the escalation blocks or fails.
