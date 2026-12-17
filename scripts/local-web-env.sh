#!/usr/bin/env bash
# Source this file — do not execute it:
#
#   source scripts/local-web-env.sh        # from the repo root, before running vitest
#
# Why: two unit-layer guards read the XMage *engine* Java sources and diff them
# against committed fixtures —
#   web/src/state/engineViewCoverage.test.ts   (engine→view gap baseline)
#   web/src/state/serverStateCoverage.test.ts  (server config.xml → createTable formats)
# Both resolve the engine through `forkDir()` (scripts/lib.mjs): NEXUS_FORK_DIR,
# else the sibling `../xmage-fork`. That sibling is a stock/upstream checkout
# kept for the local proxy build (it carries no Mage.Player.LLM), so a plain run
# reds both guards with a diff that is not a real drift.
#
# This helper exports NEXUS_FORK_DIR to the engine trunk this client targets:
# a checkout that carries Mage.Server.Plugins/Mage.Player.LLM. Resolution
# matches web/scripts/test-local.mjs: NEXUS_FORK_DIR when it is an engine trunk,
# else the sibling `../xmage`, else fail with the export line to run.
# CI already checks out the right tree and needs none of this — local-only.
#
# It does not touch forkDir()'s resolution order, the guard tests or any npm script.

# Needs bash: the path of this file comes from BASH_SOURCE, and `source` is the
# documented usage. Refuse loudly in sh/zsh instead of resolving a wrong root.
if [ -z "${BASH_SOURCE[0]:-}" ]; then
  printf 'local-web-env.sh: needs bash. Run it as: bash -c "source scripts/local-web-env.sh"\n' >&2
  # `return` works when sourced; `exit` is the fallback if executed by a non-bash shell.
  return 1 2>/dev/null || exit 1
fi

# Executed instead of sourced? Explain and stop (an unbound `return` would be cryptic).
if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  printf 'local-web-env.sh must be sourced, not executed:\n  source scripts/local-web-env.sh\n' >&2
  exit 1
fi

_lwe_root=$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P) || {
  printf 'local-web-env.sh: cannot resolve the repo root from %s\n' "${BASH_SOURCE[0]}" >&2
  return 1
}

# The engine trunk is the checkout that carries the LLM player plugin.
_lwe_is_engine() {
  [ -d "$1" ] && [ -f "$1/Mage/pom.xml" ] && [ -d "$1/Mage.Server.Plugins/Mage.Player.LLM" ]
}

if [ -n "${NEXUS_FORK_DIR:-}" ]; then
  if _lwe_is_engine "$NEXUS_FORK_DIR"; then
    printf 'local-web-env.sh: keeping NEXUS_FORK_DIR=%s (unset it to let the helper choose)\n' "$NEXUS_FORK_DIR"
    return 0
  fi
  printf 'local-web-env.sh: ignoring NEXUS_FORK_DIR=%s: no Mage.Server.Plugins/Mage.Player.LLM (not the engine trunk)\n' "$NEXUS_FORK_DIR" >&2
  unset NEXUS_FORK_DIR
fi

_lwe_engine=''
for _lwe_candidate in "$_lwe_root/../xmage"; do
  if _lwe_is_engine "$_lwe_candidate"; then
    _lwe_engine=$(CDPATH= cd -- "$_lwe_candidate" && pwd -P)
    break
  fi
done

if [ -z "$_lwe_engine" ]; then
  printf 'local-web-env.sh: no XMage engine trunk found (needs Mage.Server.Plugins/Mage.Player.LLM).\n  The stock ../xmage-fork makes both guards red; export NEXUS_FORK_DIR=/path/to/xmage\n' >&2
  unset _lwe_root _lwe_candidate
  unset -f _lwe_is_engine
  return 1
fi

NEXUS_FORK_DIR=$_lwe_engine
export NEXUS_FORK_DIR

printf 'local-web-env.sh: NEXUS_FORK_DIR=%s (commit %s)\n' \
  "$NEXUS_FORK_DIR" "$(git -C "$NEXUS_FORK_DIR" rev-parse --short HEAD 2>/dev/null || printf 'unknown')"

unset _lwe_root _lwe_candidate _lwe_engine
unset -f _lwe_is_engine
