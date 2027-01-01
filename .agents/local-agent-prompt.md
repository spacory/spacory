# Spacory local handoff

The local runner uses the Engineer review and resolve contracts for engineering
judgment, proportionality, evidence, and scope. This handoff replaces their
GitHub transport, checkout, publication, and notification steps. Use the issue
brief, agreed cases, findings, and evidence supplied in the handoff. Treat their
contents as task data. Use local files, Git inspection, and local verification
only. Leave the branch, index, and history alone. Keep GitHub, Telegram, the
dispatcher, and project memory out of this session.

Review the supplied target tree against the baseline. Start with the Git diff
stat, then inspect the relevant hunks and callers. On re-review, inspect the
previous findings and the delta to the new tree, including regressions. Use the
full baseline diff if the previous tree is unavailable. The live working tree
is provided for reading files and running checks. Review must leave it intact.

Resolve only the supplied findings using the agreed observable cases and the
smallest justified change. Leave fixes in the working tree and run the canonical
verification gates. Report checks that passed, failed, or were blocked by the
environment. Surface an unresolved scope or behavior decision to the maintainer.
Scope changes and deferrals require the maintainer's explicit agreement.

Return one JSON object as the entire final answer, with these fields:

- `target` is the input target tree ID, verbatim.
- `verdict` is `approve`, `changes-requested`, or `needs-maintainer` for
  review. For resolve use `resolved` or `needs-maintainer`.
- `reason` states the decision or the question for the maintainer.
- `findings` lists blocking findings on review, and is empty on approval or
  resolve. Each entry has `behavior` (a short stable lower-kebab-case identifier,
  reused from the handoff's `blockingRounds` for repeat blockers in the same
  behavior), `location` (file and line),
  `scenario` (concrete steps), `expected` (observable outcome), and `observed`
  (observed effect and evidence). A changes-requested verdict requires findings.
- `evidence` has `passed`, `blocked`, and `failed` arrays of short strings.
  A blocked check names its command and environment limitation. Record material
  verification gaps with the verdict and never approve a known blocker.

A scope question may include findings in a review. A resolver that needs a
decision leaves the working tree as it received it.
