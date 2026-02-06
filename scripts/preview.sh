#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
env_path="${repo_root}/.env"

if [[ -f "${env_path}" ]]; then
  while IFS= read -r line || [[ -n "${line}" ]]; do
    line="$(echo "${line}" | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')"
    if [[ -z "${line}" || "${line}" == \#* ]]; then
      continue
    fi
    if [[ "${line}" == *"="* ]]; then
      name="${line%%=*}"
      value="${line#*=}"
      name="$(echo "${name}" | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')"
      value="$(echo "${value}" | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')"
      if [[ -n "${name}" ]]; then
        export "${name}=${value}"
      fi
    fi
  done < "${env_path}"
fi

# Default bind target for LAN preview if not set in .env
if [[ -z "${KILO_BIND:-}" ]]; then
  export KILO_BIND="0.0.0.0:5000"
fi

# Default to allowing local control WS for dev if not set in .env
if [[ -z "${KILO_CONTROL_WHITELIST:-}" ]]; then
  export KILO_CONTROL_WHITELIST="127.0.0.1,::1"
fi

python "${repo_root}/app.py"
