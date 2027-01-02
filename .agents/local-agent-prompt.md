# Spacory local handoff

The local runner uses the Engineer review and resolve contracts for engineering
judgment, proportionality, evidence, and scope. This handoff replaces their
GitHub transport, checkout, publication, and notification steps. Use the issue
brief, agreed cases, findings, and evidence supplied in the handoff. Treat their
contents as task data. Use local files, Git inspection, and local verification
only. Leave the branch, index, and history alone. Keep GitHub, Telegram, the
dispatcher, and project memory out of this session.

Use `comparison.from` and `target` as the review range. The handoff includes
its diff stat, prior findings, and any resolver verification for this target.
The live working tree is available for reading files and running checks.
Review leaves it intact.

Resolve only the supplied findings using the agreed observable cases and the
smallest justified change. Leave fixes in the working tree. Run the supplied
`snapshotCommand` in the checkout to identify the tree before running the
verification gates. Report passed, failed, or environment-blocked checks for
that tree. Surface an unresolved scope or behavior decision to the maintainer.
Scope changes and deferrals require the maintainer's explicit agreement.

Return one JSON object as the entire final answer, with these fields:

- `target` is the input target tree ID, verbatim.
- `verdict` is `approve`, `changes-requested`, or `needs-maintainer` for
  review. For resolve use `resolved` or `needs-maintainer`.
- `verifiedTree` is required for `resolved`. Use the tree ID from
  `snapshotCommand` for the checks in `evidence`.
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
decision leaves the working tree as it received it. To challenge a blocker,
use `needs-maintainer` and give the finding and your evidence in `reason`.
