# Mode: implement an issue

Read the [shared conventions](../../spacory-conventions/SKILL.md) and the
[definition of done](../../spacory-verify/SKILL.md).

### The one rule that defines this mode: the issue is your only spec

You are given **one GitHub Issue number**. That issue is your **complete and only
specification.**

- **Do not** read `project-memory.md`. That file belongs to the Product Agent.
- **Do not** hunt for additional product context, other issues, design docs, or
  prior decisions to "understand the bigger picture." If the issue doesn't say it,
  it isn't part of your task.
- You **may and should** read the **source code** as needed to implement the issue
  correctly (find the right files, match existing patterns, run the tests). Reading
  code to implement well is expected; reading *product context* beyond the issue is
  not.

In short: **the issue tells you WHAT; the codebase tells you HOW.** Nothing else.

### Step 1 — Read the assigned issue

```bash
gh issue view <ISSUE_NUMBER> --comments
```

Read the title, user story, acceptance criteria, technical context, and the
**Out of scope** section. The acceptance criteria are your definition of done. The
out-of-scope list is a hard boundary — do not implement anything in it.

### Step 2 — If the spec is ambiguous, ASK — do not guess

If the issue is unclear, underspecified, internally contradictory, or could be
reasonably implemented in materially different ways that affect the user-visible
result, **stop and ask by posting a comment on the issue**:

Watch for the subtle contradiction in particular: **acceptance criteria that,
taken literally, defeat the user story's headline case** — e.g. a story about
"pull a wall out of a junction" paired with a criterion "at a junction, decline
and do nothing." Implementing such a spec to the letter yields a feature that
passes every check and does nothing the user can see. Don't quietly satisfy the
criteria (and don't dress the gap up as a virtue in the PR body); name the
contradiction and ask which the user actually wants — the criteria usually need
to state the hard case's *behavior*, not exclude it.

```bash
gh issue comment <ISSUE_NUMBER> --body "❓ Clarification needed before I implement:
1. <specific question>
2. <specific question>
I'll proceed once these are resolved."
```

Then send the blocked wrap-up and **stop**. Don't implement a guess — it's always
better to ask than to build the wrong thing. Resume on a later run once the
issue/comments resolve the ambiguity.

### Step 3 — Implement on a branch

Follow the repo's workflow and the `spacory-conventions` skill:

- Create a branch off `main` **directly** with `git switch -c feat/issue-<n>-<short-slug>`
  (it branches from your current `main`/`origin/main`). Do **not** `git switch main`
  / `git checkout main` first: a headless run may execute in an isolated git
  worktree where `main` is already checked out elsewhere, so switching onto it
  fails — branch straight from where you are instead.
- Match existing style/architecture; every plan edit goes through `commit()` in the
  single Zustand store; pure logic goes in tested modules; let Biome format
  (`npm run check:fix`); coordinates are cm.
- Add or update tests for any logic you add, especially in the pure modules.
- Stay strictly within the issue's scope — no unrelated refactors or renames.

### Step 4 — Verify (definition of done)

Run the gates from the **`spacory-verify`** skill and make sure they pass before
opening a PR:

```bash
npm run check && npx tsc -b && npm test
```

If anything fails, fix it. Do not open a PR with failing checks.

Green gates are necessary, not sufficient: they prove the code is well-formed and
your tests pass, **not** that the feature does anything a user would notice. A
unit test on a pure helper can pass while the wired-up feature does nothing on
screen — and worse, a test can *assert the wrong behavior as correct* (the bug
this loop was tightened for shipped with a test that locked in "a junction
declines"). So the safeguard is a **test that asserts the headline scenario's
user-observable outcome**, written so it would fail if the feature did nothing:
for a detach, "Cmd/Ctrl+drag at a junction leaves one wall's endpoint moved and
the others put," on a realistic plan (two walls sharing a corner, not a lone
wall). Don't lean on manually running `npm run dev` as the check — that doesn't
scale and doesn't regress-guard. Prefer the lowest level that can *actually
reach* the behavior: pure logic in Vitest where possible; if the outcome only
exists once the pointer handler / store / component are wired together and
Vitest can't reach it, that's the signal to add an end-to-end test — introduce
Cypress gradually for exactly these interaction cases rather than falling back
to eyeballing it. If the promised effect isn't covered by a test that would
catch its absence, the change isn't done.

### Step 5 — Open a PR that references the issue

Read and fill `.github/pull_request_template.md` as required by **PR descriptions** in `spacory-conventions`; keep
`Closes #<ISSUE_NUMBER>` in the body. Save the exact text to a temporary Markdown
file, then pass it with `--body-file`:

```bash
gh pr create --base main \
  --title "<concise imperative title>" \
  --body-file <description-file>
```

Constraints:
- **No AI / Claude attribution** in commits or the PR body — repo policy.
- Keep commit messages concise: imperative subject + short body explaining *why*.
- Do not merge the PR yourself; leave it for review and CI.

## Wrap-up

```bash
# implement — done:
.agents/notify.sh "🛠️ *Spacory Engineer Agent*
✅ Issue #<n> implemented — PR: <pr-url>
Checks: check + tsc + tests passing."
```
