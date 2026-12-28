#!/usr/bin/env bash
# Sourced by dispatch.sh. The dispatcher lock covers every PR handoff below.

pr_head_sha() {
  gh pr view "$1" --json headRefOid --jq .headRefOid
}

read_pr() {
  local state
  state="$(node "$SCRIPT_DIR/pr-state.mjs" read "$@")" || return
  IFS='|' read -r PR_STAGE PR_HEAD PR_BASE PR_ELIGIBLE PR_ENGINEER PR_PRODUCT \
    PR_ENGINEER_ID PR_PREVIOUS_HEAD PR_PREVIOUS_ID PR_CHANGE_HEAD PR_RESOLVE_HEAD \
    PR_RECONCILE_HEAD PR_CLARIFY_ROLE PR_REQUESTS PR_CLARIFY_ENDED PR_ACTIVE_CLARIFICATION \
    PR_ACTIVE_CLARIFY_ROLE PR_CLARIFY_REPLIES PR_EXTRA_LABELS PR_CONDITIONAL_CLARIFY_HEAD \
    PR_ESCALATION_ID PR_ESCALATION_STATUS PR_ESCALATION_DECISION PR_ESCALATION_ISSUE \
    PR_ESCALATION_FINDING PR_ESCALATION_HANDOFF PR_ESCALATION_REASON PR_ESCALATION_DIGEST \
    PR_ESCALATION_BLOCK_DIGEST PR_ESCALATION_BLOCK_REASON PR_ESCALATION_BLOCK_AT_CAP \
    PR_ESCALATION_BLOCK_SUPERSEDED <<<"$state"
}

escalation_direction() {
  if [ "$PR_ESCALATION_HANDOFF" = true ] && [ -n "$PR_ESCALATION_DECISION" ]; then
    printf ' Apply the Product escalation direction in PR comment %s (gh api repos/:owner/:repo/issues/comments/%s). The normal review and acceptance requirements still apply.' \
      "$PR_ESCALATION_DECISION" "$PR_ESCALATION_DECISION"
  fi
}

block_escalation() {
  local pr="$1" reason="$2" url="https://github.com/$GH_REPO"
  local links="$url/pull/$pr"
  if [ -n "$PR_ESCALATION_DECISION" ]; then
    links="$links#issuecomment-$PR_ESCALATION_DECISION"
  fi
  if [ -n "$PR_ESCALATION_ISSUE" ]; then
    links="$links · $url/issues/$PR_ESCALATION_ISSUE"
  fi
  node "$SCRIPT_DIR/pr-state.mjs" block-escalation "$pr" "$PR_HEAD" "$PR_STAGE" "$reason ($links)" \
    "$PR_BASE" "$PR_ESCALATION_BLOCK_DIGEST" "${3:-}"
}

finish_escalation_block() {
  local pr="$1" reason="$PR_ESCALATION_BLOCK_REASON"
  if [ "$PR_STAGE" != blocked ]; then
    add_label pr "$pr" agent:blocked
    read_pr "$pr"
    [ "$PR_STAGE" = blocked ] && [ "$PR_ESCALATION_BLOCK_REASON" = "$reason" ] || return 0
  fi
  if [ "$PR_ESCALATION_BLOCK_SUPERSEDED" = true ]; then
    gh pr edit "$pr" --remove-label agent:blocked >/dev/null
    return
  fi
  log "BLOCKED pr #$pr — $reason"
  # A failed send leaves the source label in place for the next recovery tick.
  if "$SCRIPT_DIR/notify.sh" "🚧 Spacory agents: pr #$pr blocked — $reason. Needs a human."; then
    gh pr edit "$pr" --remove-label "$PR_EXTRA_LABELS" >/dev/null
  fi
}

has_blocking_verdict() {
  [ "$PR_ENGINEER" = changes ] || [ "$PR_PRODUCT" = changes ]
}

