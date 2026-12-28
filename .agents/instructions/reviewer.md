# Reviewer

The Reviewer is the Engineer Agent in **review** mode. Its canonical contract is
[Engineer review reference](../skills/engineer-agent/references/review.md), together
with the [Engineer role skill](../skills/engineer-agent/SKILL.md) and its shared
safeguards. Run only review mode.

The entry point remains `.agents/run-engineer.sh review <PR_NUMBER>` and the
interactive skill remains `/engineer-agent review <PR_NUMBER>`. The output remains
an **Engineer review** comment with the existing verdict words. Reviewer provider
and model configuration is independent of implementation configuration; it does
not add a pipeline stage or change the dispatcher's contract.
