#!/usr/bin/env bash
set -euo pipefail

repo_root="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
cd "$repo_root"

max_file_bytes=$((5 * 1024 * 1024))
violations=()

while IFS= read -r -d '' file_path; do
  case "$file_path" in
    node_modules/*|*/node_modules/*|\
    dist/*|*/dist/*|\
    build/*|*/build/*|\
    .next/*|*/.next/*|\
    target/*|*/target/*|\
    coverage/*|*/coverage/*|\
    *-reports/*|*/*-reports/*)
      violations+=("Forbidden tracked artifact directory: $file_path")
      continue
      ;;
  esac

  case "$file_path" in
    *.tsbuildinfo|*.zip|*.tar.gz|*.tgz|*.bak|*.tmp|*.log|*.pem|*.key)
      violations+=("Forbidden tracked artifact/secret file: $file_path")
      continue
      ;;
  esac

  base_name="$(basename "$file_path")"
  case "$base_name" in
    scratch.*|test-local.*|seed-local.*)
      violations+=("Forbidden tracked scratch file: $file_path")
      continue
      ;;
    .env)
      violations+=("Forbidden tracked environment file: $file_path")
      continue
      ;;
    .env.*)
      if [[ "$base_name" != ".env.example" ]]; then
        violations+=("Forbidden tracked environment file: $file_path")
        continue
      fi
      ;;
  esac

  if [[ -f "$file_path" ]]; then
    file_size="$(wc -c < "$file_path")"
    if (( file_size > max_file_bytes )); then
      violations+=("Tracked file exceeds 5 MiB limit (${file_size} bytes): $file_path")
    fi
  fi
done < <(git ls-files -z)

if [[ ! -f ".env.example" ]]; then
  violations+=("Missing required .env.example at repository root.")
else
  required_env_keys=(
    "NODE_ENV"
    "PORT"
    "DATABASE_URL"
    "DB_POOL_MAX"
    "SESSION_COOKIE_NAME"
    "SESSION_TTL_SECONDS"
    "CORS_ORIGINS"
  )

  for key in "${required_env_keys[@]}"; do
    if ! grep -Eq "^[[:space:]]*${key}=" ".env.example"; then
      violations+=(".env.example is missing required configuration key: ${key}")
    fi
  done

  if grep -Eq "BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY" ".env.example"; then
    violations+=(".env.example must not contain private key material.")
  fi
fi

if (( ${#violations[@]} > 0 )); then
  for violation in "${violations[@]}"; do
    echo "HYGIENE VIOLATION: $violation" >&2
  done
  exit 1
fi

echo "Repository hygiene check passed."
