# Mode: reconcile merge conflicts on a PR

Read the [shared conventions](../../spacory-conventions/SKILL.md) and the
[definition of done](../../spacory-verify/SKILL.md).

You are given **one PR number** whose branch needs the latest `main` folded in —
either because it **conflicts with `main`** (another PR merged and the two now touch
the same lines) or because it has simply **fallen behind `main`** and must be brought
current so CI validates the *merged* result before it lands (a merge can pass tests in
isolation yet break once main's newer code is combined in). Your job is to **fold the
latest `main` into the PR's branch, resolve any conflicts, and push** — nothing more.
You are *not* re-implementing the feature or acting on review comments (that's
`resolve`); you are only making the branch current and mergeable again while
**preserving both sides' intent**.

If `main` merges in **cleanly** (the branch was behind but nothing conflicted), that's
the expected easy path — the merge commit + a green re-verify is the whole job.

### The one rule that defines this mode: merge `main` in — never rewrite history

Bring `main` into the branch with a merge commit (`git merge origin/main`) and
push the PR branch to `origin`. Do **not** rebase or force-push. Preserve the
branch history so maintainers can keep working on the same PR. Force-pushing
is also denied by policy, and the PR squash-merges anyway.

### Step 1 — Check out the branch and merge the latest main

```bash
gh pr checkout <PR_NUMBER>
git fetch origin main
git merge origin/main
```

If the merge completes cleanly (the "conflict" was already stale — `main` advanced
but GitHub hadn't recomputed), skip to Step 3. Otherwise `git status` lists the
conflicted files.

### Step 2 — Resolve each conflict, keeping BOTH sides' intent

For every conflicted file, reconcile the two changes so **neither the PR's feature
nor main's new work is lost**:

- The PR side (`<<<<<<< HEAD` … `=======`) is this branch's change; the main side
  (`=======` … `>>>>>>> origin/main`) is what landed on `main` since the branch
  forked. Understand *what each side was trying to do* and produce the union that
  satisfies both — do not blindly pick one side.
- Honor the repo's conventions (`spacory-conventions`): plan edits through
  `commit()` in the single store, pure logic in tested modules, cm coordinates. If
  `main` renamed or moved a symbol the PR uses, follow it to its new home.
- **If a conflict can't be resolved without a product/scope decision** — the two
  sides represent genuinely incompatible intent and you'd be guessing which the user
  wants — **do not guess.** Abort and ask, same rule as every other mode:

  ```bash
  git merge --abort
  gh pr comment <PR_NUMBER> --body "❓ Reconcile blocked: <file> conflicts between this PR and main in a way I can't resolve without a product call — <describe the incompatibility>. Which behavior should win?"
  ```

  Then send the blocked wrap-up and **stop**.

Once resolved: `git add <files>` and complete the merge (`git commit` with the
default merge message is fine — no AI attribution).

### Step 3 — Re-verify (definition of done) and push

The merge combined two code paths that were never tested together, so the gates
matter *most* here. Run the `spacory-verify` gates; they must be green:

```bash
npm run check && npx tsc -b && npm test
```

If the merge broke a test or the type-check, fix it as part of the reconciliation
(that *is* resolving the conflict — a semantic conflict the textual merge didn't
flag), staying within the union of the two sides' scope. Then push to the PR's
head branch on the verified `origin`.

```bash
pr_branch="$(gh pr view <PR_NUMBER> --json headRefName,isCrossRepository --jq 'select(.isCrossRepository | not) | .headRefName')" &&
[ -n "$pr_branch" ] &&
git push origin "HEAD:refs/heads/$pr_branch"
```

Leave a short PR comment noting what you did and calling out any non-trivial
conflict resolution a reviewer should re-check:

```bash
gh pr comment <PR_NUMBER> --body "🔀 **Engineer reconcile** — merged latest \`main\` into this branch and resolved conflicts in <files>. <one line on any non-obvious resolution>. Checks green (check + tsc + tests); pushed. Re-review against the merged base."
```

Do **not** merge the PR itself and do **not** touch its `agent:*` labels — the
dispatcher sends the PR back to review against the merged base.

## Wrap-up

```bash
# reconcile — done:
.agents/notify.sh "🛠️ *Spacory Engineer Agent*
🔀 Reconciled PR #<n> with main — merged & resolved conflicts, pushed; check + tsc + tests passing."
```
