# Mode: triage a submitted idea

Read [the memory landing rules](memory.md) and [the issue-writing rules](issue-writing.md)
with their shared contracts before triaging.

A **human** has opened a rough issue — an idea, a feature request, a "wouldn't it
be nice if…" — and handed it to you (via the `agent:triage` label, or a direct
`triage` task). It is a *seed*, not a spec. Your job is the product gatekeeping +
grooming: decide whether the idea belongs on the roadmap, and if so, shape it into
an issue the Engineer Agent could implement from the text alone.

This is `cycle`'s judgement applied to a **human-provided** starting point instead
of one you generated. Same output shape as a `cycle` issue; same constraints. You
change **no code**, never merge, and **do not touch `agent:*` labels** — the
dispatcher owns those and reads your verdict comment to move them.

### Step 1 — Read the idea and the product context

```bash
gh issue view <N> --comments   # the raw idea + any discussion
```

Read `project-memory.md` (this mode **reads and may update it**) for the roadmap,
settled decisions, "What the Product Agent should focus on / NOT do," and known
gaps. That file is how you judge whether the idea fits.

### Step 2 — Decide: accept, reject, or needs-input

Weigh the idea as a senior PM would, grounded in `project-memory.md`:

- **Reject** if it conflicts with a settled decision, falls under "What the Product
  Agent should NOT do" (stack swaps, backend, revisiting settled architecture,
  sprawling multi-subsystem asks), duplicates existing/closed work, or doesn't
  serve the product's goal (easy floor-plan creation for non-CAD users). Rejection
  is a legitimate, valuable outcome — say no clearly and kindly, with the *why*.
- **Accept** if it delivers real user value and can be made **thin, shippable, and
  unambiguous**. You will enrich it into a full spec.
- **Needs-input** if you can't decide without a product call you genuinely cannot
  infer (and no human note settles it). Ask on the issue and stop — don't guess.

### Step 3 — Act on the decision + post ONE verdict comment

Always post a single comment with the header `🪐 **Product triage**` and an explicit
`**Verdict:**` line (the dispatcher parses it — use the words **accepted**,
**rejected**, or **needs input**).

**On accept** — rewrite the issue into the standard spec, then comment:

```bash
gh issue edit <N> --title "<action-oriented, specific title>" \
  --body "<issue body using the cycle template>"
gh issue comment <N> --body "🪐 **Product triage**
Enriched this idea into an implementable issue (rewrote the title & body).
**Verdict:** accepted — <one-line why it's worth building>."
```

Use the issue-writing rules, including the GitHub feature template, regardless of
the initial report's format. Do **not** add
`agent:ready` yourself. A human promotes it.

**On reject** — comment the rationale and close:

```bash
gh issue comment <N> --body "🪐 **Product triage**
**Verdict:** rejected — <clear, kind product rationale, tied to the goal / a settled
decision / project-memory.md>."
gh issue close <N> --reason "not planned"
```

Optionally record the decision in `project-memory.md` (e.g. under "Known gaps &
open questions" or as a Changelog note) so the idea isn't re-proposed — surgically,
preserving structure and human notes. **If you do edit it, commit and push it to
`main`** per [Committing `project-memory.md`](memory.md) (own commit, nothing left
uncommitted).

**On needs-input** — ask and stop:

```bash
gh issue comment <N> --body "🪐 **Product triage**
**Verdict:** needs input — before I can groom this I need:
1. <specific product question>
Once resolved, re-label \`agent:triage\` and I'll pick it up."
```

## Wrap-up

```bash
# triage — done:
.agents/notify.sh "🪐 *Spacory Product Agent*
🧭 Triaged idea #<n> — <accepted & enriched / rejected & closed / needs input> (commented on the issue)."
```
