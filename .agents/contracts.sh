#!/usr/bin/env bash
# Canonical Markdown inputs for the selected mode, shared by both providers.
_spacory_contract_files() {
  local role="$1" mode="$2" skill extras=()
  local conventions=skills/spacory-conventions/SKILL.md
  local verify=skills/spacory-verify/SKILL.md
  local product_refs=skills/product-agent/references
  case "$role:$mode" in
    product:cycle|product:triage)
      skill=product-agent
      extras=("$product_refs/memory.md" "$product_refs/issue-writing.md" "$conventions" "$verify") ;;
    product:acceptance)
      skill=product-agent
      extras=("$conventions") ;;
    product:clarify)
      skill=product-agent
      extras=("$product_refs/memory.md") ;;
    engineer:implement|engineer:resolve|engineer:reconcile)
      skill=engineer-agent
      extras=("$conventions" "$verify") ;;
    engineer:clarify)
      skill=engineer-agent
      extras=("$conventions") ;;
    reviewer:review)
      skill=engineer-agent
      extras=(instructions/reviewer.md "$conventions" "$verify") ;;
    *) return 1 ;;
  esac

  printf '%s\n' "skills/$skill/SKILL.md" "skills/$skill/references/$mode.md" \
    "${extras[@]}" skills/spacory-notify/SKILL.md
}

_spacory_prepare_contract() {
  local role="$SPACORY_AGENT_ROLE" mode="$SPACORY_AGENT_MODE" command rest
  local files file source text
  if [ -z "$role" ]; then
    # Legacy callers can select a contract with a /role-agent first line.
    read -r command mode rest <<< "${1%%$'\n'*}"
    case "$command:$mode" in
      /product-agent:) role=product; mode=cycle ;;
      /product-agent:*) role=product ;;
      /engineer-agent:review) role=reviewer ;;
      /engineer-agent:*)
        role=engineer
        if [[ -z "$rest" && "$mode" =~ ^[0-9]+$ ]]; then
          mode=implement
        fi
        ;;
      *) [ "$(spacory_engine)" != claude ] || return 0 ;;
    esac
  fi
  files="$(_spacory_contract_files "$role" "$mode")" || {
    _spacory_config_error 'expected an explicit valid role/mode or /role-agent mode prompt'
    return 1
  }
  _SPACORY_AGENT_CONTRACT="Canonical instructions for role=$role mode=$mode. Run exactly this mode. Use the included text for the contracts below."
  if [ "${SPACORY_AGENT_LOCAL:-}" = 1 ]; then
    _SPACORY_AGENT_CONTRACT+=$'\n'"For this local run, follow the local handoff for inputs, verification, and output. Apply the review/resolve judgment below without following its PR, GitHub, push, or notification steps."
  fi
  while IFS= read -r file; do
    if [ "${SPACORY_AGENT_LOCAL:-}" = 1 ] && [ "$file" = skills/spacory-notify/SKILL.md ]; then
      continue
    fi
    source="$_SPACORY_ENGINE_DIR/$file"
    [ -f "$source" ] && [ -r "$source" ] && [ -s "$source" ] || {
      _spacory_config_error "missing, empty, or unreadable canonical contract: .agents/$file"
      return 1
    }
    text="$(cat "$source")" || {
      _spacory_config_error "cannot read canonical contract: .agents/$file"
      return 1
    }
    if [[ "$text" != *[![:space:]]* ]]; then
      _spacory_config_error "blank canonical contract: .agents/$file"
      return 1
    fi
    _SPACORY_AGENT_CONTRACT+=$'\n\n'"BEGIN .agents/$file"$'\n'"$text"$'\n'"END .agents/$file"
  done <<< "$files"
  SPACORY_AGENT_RESULT_ROLE="$role"
  SPACORY_AGENT_RESULT_MODE="$mode"
}