run_pr_escalation() {
  local pr="$1" rounds="$2" attempt=1 rc=0 context evidence="$PR_ESCALATION_BLOCK_DIGEST"
  local head="$PR_HEAD" base="$PR_BASE"
  if [ -z "$PR_ESCALATION_ID" ]; then
    if [ "$PR_STAGE" = escalating ]; then
      block_escalation "$pr" "Product escalation is missing its checkpoint"
      return
    fi
    read_pr "$pr"
    [ "$PR_ELIGIBLE" = true ] && [ "$PR_STAGE" = escalate ] && [ -z "$PR_ESCALATION_ID" ] &&
      [ "$PR_HEAD" = "$head" ] && [ "$PR_BASE" = "$base" ] &&
      [ "$PR_ESCALATION_BLOCK_DIGEST" = "$evidence" ] || return 0
    if [ "$rounds" -lt "$MAX_ROUNDS" ]; then
      move_pr "$pr" changes
      return
    fi
    if [ "$PR_ESCALATION_STATUS" = missing-issue ]; then
      block_escalation "$pr" "Product escalation could not find linked issue #$PR_ESCALATION_ISSUE" cap
    elif [ -z "$PR_ESCALATION_ISSUE" ]; then
      block_escalation "$pr" "Product escalation needs a linked issue and current blocking verdict" cap
    else
      node "$SCRIPT_DIR/pr-state.mjs" begin-escalation "$pr" "$head" "$base" "$evidence"
    fi
    return
  fi
  while :; do
    case "$PR_ESCALATION_STATUS" in
      missing-issue)
        block_escalation "$pr" "Product escalation could not find linked issue #$PR_ESCALATION_ISSUE"
        return ;;
      stale)
        log "  PR #$pr escalation context changed; reviewing the live revision."
        move_pr "$pr" review
        return ;;
      spent)
        block_escalation "$pr" "the automatic Product escalation has already been used"
        return ;;
      block)
        block_escalation "$pr" "Product escalation requires a human decision — $PR_ESCALATION_REASON"
        return ;;
    esac

    if [ "$PR_STAGE" = escalate ]; then
      move_pr "$pr" escalating
      read_pr "$pr"
      [ "$PR_ELIGIBLE" = true ] && [ "$PR_STAGE" = escalating ] || return 0
      continue
    fi
    case "$PR_ESCALATION_STATUS" in
      continue) move_pr "$pr" changes; return ;;
      refine) move_pr "$pr" review; return ;;
    esac
    context="Escalation checkpoint: $PR_ESCALATION_ID. Linked issue: #$PR_ESCALATION_ISSUE. Current blocking verdict: PR comment $PR_ESCALATION_FINDING. Inspect review, resolve and acceptance history and outstanding inline findings. Publish the escalation verdict for head $PR_HEAD and base $PR_BASE."
    rc=0
    SPACORY_AGENT_HEAD="$PR_HEAD" SPACORY_AGENT_BASE="$PR_BASE" run_product escalate "$pr" "$context" || rc=$?
    read_pr "$pr"
    [ "$PR_ELIGIBLE" = true ] && [ "$PR_STAGE" = escalating ] || return 0
    [ "$PR_ESCALATION_STATUS" = pending ] || continue
    if [ "$rc" -eq 0 ] || [ "$attempt" -gt "$AGENT_RETRIES" ]; then
      block_escalation "$pr" "Product escalation did not publish an actionable verdict (exit $rc)"
      return
    fi
    attempt=$((attempt + 1))
    log "  Product escalation #$pr failed without a verdict; retrying the same checkpoint (attempt $attempt)."
    sleep "$AGENT_RETRY_BACKOFF_SECS"
    read_pr "$pr"
    [ "$PR_ELIGIBLE" = true ] && [ "$PR_STAGE" = escalating ] || return 0
  done
}

checkpoint() {
  node "$SCRIPT_DIR/pr-state.mjs" record "$@"
}

move_pr() {  # PR, destination stage (PR_STAGE is the live source stage)
  local pr="$1" next="$2"
  [ "$PR_STAGE" != "$next" ] || return 0
  # Keep at least one label during the transition so health checks can find it.
  add_label pr "$pr" "agent:$next"
  if [ -n "$PR_STAGE" ]; then
    gh pr edit "$pr" --remove-label "agent:$PR_STAGE" >/dev/null
  fi
  PR_STAGE="$next"
  log "  PR #$pr → agent:$next"
}

reviewer_session() {
  (
    source "$SCRIPT_DIR/engine.sh"
    configure_agent reviewer review
    node "$SCRIPT_DIR/usage.mjs" session "$1" "$2" "$(spacory_engine)" "$SPACORY_RESOLVED_MODEL"
  )
}

