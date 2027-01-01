# Mode: resolve review comments on a PR

Read the [shared conventions](../../spacory-conventions/SKILL.md) and the
[definition of done](../../spacory-verify/SKILL.md).

You are given **one PR number**. The PR's **whole thread** — the review and
acceptance comments **and any other comment on it** (see *Answering the thread*) —
is your spec for this run. You make the minimal changes that address them.

### Step 1 — Read the comments and the change

```bash
gh pr view <PR_NUMBER> --comments    # the ENTIRE thread = your spec, not just the headered verdicts
gh pr diff <PR_NUMBER>               # current state of the change
# Inline (line-level) review comments are NOT shown by `gh pr view --comments`.
# Read them too — a reviewer's feedback is often anchored to a specific line:
gh api repos/{owner}/{repo}/pulls/<PR_NUMBER>/comments \
  --jq '.[] | "\(.path):\(.line // .original_line) — \(.user.login): \(.body)"'
```

Address confirmed blockers and actionable nits that are cheap and in scope.
If feedback is ambiguous, ask for clarification on the PR and stop.

```bash
gh pr comment <PR_NUMBER> --body "❓ Before I resolve: <specific question about a comment>"
```

You may challenge a blocker once on the same revision. Quote the finding,
name the revision, and give concrete evidence for your objection. Leave the
revision intact and stop so a maintainer can
[request a fresh review](../../../../docs/AUTOMATION.md#maintainer-requests).
If Reviewer upholds the finding and you still disagree, ask the maintainer
to decide before editing.

### Step 2 — Check out the branch and make minimal fixes

```bash
gh pr checkout <PR_NUMBER>
```

Address the comments with the smallest correct change, staying within the PR's
original scope. Honor the same conventions as implement mode (`spacory-conventions`).
Don't expand scope or refactor unrelated code.

### Step 3 — Re-verify and push

Run the `spacory-verify` gates; they must be green:

```bash
npm run check && npx tsc -b && npm test
```

Push to the PR's head branch on the verified `origin` so the existing PR
updates. Leave merging the PR to the maintainer.

```bash
pr_branch="$(gh pr view <PR_NUMBER> --json headRefName,isCrossRepository --jq 'select(.isCrossRepository | not) | .headRefName')" &&
[ -n "$pr_branch" ] &&
git push origin "HEAD:refs/heads/$pr_branch"
```

Leave a PR comment that **replies to every open point on the thread** (see
*Answering the thread*), not just the headered findings: what you changed per
finding, and a one-line reply to any question or suggestion you didn't act on and
why. Keep it concise — a resolve comment is a follow-up, not a fresh essay. No AI
attribution in commits (repo policy).

Include the verified commit SHA on a `**Head:**` line and summarize the checks
that ran. This lets a fresh reviewer reuse the evidence for that revision.

## Wrap-up

```bash
# resolve — done:
.agents/notify.sh "🛠️ *Spacory Engineer Agent*
✅ Resolved review comments on PR #<n> — pushed; check + tsc + tests passing."
```
