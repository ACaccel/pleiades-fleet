#!/usr/bin/env bash
set -euo pipefail
project_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
if [[ -n "${PLEIADES_NODE_PREFIX:-}" ]]; then
  echo 'Unset PLEIADES_NODE_PREFIX during setup; setup creates a versioned runtime under .runtime.' >&2
  exit 1
fi
if [[ -n "${PLEIADES_FONT_DIR:-}" && "$PLEIADES_FONT_DIR" != /* ]]; then
  echo 'PLEIADES_FONT_DIR must be an absolute path.' >&2
  exit 1
fi
bootstrap_node="$(command -v node || true)"
if [[ -z "$bootstrap_node" ]]; then
  echo 'An existing Node.js with built-in fetch is required to bootstrap the official runtime.' >&2
  exit 1
fi
unset NODE_PATH npm_config_prefix NPM_CONFIG_PREFIX
cd "$project_root"
PLEIADES_FONT_DIR="$("$bootstrap_node" scripts/setup-fonts.mjs)"
export PLEIADES_FONT_DIR
node_prefix="$("$bootstrap_node" scripts/setup-node.mjs)"
export PLEIADES_NODE_PREFIX="$node_prefix"
export PATH="$node_prefix/bin:$PATH"
# A clean install rebuilds native dependencies for the selected official runtime.
"$node_prefix/bin/node" scripts/runtime.mjs exec npm ci
"$node_prefix/bin/node" scripts/runtime.mjs exec node -r ts-node/register -e 'require("./src/infra/graphics/canvas-font").ensureCanvasFont(); if (!require("./src/infra/graphics/canvas-emoji").renderEmojiImage("\u{1F44D}", 28)) throw new Error("Emoji font cannot render a colour glyph");'