run_pr_verdict() {  # PR, review | acceptance
  local pr="$1" mode="$2" head="$PR_HEAD" base="$PR_BASE" handoff="$PR_ESCALATION_HANDOFF"
  local digest="$PR_ESCALATION_DIGEST"
  local attempt=1 rc=0 verdict='none' live resume='' previous='' direction=''
  local context="Review the pinned head $head against base $PR_BASE. Inspect $PR_BASE...$head. If the pinned commit is unavailable, stop without posting a verdict. Include exactly '**Head:** $head' in the verdict comment."
  if [ "$mode" = acceptance ]; then
    context="$context Engineer's approval and evidence for this revision are in comment $PR_ENGINEER_ID (gh api repos/:owner/:repo/issues/comments/$PR_ENGINEER_ID). Walk the user workflow and reference that evidence where applicable."
  elif [ -n "$PR_PREVIOUS_HEAD" ] && [ "$PR_PREVIOUS_HEAD" != "$head" ]; then
    previous="$PR_PREVIOUS_HEAD"
    if [ "${SPACORY_REVIEWER_RESUME:-0}" = 1 ]; then
      resume="$(reviewer_session "$pr" "$previous")" || resume=''
    fi
    context="$context This is a re-review. Previous head: $PR_PREVIOUS_HEAD. Inspect the changes between those SHAs, outstanding blocking findings from comment $PR_PREVIOUS_ID (gh api repos/:owner/:repo/issues/comments/$PR_PREVIOUS_ID), and regressions introduced by the fix. If the previous revision cannot be compared safely, review the full PR."
  else
    context="$context Review the full PR."
  fi
  if [ "$mode" = review ]; then
    node "$SCRIPT_DIR/usage.mjs" track-eligible "$pr" || true
  fi
  while :; do
    if [ "$mode" = review ] && [ "$handoff" = true ]; then
      if [ "$PR_STAGE" = reviewing ]; then
        read_pr "$pr"
        [ "$PR_ELIGIBLE" = true ] && [ "$PR_STAGE" = reviewing ] &&
          [ "$PR_HEAD" = "$head" ] && [ "$PR_BASE" = "$base" ] &&
          [ "$PR_ESCALATION_HANDOFF" = true ] && [ "$PR_ESCALATION_STATUS" = refine ] &&
          [ "$PR_ESCALATION_DIGEST" = "$digest" ] &&
          [ "$PR_ENGINEER" = none ] || return 0
        case "$PR_PRODUCT" in changes|defer) return 0 ;; esac
      fi
      checkpoint "$pr" review "$head" "" "" "$digest"
    else
      checkpoint "$pr" "$mode" "$head"
    fi
    move_pr "$pr" reviewing
    live="$(pr_head_sha "$pr")"
    [ "$live" = "$head" ] || return 0
    rc=0
    if [ "$handoff" = true ]; then
      read_pr "$pr"
      [ "$PR_ELIGIBLE" = true ] && [ "$PR_STAGE" = reviewing ] &&
        [ "$PR_HEAD" = "$head" ] || return 0
      # Let the selector discard or block a stale handoff before any runner
      # sees its direction or uses a verdict from the old context.
      [ "$PR_ESCALATION_HANDOFF" = true ] && [ "$PR_ESCALATION_STATUS" = refine ] &&
        [ "$PR_BASE" = "$base" ] && [ "$PR_ESCALATION_DIGEST" = "$digest" ] || return 0
      # A blocker posted after the checkpoint can supersede Product's direction.
      if [ "$PR_ENGINEER" = changes ] || [ "$PR_PRODUCT" = changes ]; then
        discard_escalation_handoff "$pr"
        return
      fi
      direction="$(escalation_direction)"
    fi
    if [ "$mode" = review ]; then
      SPACORY_AGENT_HEAD="$head" SPACORY_AGENT_BASE="$PR_BASE" SPACORY_AGENT_PREVIOUS_HEAD="$previous" SPACORY_AGENT_RESUME_ID="$resume" \
        run_engineer review "$pr" "$context$direction" || rc=$?
    else
      SPACORY_AGENT_HEAD="$head" SPACORY_AGENT_BASE="$PR_BASE" run_product acceptance "$pr" "$context" || rc=$?
    fi
    read_pr "$pr"
    [ "$PR_ELIGIBLE" = true ] && [ "$PR_HEAD" = "$head" ] && [ "$PR_STAGE" = reviewing ] || return 0
    if [ "$handoff" = true ] && { [ "$PR_ESCALATION_HANDOFF" != true ] ||
      [ "$PR_ESCALATION_STATUS" != refine ] || [ "$PR_BASE" != "$base" ] ||
      [ "$PR_ESCALATION_DIGEST" != "$digest" ]; }; then
      return 0
    fi
    if [ "$mode" = review ]; then verdict="$PR_ENGINEER"; else verdict="$PR_PRODUCT"; fi
    [ "$verdict" = none ] || return 0
    if [ -n "$resume" ]; then
      log "  reviewer session produced no verdict; starting a fresh review of PR #$pr."
      resume=''
      continue
    fi
    if [ "$rc" -eq 0 ] || [ "$attempt" -gt "$AGENT_RETRIES" ]; then
      block pr "$pr" "$mode did not publish a verdict for $head (exit $rc)"
      return 0
    fi
    attempt=$((attempt + 1))
    log "  $mode #$pr failed without a verdict; retrying (attempt $attempt)."
    sleep "$AGENT_RETRY_BACKOFF_SECS"
  done
}

