#!/usr/bin/env bash
# Claude CLI adapter. Keep the legacy CLI argument shape.
_launch_claude() {
  local prompt="$1" shim="$2" mode="$3"
  local args=( -p "$prompt" --append-system-prompt-file "$shim" --permission-mode "$mode" )
  args+=( --strict-mcp-config )
  [ -z "${_AGENT_RESOLVED_MODEL:-}" ] || args+=( --model "$_AGENT_RESOLVED_MODEL" )
  [ -z "${_AGENT_RESOLVED_EFFORT:-}" ] || args+=( --effort "$_AGENT_RESOLVED_EFFORT" )
  [ -z "${SPACORY_AGENT_USAGE_LOG:-}" ] || args+=( --output-format stream-json --verbose )
  if [ "$SPACORY_AGENT_ROLE:$SPACORY_AGENT_MODE" = reviewer:review ] && [ -n "${SPACORY_AGENT_RESUME_ID:-}" ]; then
    args+=( --resume "$SPACORY_AGENT_RESUME_ID" )
  fi
  exec claude "${args[@]}"
}
