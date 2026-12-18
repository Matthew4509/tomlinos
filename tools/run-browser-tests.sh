#!/usr/bin/env bash
# Runs all twelve browser suites, ONE AFTER ANOTHER, each against its own PHP server on a NEW empty data folder, and
# prints a summary. Exits 1 if any suite failed or stopped before its summary line. Needs `npm run build` first.
# (Running them all at once can overload a computer and fail steps at random; one at a time, a red result means
# something. Takes about 20 minutes.)
#   bash tools/run-browser-tests.sh [parent-folder-for-data]
# SUITES="desktop cad" runs only those (by the names below); SUITES=all runs every browser suite. TEST_PORT=3401 uses
# another port than 3043.
set -uo pipefail
cd "$(dirname "$0")/.."
PARENT="${1:-${TMPDIR:-/tmp}}"
# PHP_BIN, or php on PATH, made a full path: with a bare "php" its folder would read as "." and the extensions below
# would quietly not load, so the mail and Reader steps would fail for the wrong reason.
PHP="$(command -v "${PHP_BIN:-php}" 2>/dev/null)"
if [ -z "$PHP" ]; then
  echo "PHP not found: put php on PATH, or set PHP_BIN to php.exe's full path (PHP_BIN=/c/tools/php/php.exe)."
  exit 2
fi
export PHP_BIN="$PHP"
# Mail and the Reader's library need openssl (and mbstring for mail headers). A portable Windows PHP has them in ext/ but not
# switched on in its shared php.ini, and has no CA list of its own; pass both here rather than editing that php.ini.
PHPDIR="$(dirname "$PHP")"
command -v cygpath >/dev/null && PHPDIR="$(cygpath -m "$PHPDIR")"
# opcache off: with it on, PHP's own test server on Windows can crash part-way through a run (0xC0000409).
# display_errors off, as the live .htaccess and .user.ini set it: a warning PHP gives before any script runs (more than
# 1,000 query values, say) would otherwise be printed into a JSON answer.
PHP_FLAGS="-d opcache.enable=0 -d display_errors=0"
if [ -f "$PHPDIR/ext/php_openssl.dll" ]; then
  PHP_FLAGS="$PHP_FLAGS -d extension_dir=$PHPDIR/ext -d extension=openssl -d extension=mbstring -d extension=curl -d openssl.cafile=$PHPDIR/extras/cacert.pem"
elif ! "$PHP" -m 2>/dev/null | grep -qi '^openssl$'; then
  case "$(uname -s)" in
    MINGW*|MSYS*|CYGWIN*)
      echo "PHP at $PHP has no openssl: $PHPDIR/ext/php_openssl.dll is not there and php.ini does not switch it on."
      echo "Mail and the Reader's library need it. Use a PHP whose ext/ folder holds php_openssl.dll (set PHP_BIN)."
      exit 2 ;;
    *) echo "Note: PHP at $PHP has no openssl; the mail and Reader steps will fail." ;;
  esac
fi
LOGS="$PARENT/tomlinos-browser-logs-$(date +%Y%m%d-%H%M%S)"
mkdir -p "$LOGS"
PORT="${TEST_PORT:-3043}"
# Two runs at once share this port and fail each other at random (a stopped run can keep going underneath).
if netstat -ano 2>/dev/null | grep -qE "[:.]$PORT +.*LISTEN"; then
  echo "Port $PORT is already in use: another test run (or its server) is still going. Stop it first:"
  echo "  ps -ef | grep run-browser-tests   and   netstat -ano | grep :$PORT"
  exit 2
fi
status=0
DEFAULT_SUITES="desktop accounts vault features apps printer privacy aichat safety projects write cad"
# SUITES=all runs every browser suite in test/ (the twelve above, then every audit and retest one), one after another.
if [ "${SUITES:-}" = "all" ]; then
  SUITES="$DEFAULT_SUITES $(ls test/browser-*.mjs | sed -E 's#^test/browser-##; s#\.mjs$##' | grep -vxE "$(echo "$DEFAULT_SUITES" | tr ' ' '|')" | tr '\n' ' ')"