run_pr_push() {  # PR, resolve | reconcile, rounds (for resolve)
  local pr="$1" mode="$2" rounds="${3:-}" head="$PR_HEAD" stage="$PR_STAGE" attempt=1 rc=0 context
  if [ "$mode" = resolve ]; then
    if [ "$rounds" -ge "$MAX_ROUNDS" ]; then
      read_pr "$pr" block
      [ "$PR_ELIGIBLE" = true ] && [ "$PR_STAGE" = "$stage" ] && [ "$PR_HEAD" = "$head" ] || return 0
      if ! has_blocking_verdict; then
        move_pr "$pr" review
      elif [ -n "$PR_ESCALATION_ID" ]; then
        block_escalation "$pr" "hit SPACORY_MAX_ROUNDS ($MAX_ROUNDS) after using the automatic Product escalation" cap
      else
        move_pr "$pr" escalate
      fi
      return 0
    fi
  fi
  checkpoint "$pr" "$mode" "$head"
  move_pr "$pr" "${mode%?}ing"
  while :; do
    read_pr "$pr"
    [ "$PR_ELIGIBLE" = true ] && [ "$PR_STAGE" = "${mode%?}ing" ] || return 0
    [ "$PR_HEAD" = "$head" ] || break
    if [ "$mode" = resolve ] && [ "$PR_ESCALATION_HANDOFF" = true ] && [ "$PR_ESCALATION_STATUS" != continue ]; then
      discard_escalation_handoff "$pr"
      return
    fi
    context="Start from PR head $head. If the remote head has moved before checkout, stop and let the dispatcher re-evaluate it."
    if [ "$mode" = resolve ]; then
      context="$context$(escalation_direction)"
    fi
    rc=0
    SPACORY_AGENT_HEAD="$head" run_engineer "$mode" "$pr" "$context" || rc=$?
    read_pr "$pr"
    [ "$PR_ELIGIBLE" = true ] && [ "$PR_STAGE" = "${mode%?}ing" ] || return 0
    [ "$PR_HEAD" = "$head" ] || break
    if [ "$rc" -eq 0 ] || [ "$attempt" -gt "$AGENT_RETRIES" ]; then
      block pr "$pr" "$mode did not push a new revision (exit $rc)"
      return 0
    fi
    attempt=$((attempt + 1))
    log "  $mode #$pr failed without a push; retrying (attempt $attempt)."
    sleep "$AGENT_RETRY_BACKOFF_SECS"
  done
  read_pr "$pr"
  if [ "$PR_STAGE" = "${mode%?}ing" ]; then move_pr "$pr" review; fi
}

discard_escalation_handoff() {
  if [ "$PR_ESCALATION_STATUS" = missing-issue ]; then
    block_escalation "$1" "Product escalation could not find linked issue #$PR_ESCALATION_ISSUE"
  else
    move_pr "$1" review
  fi
}

