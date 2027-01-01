#!/usr/bin/env bash
# Internal adapter for local-loop.mjs. The model's final answer goes to stdout.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/engine.sh"

unset SPACORY_AGENT_RESUME_ID SPACORY_AGENT_PR SPACORY_GH_BIN SPACORY_GH_LOGIN
unset SPACORY_GIT_HELPER_CONFIG GH_TOKEN GITHUB_TOKEN GH_ENTERPRISE_TOKEN GITHUB_ENTERPRISE_TOKEN
unset TELEGRAM_BOT_TOKEN TELEGRAM_CHAT_ID

MODE="$1"
ROLE=engineer
[ "$MODE" != review ] || ROLE=reviewer
configure_agent "$ROLE" "$MODE"
TASK="$(cat)"
launch_agent "$TASK" "$SCRIPT_DIR/local-agent-prompt.md" acceptEdits
