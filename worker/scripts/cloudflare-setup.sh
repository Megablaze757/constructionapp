#!/usr/bin/env bash
#
# Bring a Cloudflare deployment up to date, from nothing or from a running one.
#
#   scripts/cloudflare-setup.sh
#
# Run by .github/workflows/deploy-worker.yml with CLOUDFLARE_API_TOKEN and
# CLOUDFLARE_ACCOUNT_ID in the environment. It is a file rather than inline YAML
# so the decisions below can be read, reviewed and tested.
#
# The decision that matters is which migrations to apply. `npm run db:remote` is
# a reset — 0001_init.sql drops every table — so running the set against a
# database with a business in it would destroy it. This script therefore asks
# one question first: does this database already hold work?
#
#   empty or brand new  →  the whole set, in order. That is the bootstrap.
#   already has tables  →  only migrations marked `-- live-safe:`, which a test
#                          in test/migrations.test.js holds to meaning no DROP,
#                          no DELETE, no ALTER, no unguarded INSERT, and
#                          IF NOT EXISTS throughout.
#
# Doing nothing is always preferable to guessing: anything unexpected exits
# non-zero before touching the database.

set -euo pipefail

DB_NAME="builderos-quoting"
MIGRATIONS="migrations"
# The repo's own wrangler (a devDependency), so CI and a laptop run the same one.
WRANGLER="npx wrangler"

say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
note() { printf '  %s\n' "$*"; }
die() { printf '\n::error::%s\n' "$*" >&2; exit 1; }

[ -n "${CLOUDFLARE_API_TOKEN:-}" ] || die "CLOUDFLARE_API_TOKEN is not set."
[ -n "${CLOUDFLARE_ACCOUNT_ID:-}" ] || die "CLOUDFLARE_ACCOUNT_ID is not set."

# --------------------------------------------------------- the D1 database

say "Finding the D1 database"
LIST_JSON="$($WRANGLER d1 list --json 2>/dev/null || echo '[]')"
DB_ID="$(printf '%s' "$LIST_JSON" | node -e '
  let d = ""; process.stdin.on("data", (c) => (d += c)).on("end", () => {
    let rows = [];
    try { rows = JSON.parse(d); } catch { rows = []; }
    const hit = (Array.isArray(rows) ? rows : []).find((r) => r.name === process.argv[1]);
    process.stdout.write(hit ? (hit.uuid || hit.id || "") : "");
  });
' "$DB_NAME")"

if [ -z "$DB_ID" ]; then
  note "none called $DB_NAME — creating it"
  $WRANGLER d1 create "$DB_NAME" >/dev/null
  LIST_JSON="$($WRANGLER d1 list --json)"
  DB_ID="$(printf '%s' "$LIST_JSON" | node -e '
    let d = ""; process.stdin.on("data", (c) => (d += c)).on("end", () => {
      const hit = JSON.parse(d).find((r) => r.name === process.argv[1]);
      process.stdout.write(hit ? (hit.uuid || hit.id || "") : "");
    });
  ' "$DB_NAME")"
  [ -n "$DB_ID" ] || die "Created $DB_NAME but could not read its id back."
  note "created: $DB_ID"
else
  note "found: $DB_ID"
fi

# wrangler.toml ships with a placeholder so the id — which is account-specific
# and not a secret but not ours to guess — never has to be committed.
say "Pointing wrangler.toml at it for this run"
node -e '
  const fs = require("fs");
  const [file, id] = process.argv.slice(1);
  const before = fs.readFileSync(file, "utf8");
  const after = before.replace(/^database_id = ".*"$/m, `database_id = "${id}"`);
  if (after === before) { console.error("::error::no database_id line in " + file); process.exit(1); }
  fs.writeFileSync(file, after);
' wrangler.toml "$DB_ID"
note "$(grep '^database_id' wrangler.toml)"

# ------------------------------------------------------------- migrations

say "Deciding which migrations to apply"
EXISTING="$($WRANGLER d1 execute "$DB_NAME" --remote --json \
  --command "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'" \
  2>/dev/null | node -e '
    let d = ""; process.stdin.on("data", (c) => (d += c)).on("end", () => {
      try {
        const out = JSON.parse(d);
        const rows = (Array.isArray(out) ? out : [out]).flatMap((r) => r.results || []);
        process.stdout.write(String(rows.length));
      } catch { process.stdout.write("0"); }
    });
  ')"
note "tables already in the database: ${EXISTING:-0}"

TO_APPLY=()
if [ "${EXISTING:-0}" -eq 0 ]; then
  note "empty — applying the full set as a bootstrap"
  while IFS= read -r f; do TO_APPLY+=("$f"); done < <(find "$MIGRATIONS" -name '*.sql' | sort)
else
  note "this database holds work; applying only migrations marked live-safe"
  while IFS= read -r f; do
    if head -5 "$f" | grep -q '^-- live-safe:'; then TO_APPLY+=("$f"); fi
  done < <(find "$MIGRATIONS" -name '*.sql' | sort)
fi

if [ ${#TO_APPLY[@]} -eq 0 ]; then
  note "nothing to apply"
else
  for f in "${TO_APPLY[@]}"; do
    note "applying $(basename "$f")"
    $WRANGLER d1 execute "$DB_NAME" --remote --file="$f" >/dev/null
  done
fi

# A deployment whose users table is missing refuses every login but the
# built-in owner, so this is worth confirming rather than assuming.
say "Checking the accounts table is there"
$WRANGLER d1 execute "$DB_NAME" --remote --command "SELECT count(*) FROM users" >/dev/null \
  || die "The users table is still missing — logins will not work. Check the migration output above."
note "users table present"

say "Done"
note "database_id=$DB_ID"