run_pr_clarification() {
  local pr="$1" head="$PR_HEAD" requests="$PR_REQUESTS" role="$PR_CLARIFY_ROLE"
  local conditional_head='' detail lane live rc
  if [ -n "$PR_ACTIVE_CLARIFICATION" ]; then
    requests="$PR_ACTIVE_CLARIFICATION"
    role="$PR_ACTIVE_CLARIFY_ROLE"
    conditional_head="$PR_CONDITIONAL_CLARIFY_HEAD"
  else
    checkpoint "$pr" clarify "$head" "$requests" "$role"
    PR_CLARIFY_REPLIES=''
  fi
  move_pr "$pr" clarifying
  detail="Handle these clarification requests in this run: $requests. IDs prefixed comment- are top-level PR conversation comments; IDs prefixed inline- are line comments. Reply to the requests in your lane and post the clarification summary comment."
  for lane in engineer product; do
    [ "$role" = "$lane" ] || [ "$role" = both ] || continue
    case ",$PR_CLARIFY_REPLIES," in *",$lane,"*) continue ;; esac
    if [ -n "$conditional_head" ]; then
      live="$(pr_head_sha "$pr")"
      [ "$live" = "$conditional_head" ] || return 0
    fi
    rc=0
    SPACORY_AGENT_PR="$pr" SPACORY_AGENT_HEAD="$head" "run_$lane" clarify "$pr" "$detail" || rc=$?
    read_pr "$pr"
    [ "$PR_ELIGIBLE" = true ] && [ "$PR_STAGE" = clarifying ] || return 0
    [ -z "$conditional_head" ] || [ "$PR_HEAD" = "$conditional_head" ] || return 0
    [ "$PR_ACTIVE_CLARIFICATION" = "$requests" ] || return 0
    [ "$lane" != product ] || commit_memory
    case ",$PR_CLARIFY_REPLIES," in
      *",$lane,"*) ;;
      *)
        checkpoint "$pr" clarification-blocked "$head" "$requests"
        block pr "$pr" "$lane did not publish a clarification reply (exit $rc)"
        return 0
        ;;
    esac
  done
  # Record this batch's replies. The next state read checks for pending requests
  # before closing clarification and asking for fresh verdicts.
  checkpoint "$pr" clarified "$head" "$requests"
}

# An unopened handoff can be reconstructed from the linked issue. An ordinary
# PR from the same repository still needs an explicit pipeline label or issue.
intake_pr() {
  local pr="$1" expected_issue="${2:-}" issue labels
  issue="$(issue_for_pr "$pr")"
  [ -n "$issue" ] || return 0
  [ -z "$expected_issue" ] || [ "$issue" = "$expected_issue" ] || return 0
  labels="$(gh issue view "$issue" --json state,labels --jq 'select(.state=="OPEN") | .labels[].name')"
  case $'\n'"$labels"$'\n' in
    *$'\nagent:ready\n'*|*$'\nagent:implementing\n'*)
      if [ -z "$PR_STAGE" ]; then
        node "$SCRIPT_DIR/usage.mjs" track-eligible "$pr" "$issue" || true
        move_pr "$pr" review
      fi
      remove_label issue "$issue" agent:implementing
      remove_label issue "$issue" agent:ready
      ;;
  esac
}

