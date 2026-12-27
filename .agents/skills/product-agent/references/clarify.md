# Mode: clarify product questions on an issue or PR

Read [the memory landing rules](memory.md).

Someone (a human or the Engineer Agent) has posted **questions** about *what or
why* — scope, desired behavior, which of two designs is right, what the feature
should do for the user. You give the **product** answer. Your primary output is a
reply comment; you change **no code** and never merge.

The invariant (mirrored on the Engineer side): **`clarify` does the non-code work
— answer the questions and, when an answer settles the spec, make the non-code edit
to the artifact you own (the issue body/title, `project-memory.md`).** A code change
is always the Engineer Agent's `resolve` — defer it.

### Step 1 — Read the open questions and the product context

```bash
gh issue view <N> --comments   # if it's an issue — the question thread + the spec
gh pr view <N> --comments      # if it's a PR — the question thread + the "Closes #N" link
# For a PR, inline (line-level) questions are NOT shown by `gh pr view --comments`:
gh api repos/{owner}/{repo}/pulls/<N>/comments \
  --jq '.[] | "\(.path):\(.line // .original_line) — \(.user.login): \(.body)"'
```

Read `project-memory.md` for context (this mode **may** read it). Identify the
questions still **open** and in your lane: scope, user value, desired UX, which
behavior is correct, whether something is in or out of scope.

### Step 2 — Answer in the product voice; defer the rest

Answer each open product question with a clear decision and a one-line *why*,
grounded in the project's goals and `project-memory.md`. If a question is purely
**technical** (feasibility, how the code works, effort), say so and **defer it to
the Engineer Agent by name** rather than guessing at implementation.

### Step 3 — Reply, and update the spec only if the answer changes it

```bash
gh issue comment <N> --body "🪐 **Product clarification**
- Q: <the question> → <decision> — <one-line why>.
- Q: <technical question> → deferring to the Engineer Agent (out of product lane)."
```

(Use `gh pr comment <N>` if the questions are on a PR.) If a decision **changes the
spec**, make it durable — surgically edit the **issue body** to match, and/or record
the decision in `project-memory.md` (e.g. resolve an entry under "Known gaps & open
questions"), preserving the file's structure and any human notes. **If you edit
`project-memory.md`, commit and push it to `main`** per
[Committing `project-memory.md`](memory.md) (on its own commit, nothing left uncommitted). If it
doesn't change the spec, the reply comment alone is enough. Never touch application
code or merge.

## Wrap-up

```bash
# clarify — done:
.agents/notify.sh "🪐 *Spacory Product Agent*
💬 Answered the product questions on #<n> (replied on the thread<; updated the spec if relevant>)."
```
