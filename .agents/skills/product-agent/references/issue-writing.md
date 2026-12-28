# Writing implementable issues

Use these rules for new cycle issues and triage rewrites. Read the repo's
[conventions](../../spacory-conventions/SKILL.md) and
[definition of done](../../spacory-verify/SKILL.md) for issue technical context.

Read `.github/ISSUE_TEMPLATE/feature.md` as the canonical body structure for
ready-to-implement issues, even when the issue is a fix or internal improvement.
CLI/API authors must apply the template
explicitly; use its headings in order, omit optional sections when they do not
apply, and replace the prompts with actual content. Do not copy YAML front
matter or placeholder comments into the issue body.

Use a short, action-oriented, specific title (e.g. "Export the current plan as
a PNG image"). In addition to the template, follow these product-writing rules:

- **Acceptance criteria:** Define "done" with concrete inputs, outputs, edge
   cases and what the user sees.
   Where pure logic is involved, state that unit tests are expected. **For a
   user-visible change** (a feature, a keyboard shortcut, a capability leaving the
   README's "Not yet" list), add a criterion that **`README.md` is updated in the
   same PR**, and spell out the exact delta — which Features bullet to add, which
   shortcut row, which "Not yet" item to remove — so the Engineer, who reads only
   this issue, can do it precisely. Omit this for purely internal issues (bug
   fixes with no visible change, refactors, automation/tooling).
- **WebMCP parity:** For new or changed spatial editing behavior, name the affected
   entity types and operations. Require matching WebMCP support and behavior tests
   unless a product decision explicitly defers the exact capability with a
   rationale and tracking issue. Interface-only changes need no additional tool.
- **Interaction context (optional):** For a user-facing change, check the
   closest shipped workflow. Include this section when that precedent clarifies
   how the new capability fits into the editor. Name or link the precedent and
   briefly describe what should feel familiar to the user and any intended
   difference. Put required behavior in the acceptance criteria. Leave technical
   choices to Engineer and skip details already covered by shared conventions or
   the criteria. If a consequential UX choice remains open, use the mode's
   existing deferral or needs-input path before presenting the issue as ready to
   implement.
- **Technical context:** Write the issue to be **fully self-contained**, because
   whoever implements it works from the issue text alone. Include: which
   files/modules are relevant and what they do, the relevant data model (`Plan` /
   `Wall` / `Item`), the `commit()` chokepoint and single-store rule, the
   pure-module-with-tests convention, and the project's definition of done (`npm run
   check && npx tsc -b && npm test`). Link to repo paths like
   `src/geometry/junction.ts`. Assume no prior knowledge of the *specifics* of the
   code, but assume the reader is already working in this repo.
   (These conventions are captured in the `spacory-conventions` and
   `spacory-verify` skills.) **Write this as plain technical prose about the code** —
   do **not** narrate the agent workflow or address the reader as "the Engineer
   Agent" inside the issue (e.g. no "the Engineer Agent reads only this issue, so…").
   The self-containment is a constraint on *how you write*, not a sentence that
   belongs in the ticket. **Do not open with a generic description of what Spacory is
   or its stack** — no "Spacory is a client-only React 18 + TypeScript app that
   renders the floor plan as SVG, built with Vite" preamble. The reader knows what
   repo they're in. Lead straight with the relevant files, and mention a stack or
   platform fact only where it directly bears on *this* change (e.g. "runs in the
   browser, so use the File System Access API's fallback").
- **Out of scope:** Keep the issue thin; link related/follow-up issues.

Guidance:
- Give enough context to remove ambiguity, but don't over-specify the
  implementation — the engineer owns the "how." Constrain via acceptance criteria
  and necessary facts, not by dictating code.
- **Acceptance criteria must not contradict the user story.** Before you post,
  re-read the criteria against the story and check that satisfying *all* of them
  literally delivers the promised benefit — especially the story's headline case.
  A criterion that excludes exactly the scenario the story is about (e.g. "detach
  a wall from a junction" + "at a junction, decline") produces a feature that
  passes every check and does nothing the user can see. If a hard case needs a
  fallback, spell out the *behavior* it should have, don't carve the case out.
  When you defer an edge as out of scope, confirm the *common* case still lands
  in scope; if excluding the edge guts the story, the story or the scope is wrong.
- Respect every constraint in "What the Product Agent should NOT do" (no stack
  swaps, no backend, no revisiting settled decisions, no AI attribution, no
  sprawling multi-subsystem issues).
- Add labels if helpful (e.g. `enhancement`, `good first issue`) when they exist.