# Drain one PR while eligible; each completed action re-enters this selector.
# Late events carry only the PR number. Progress depends on current GitHub state.
drive_pr() {
  local pr="$1" intake="${2:-0}" linked_issue="${3:-}" transition=0 announce=0 live rounds evidence
  while [ "$transition" -lt 50 ]; do
    transition=$((transition + 1))
    read_pr "$pr"
    [ "$PR_ELIGIBLE" = true ] || return 0
    if [ -n "$PR_ESCALATION_BLOCK_REASON" ]; then
      if [ "$PR_STAGE" != blocked ] && [ "$PR_ESCALATION_BLOCK_AT_CAP" = true ]; then
        evidence="$PR_ESCALATION_BLOCK_DIGEST"
        rounds="$(review_rounds "$pr")" || return 0
        # Reselect the pending checkpoint after reading the budget, which may
        # race with a maintainer request or evidence edit.
        read_pr "$pr"
        [ "$PR_ELIGIBLE" = true ] || return 0
        if [ "$PR_STAGE" != blocked ] && { [ "$PR_ESCALATION_BLOCK_AT_CAP" != true ] ||
          [ "$PR_ESCALATION_BLOCK_DIGEST" != "$evidence" ] ||
          [ "$rounds" -lt "$MAX_ROUNDS" ] || ! has_blocking_verdict; }; then
          # The live stage can proceed with its current evidence.
          PR_ESCALATION_BLOCK_REASON=''
        fi
      fi
      if [ -n "$PR_ESCALATION_BLOCK_REASON" ]; then
        finish_escalation_block "$pr"
        [ "$PR_ESCALATION_BLOCK_SUPERSEDED" != true ] || continue
        return 0
      fi
    fi
    if [ "$PR_STAGE" != blocked ] && [ -n "$PR_EXTRA_LABELS" ]; then
      gh pr edit "$pr" --remove-label "$PR_EXTRA_LABELS" >/dev/null
    fi
    if [ "$intake" -eq 1 ] && { [ -z "$PR_STAGE" ] || [ -n "$linked_issue" ]; }; then
      intake=0
      intake_pr "$pr" "$linked_issue"
    fi
    if [ -n "$PR_ACTIVE_CLARIFICATION" ]; then
      case "$PR_STAGE" in
        clarify|clarifying|review|reviewing)
          # A worker may have been interrupted before swapping labels or
          # marking its batch complete. Recover that batch before starting one.
          run_pr_clarification "$pr"
          continue
          ;;
      esac
    fi
    case "$PR_STAGE" in
      '') return 0 ;;
      blocked) return 0 ;;
      escalate|escalating)
        rounds=''
        if [ "$PR_STAGE" = escalate ] && [ -z "$PR_ESCALATION_ID" ]; then
          # Charge a queued escalation only for a live blocker at the cap.
          if ! has_blocking_verdict; then
            move_pr "$pr" review
            continue
          fi
          rounds="$(review_rounds "$pr")" || return 0
        fi
        run_pr_escalation "$pr" "$rounds"
        ;;
      clarify|clarifying)
        if [ -n "$PR_REQUESTS" ]; then
          run_pr_clarification "$pr"
        elif [ "$PR_STAGE" = clarifying ] && [ "$PR_CLARIFY_ENDED" = true ]; then
          move_pr "$pr" review
        else
          return 0
        fi
        ;;
      conflict|reconciling)
        if [ "$PR_STAGE" = reconciling ] && [ -n "$PR_RECONCILE_HEAD" ] && [ "$PR_RECONCILE_HEAD" != "$PR_HEAD" ]; then
          move_pr "$pr" review
        else
          run_pr_push "$pr" reconcile
        fi
        ;;
      changes|resolving)
        if [ "$PR_ESCALATION_HANDOFF" = true ] && [ "$PR_ESCALATION_STATUS" != continue ]; then
          discard_escalation_handoff "$pr"
        elif { [ "$PR_STAGE" = resolving ] && [ -n "$PR_RESOLVE_HEAD" ] && [ "$PR_RESOLVE_HEAD" != "$PR_HEAD" ]; } ||
          { [ "$PR_STAGE" = changes ] && [ -n "$PR_CHANGE_HEAD" ] && [ "$PR_CHANGE_HEAD" != "$PR_HEAD" ] && [ "$PR_ENGINEER" = none ]; }; then
          move_pr "$pr" review
        else
          rounds="$(review_rounds "$pr")" || return 0
          run_pr_push "$pr" resolve "$rounds"
        fi
        ;;
      review)
        if [ "$PR_CLARIFY_ENDED" = true ] && [ -n "$PR_REQUESTS" ]; then
          # Pick up requests posted while the clarification label was being removed.
          run_pr_clarification "$pr"
        else
          # A queued review is a new request, even on the same head.
          run_pr_verdict "$pr" review
        fi
        ;;
      reviewing)
        # Read the head again after interpreting the evidence before publishing
        # any transition. The next iteration checks it again before running.
        live="$(pr_head_sha "$pr")"
        [ "$live" = "$PR_HEAD" ] || continue
        if [ "$PR_ESCALATION_HANDOFF" = true ] && [ "$PR_ESCALATION_STATUS" != refine ]; then
          discard_escalation_handoff "$pr"
        elif [ "$PR_ENGINEER" = changes ] || [ "$PR_PRODUCT" = changes ]; then
          move_pr "$pr" changes
        elif [ "$PR_ENGINEER" = defer ] || [ "$PR_PRODUCT" = defer ]; then
          checkpoint "$pr" conditional-clarify "$PR_HEAD" "$PR_REQUESTS" "$PR_CLARIFY_ROLE"
          move_pr "$pr" clarifying
        elif [ "$PR_ENGINEER" = none ]; then
          run_pr_verdict "$pr" review
        elif [ "$PR_PRODUCT" = none ]; then
          run_pr_verdict "$pr" acceptance
        else
          move_pr "$pr" accepted
          node "$SCRIPT_DIR/usage.mjs" accepted "$pr" "$PR_HEAD" || true
          node "$SCRIPT_DIR/usage.mjs" track-eligible "$pr" || true
          announce=1
        fi
        ;;
      accepted)
        if [ "$PR_ENGINEER" != pass ] || [ "$PR_PRODUCT" != pass ]; then
          move_pr "$pr" review
        else
          maybe_merge "$pr" "$PR_HEAD" "$announce"
          live="$(pr_head_sha "$pr")"
          if [ "$live" != "$PR_HEAD" ] || [ "$PR_STAGE" = conflict ]; then
            announce=0
            continue
          fi
          return 0
        fi
        ;;
    esac
  done
  log "PR #$pr reached the dispatch handoff limit; recovery will re-evaluate it."
}
