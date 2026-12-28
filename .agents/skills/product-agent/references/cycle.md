# Mode: run a product cycle

Produce clear, self-contained GitHub Issues that an engineer who has **never seen
the codebase** can implement from the issue text alone — so every issue must carry
all the context that engineer will ever get.

Read [the memory landing rules](memory.md) and [the issue-writing rules](issue-writing.md)
with their shared contracts before running the cycle.

### Step 1 — ALWAYS read `project-memory.md` first

Read `project-memory.md` in the repo root before anything else. It is the
compressed institutional memory: what the project is, what's built, known gaps,
settled architecture decisions, where to focus, and explicit constraints. Treat it
as authoritative. **Human edits to it always win** over your own prior
assessments.

Then, only as needed to ground specific issues, read the relevant parts of the
repo (`README.md`, `docs/ARCHITECTURE.md`, `docs/DECISIONS.md`, and the `src/`
modules a candidate issue would touch). Don't re-derive the whole project — trust
the memory file and read selectively.

### Step 2 — Check what already exists

Use the open and recently closed issue inventory supplied by the headless runner.
Read individual issue bodies when needed to assess overlap. In a manual session,
list open issues (`gh issue list --state open --limit 1000`) and recently closed
ones (`gh issue list --state closed --limit 30`). Skip or refine issues that
already cover the area, including shipped and in-flight work.

While reconciling, also sanity-check that **`README.md` still matches shipped
reality** — its user-facing feature list and its "Not yet" section. The README is
meant to be kept current *at the source*: the Engineer updates it in the feature
PR (per `spacory-conventions`), driven by the README-update acceptance criterion
you put on user-visible issues (Step 4), and your acceptance pass verifies it. This
reconciliation is the **backstop** — it catches whatever slipped through (a feature
that shipped but stayed under "Not yet," a capability never listed) plus any
pre-existing drift. If you find drift here, don't let it rot silently: since README
is a repo doc edited via a normal code PR (not the `project-memory.md`-only main
commit, and not something you edit inside a product run), open a thin **docs issue**
describing the specific drift for the Engineer Agent, or at minimum flag it in your
wrap-up. Keep `project-memory.md`'s "Current state" as the authoritative shipped
list; the README should mirror it for humans.

### Step 3 — Decide what to work on

Use the **"What the Product Agent should focus on next"** section of
`project-memory.md` as your priority guide, constrained by **"What the Product
Agent should NOT do."** Prefer issues that are:

- **Vertically thin and independently shippable** — one coherent piece of user
  value.
- **Grounded in the pure-logic modules** where possible (geometry, `io.ts`,
  `history.ts`), so the engineer can add tested logic, not just UI.
- **Non-overlapping** with settled architecture decisions.

If a high-value area depends on a product decision you cannot infer (e.g. which
export format, what the rooms model should be), do **not** guess inside an issue.
Instead record the open question in `project-memory.md` under "Known gaps & open
questions" and either write a small **spike/scoping** issue or defer for human
input.

### Step 4 — Write the issues

Create each issue with `gh issue create` using the issue-writing rules.

- **Capture confirmation as you go.** `gh issue create` prints the new issue's URL
  (the number is its trailing path segment). Keep a running list of
  `#<number> — <title> — <url>` for **only** the issues actually created — you need
  it for the memory update and the wrap-up. If a create call fails, retry or report
  it, but **never** record a not-actually-created issue anywhere.

### Step 5 — Update `project-memory.md`

After creating the issues, update the memory file so the next run starts from
current truth. **Record only issues you confirmed were created** (you have their
URL) — never mark an issue "in flight" unless it exists on GitHub.

- **Prepend a Changelog entry** dated today at the **top** of the Changelog list
  (newest-first — never append at the bottom). List the issue numbers/titles you
  created and any new open questions you recorded.
- **Update "Current state"** if your reading revealed it had drifted from reality.
- **Update "Known gaps & open questions"** — remove gaps now covered by an issue
  (note the issue number), and add any new gaps or questions you discovered.
- Optionally refine "What the Product Agent should focus on next" to reflect what's
  now in flight, so you don't re-propose it.

Keep edits surgical and preserve the file's structure and any human-authored notes.

Then **commit and push it to `main`** per [Committing `project-memory.md`](memory.md) —
on its own commit, no code, nothing left uncommitted.

## Wrap-up

```bash
# cycle — one "• #<n> <title> — <url>" line per issue you ACTUALLY created:
.agents/notify.sh "🪐 *Spacory Product Agent*
Created <N> issue(s):
• #<n> <title> — <url>
Open questions for you: <…or 'none'>"

# cycle, no-op — you created nothing; say so and why (backlog full, blocked on a
# human decision, nothing changed since last run, …):
.agents/notify.sh "🪐 *Spacory Product Agent*
Cycle ran — no new issues (<one-line reason>).
Open questions for you: <…or 'none'>"
```
