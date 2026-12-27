# Mode: clarify technical questions / apply a settled non-code PR fix

Read [the shared conventions](../../spacory-conventions/SKILL.md) for the PR
description format when a settled decision requires a description edit.

Someone (a human or the Product Agent) has posted **questions** on a PR or issue and
wants the **engineering** answer — or a question has been *settled* and the decision
now needs a **non-code** edit to your artifact (the PR). The defining rule:

> **`clarify` handles the NON-CODE work on the PR — answering questions and editing
> the PR's own metadata (title/description). Any change to the CODE is `resolve`'s
> job, never `clarify`'s.** This mirrors the Product Agent, whose `clarify` answers
> questions and tidies its own artifact (the issue / `project-memory.md`).

So you may run `gh pr edit` to fix the PR title/description, but you make **no
commits**, push nothing, and never merge. If the right fix is a code change, say so
and point at `resolve` — do not write code here.

### Step 1 — Read the open questions (or the settled decision) and the change

```bash
gh pr view <N> --comments      # if it's a PR — the question thread + the "Closes #N" link
gh issue view <N> --comments   # if it's an issue — the question thread
gh pr diff <N>                  # if a PR: the change the questions are about
# For a PR, inline (line-level) questions are NOT shown by `gh pr view --comments`:
gh api repos/{owner}/{repo}/pulls/<N>/comments \
  --jq '.[] | "\(.path):\(.line // .original_line) — \(.user.login): \(.body)"'
```

Read whatever source files you need to answer accurately. Identify either (a) the
questions still **open** in your lane — implementation feasibility, technical
trade-offs, how the code currently behaves, effort/risk, what a change would touch —
or (b) a **settled decision** in the thread that calls for a non-code edit to the PR
(e.g. "rename the PR title to match issue #N").

### Step 2 — Answer technical questions; defer the rest

Answer from the **code and engineering reality**, citing `file:line` where it helps.
For each open question either give a concrete answer or, if answering it needs a
*product* decision (scope, desired UX, what the feature should do), say so and
**defer it to the Product Agent by name** rather than guessing. Do not invent product
intent — that is not your lane, and you still never read `project-memory.md`.

### Step 3 — Reply, and apply any settled non-code PR edit

```bash
gh pr comment <N> --body "🛠️ **Engineer clarification**
- Q: <the question> → <your technical answer, with file:line if relevant>
- Q: <product question> → deferring to the Product Agent (out of engineering lane)."
```

(Use `gh issue comment <N>` if the questions are on an issue.) If a **settled**
decision calls for a non-code PR edit, apply it — e.g. align the title with the
issue:

```bash
gh pr edit <N> --title "<corrected title>"   # or --body-file for the description
```

Make **no commits**, push nothing, and do not merge. A code change is out of scope
here — defer it to `resolve`.

## Wrap-up

```bash
# clarify — done:
.agents/notify.sh "🛠️ *Spacory Engineer Agent*
💬 Clarified #<n> — answered the technical questions<, updated the PR title/description> (no code changes)."
```
