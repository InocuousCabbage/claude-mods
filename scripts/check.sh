#!/usr/bin/env bash
# Validate, test and type-check one mod: scripts/check.sh <mod-folder> [extra .d.ts ...]
set -euo pipefail
cd "$(dirname "$0")/.."
mod="${1:?usage: scripts/check.sh <mod-folder> [extra .d.ts ...]}"
shift
claude plugin validate "$mod"
claude plugin test "$mod"
local_app="$(cygpath -u "${LOCALAPPDATA:-$USERPROFILE/AppData/Local}")"
types="$(ls -t "$local_app"/Temp/claude/bundled-skills/*/*/plugin-authoring/types/claude-code.d.ts 2>/dev/null | head -1 || true)"
if [ -z "$types" ]; then
  echo "No claude-code.d.ts found: load the plugin-authoring skill once in any session, then rerun." >&2
  exit 1
fi
include="\"$(cygpath -m "$types")\", \"$mod/hooks\", \"$mod/types\", \"$mod/tests\""
for extra in "$@"; do include="$include, \"$extra\""; done
config=".tsconfig.$mod.json"
cat > "$config" <<EOF
{
  "compilerOptions": {
    "target": "es2023", "lib": ["es2023"], "types": [],
    "module": "esnext", "moduleResolution": "bundler",
    "strict": true, "noUncheckedIndexedAccess": true,
    "noEmit": true, "skipLibCheck": true,
    "jsx": "react", "jsxFactory": "h", "jsxFragmentFactory": "Fragment"
  },
  "include": [$include]
}
EOF
npx -y -p typescript@5.6.3 tsc -p "$config"
echo "check: $mod OK"
