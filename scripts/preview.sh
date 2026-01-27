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

python "${repo_root}/app.py"
