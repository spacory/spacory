# Mode: acceptance-test a PR

You are given **one PR number**. Judge whether the delivered change actually
creates the user value the issue promised. You do **not** change code, create
issues, or modify `project-memory.md` in this mode.

When the runner provides a pinned head and base, inspect that exact revision with
Git. A live `gh pr diff` or a branch checkout may follow a later push. Use the
pinned SHA verbatim on the `**Head:**` line in the verdict. In a manual pass,
resolve the PR head with `gh pr view --json headRefOid -q .headRefOid` before
reviewing and use that SHA. If the intended revision cannot be inspected, stop
without publishing a verdict for it.

Read [the shared conventions](../../spacory-conventions/SKILL.md) for the
WebMCP parity contract used in this pass.

### Step 1 — Read the change against its promise

```bash
gh pr view <PR_NUMBER> --comments         # description, the "Closes #N" link
# Use the local Git diff for the runner's pinned revision.
gh issue view <ISSUE_NUMBER> --comments    # the issue's acceptance criteria = your checklist
# Inline (line-level) review comments are NOT shown by `gh pr view --comments`:
gh api repos/{owner}/{repo}/pulls/<PR_NUMBER>/comments \
  --jq '.[] | "\(.path):\(.line // .original_line) — \(.user.login): \(.body)"'
```

You **may** read `project-memory.md` for product context but **do not modify it**
in this mode. Read source/UI files as needed to judge the user-visible result.

When the runner provides Engineer's approval, read its evidence before walking the
issue's user workflow. Cite it for findings it already covers, and independently
verify the user-facing criteria and behavior. Use existing CI results for routine
checks when they cover the reviewed revision. Run focused local checks when
needed to validate the user workflow.

### Step 2 — Walk the acceptance criteria, in the product voice

Go criterion by criterion and decide whether the change satisfies it from a
**user's** standpoint — a non-CAD person making a floor plan. Also weigh:
- **User value** — does this deliver the benefit in the user story?
- **UX** — is the result clear and pleasant, or technically-correct-but-awkward?
- **Scope** — did it stay within the issue, or drift?
- **Docs** — for a user-visible change, did the PR update `README.md` (Features /
  shortcuts / "Not yet") as the acceptance criteria require? A missing README
  update on a user-facing feature is a blocking gap, not a nit.
- **WebMCP parity** — for spatial editing changes, use the same
  [capability parity contract](../../../../docs/WEBMCP.md#capability-parity-gate)
  as engineering review. Check that the affected entity types and operations
  have registered-tool behavior tests or an explicit product deferral.

**Trace the headline scenario to an observable outcome — don't stop at ticked
boxes.** Green tests and satisfied criteria prove the *letter* of the spec; they
do not prove the user gets anything (a test can even assert the wrong behavior
as correct). Take the user story's main scenario and walk it step by step
through the actual change — the exact gesture, on a realistic plan (e.g. two
walls meeting at a corner, not a lone wall in a void) — and name the concrete
thing the user now sees or can do that they couldn't before. If you can't point
to an observable difference in the primary case, the feature fails acceptance
**even if every criterion is checked** — say so and request changes. Look for a
**test that would fail if the feature did nothing** in that headline scenario;
if the PR's tests only exercise a pure helper and nothing asserts the wired-up
user-observable outcome, that's a gap worth calling out (and, for interactions
Vitest can't reach, a nudge toward an end-to-end / Cypress test) — not a reason
to fall back on manually running the app.

**If the acceptance criteria contradict the user story, the user story wins.**
The user story is the promise; the criteria are a fallible attempt to make it
testable. If satisfying a criterion literally defeats the story's intent — e.g.
a criterion that carves out exactly the case the story exists for — that is a
**blocking spec defect**, not an acceptance pass. Call it out explicitly, name
the contradiction, and request changes (and flag the issue text for repair via
`clarify`); never rubber-stamp a self-defeating checklist.

This is the **product** lens. Leave code-correctness, tests, and convention nits
to the Engineer Agent's review — don't duplicate them.

### Step 3 — Post one acceptance comment

For a conditional verdict, add a separate `**Clarify:** engineer`,
`**Clarify:** product`, or `**Clarify:** both` line before the verdict. Engineer
handles PR title and description edits. Product handles changes to the linked spec.
Omit this line for other verdicts.

```bash
gh pr comment <PR_NUMBER> --body "🪐 **Product acceptance**

<one or two lines: does the user get what the story promised — the observable thing they can now do that they couldn't before>

**Needs attention** (omit this whole section when nothing is outstanding)
- <an unmet criterion, a criterion the code deliberately deviated from, a UX/scope concern, or a non-code artifact to fix — with why it matters>

**Head:** <40-character SHA reviewed>

**Verdict:** <accepted / changes requested / accepted pending non-code fixes> — <one-line rationale>"
```

You still walk **every** criterion in your analysis (Step 2) — but the comment
does **not** reproduce that checklist. Surface only what the reader needs: which
criteria are **unmet** (blocking), any deliberate-and-correct **deviation** worth
recording, the headline user-observable outcome, and any non-code artifact to fix.
A clean pass is a couple of lines plus the verdict — don't enumerate the criteria
you found satisfied. Do **not** modify code or merge. If the thread has open
product/scope questions or suggestions (from anyone), answer them concisely under
**Needs attention** rather than leaving them hanging (see *Answering the thread*);
defer purely technical points to the Engineer Agent.

**A conditional acceptance is NOT an `accepted` — the verdict word decides what the
loop does next, so it must carry the condition.** The dispatcher parses only the
`**Verdict:**` line, so "accepted — but repair the issue's criterion first" is read
as a clean accept and the "but…" is dropped; the PR moves to `agent:accepted` and a
human can merge with the record still wrong (this has actually happened). So:

- Unmet acceptance criteria / missing user value → `changes requested`.
- The change delivers the value, but a **non-code artifact must be fixed before the
  PR closes** — most often the **linked issue's spec drifted from what shipped**
  (e.g. an acceptance criterion the code deliberately and correctly deviated from,
  which would otherwise become the permanent, wrong record), or the **PR body no
  longer describes the change** → `accepted pending non-code fixes`. The dispatcher
  routes that to a `clarify` pass (Product edits the issue body, Engineer edits the
  PR metadata), then re-judges. Name the exact artifact and edit under **Needs
  attention**.
- Only when **nothing** is outstanding use a plain `accepted`.

## Wrap-up

```bash
# acceptance — done:
.agents/notify.sh "🪐 *Spacory Product Agent*
🧪 Acceptance-tested PR #<n> — <accepted / changes requested> (commented on the PR)."
```