fi
for suite in ${SUITES:-$DEFAULT_SUITES}; do
  DATA="$PARENT/tomlinos-test-$(date +%Y%m%d-%H%M%S)-$suite"
  mkdir -p "$DATA" "$DATA-models"
  # Model saves follow pinned versions: the stand-in for Hugging Face comes with its own pins.
  node -e "import('./test/fake-huggingface.mjs').then(m => m.writeStandInPins(process.argv[1]))" "$DATA-pins.json"
  # The Mail steps talk to a stand-in mail server on 127.0.0.1 (test/fake-mail.mjs); only these two addresses, and
  # only in this test run, may be reached unencrypted. The Claude step talks to a stand-in for Anthropic
  # (test/fake-anthropic.mjs) the same way: nothing leaves this computer.
  # The Assistant audit also has a stand-in for OpenRouter (its own, on 3192). The Calendar suite has a stand-in calendar
  # site on 3894, the one address on this computer calendar links may be fetched from in this run.
  # The Tomlin link is switched on for every suite but tomlin-off, which checks the window with it off.
  LINK=1
  [ "$suite" = tomlin-off ] && LINK=0
  DESKTOP_ICAL_ALLOW_HOSTS=127.0.0.1:3894 DESKTOP_MAIL_ALLOW_HOSTS=127.0.0.1:3143,127.0.0.1:3587,127.0.0.1:3443,127.0.0.1:3887 DESKTOP_MAIL_ALLOW_PLAIN=1 DESKTOP_AI_TEST_URL=http://127.0.0.1:3190 DESKTOP_OR_TEST_URL=http://127.0.0.1:3192 DESKTOP_MODELS_TEST_URL=http://127.0.0.1:3191 DESKTOP_MODELS_TEST_PINS="$DATA-pins.json" DESKTOP_MODELS_DIR="$DATA-models" DESKTOP_TOMLIN_LINK=$LINK DESKTOP_DATA_DIR="$DATA" "$PHP" $PHP_FLAGS -d post_max_size=300M -d upload_max_filesize=300M -S "127.0.0.1:$PORT" -t out server/dev-router.php >/dev/null 2>&1 &
  server=$!
  sleep 1
  case $suite in
    desktop) script=test/browser.mjs; extra=() ;;
    vault) script=test/browser-vault.mjs; extra=("$DATA") ;;
    safety) script=test/browser-safety.mjs; extra=("$DATA") ;;
    privacy) script=test/browser-privacy.mjs; extra=("$DATA" "$DATA-models") ;;
    apps) script=test/browser-apps.mjs; extra=() ;;
    # The older one-app audits and the retest run the same way: SUITES="retest audit-notepad audit-sheet ...".
    audit-chat) script=test/browser-audit-chat.mjs; extra=(3190) ;;
    audit-assistant) script=test/browser-audit-assistant.mjs; extra=(3190 3192 "$DATA") ;;
    audit-reader|audit-taskmanager) script=test/browser-$suite.mjs; extra=("$DATA") ;;
    # The home PC link reads the server's disk to check the link's keys are sealed there.
    tomlin|tomlin-off|vault-state) script=test/browser-$suite.mjs; extra=("$DATA") ;;
    # The AI models audit needs the server's models folder and starts the Hugging Face stand-in itself on 3191.
    audit-aimodels) script=test/browser-audit-aimodels.mjs; extra=("$DATA-models" 3191) ;;
    # These two need no server: they serve out/ to the browser themselves and take a folder for their pictures.
    menubar|toolbars) script=test/browser-$suite.mjs; extra=() ;;
    *) script=test/browser-$suite.mjs; extra=() ;;
  esac
  case $suite in
    menubar|toolbars) node "$script" "$LOGS/$suite-pictures" > "$LOGS/$suite.txt" 2>&1 || status=1 ;;
    *) TOMLIN_STAND_INS=1 node "$script" "http://127.0.0.1:$PORT" "${extra[@]}" > "$LOGS/$suite.txt" 2>&1 || status=1 ;;
  esac
  kill "$server" 2>/dev/null
  wait "$server" 2>/dev/null
  summary=$(grep -E 'passed, ' "$LOGS/$suite.txt" | tail -1)
  if [ -z "$summary" ]; then
    summary="STOPPED before its summary (see the log)"
    status=1
  fi
  echo "== $suite: $summary"
  grep -E '^  FAIL|^       ' "$LOGS/$suite.txt" | head -20
  # The data folder goes with its run (the log above is kept): left behind, every run added one.
  rm -rf "$DATA" "$DATA-models" "$DATA-pins.json"
  sleep 1
done
echo "logs: $LOGS"
exit $status
