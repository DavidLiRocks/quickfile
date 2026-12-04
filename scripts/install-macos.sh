#!/bin/bash
# Explicit user installer. No sudo, Gatekeeper workaround, private provider election,
# session copy, or system-wide default database editing.
set -euo pipefail
umask 077

usage() { echo "Usage: bash scripts/install-macos.sh --app /path/QuickFile.app | --dmg /path/QuickFile.dmg" >&2; exit 2; }
[[ $# -eq 2 ]] || usage
kind="$1"; source_input="$2"
[[ "$kind" == --app || "$kind" == --dmg ]] || usage
[[ "$(/usr/bin/uname -s)" == Darwin ]] || { echo 'macOS required' >&2; exit 2; }
[[ "$EUID" -ne 0 ]] || { echo 'Run as the logged-in user, without sudo.' >&2; exit 2; }
[[ -e "$source_input" && ! -L "$source_input" ]] || { echo 'Source missing or symlink; installation stopped.' >&2; exit 2; }

destination='/Applications/QuickFile.app'
[[ -d /Applications && -w /Applications ]] || { echo '/Applications is not writable; no privilege escalation attempted.' >&2; exit 1; }
task_temp="$(/usr/bin/mktemp -d "${TMPDIR:-/tmp}/quickfile-install.XXXXXX")"
mount_path="$task_temp/volume"
stage="/Applications/.quickfile-install-stage-${task_temp##*.}.app"
retired="$task_temp/previous-QuickFile.app"
mounted=0; staged=0; moved_old=0; placed=0; destination_verified=0; committed=0
roles_configured=0; provider_registered=0; provider_enabled=0
stage_identity=''; new_identity=''; old_identity=''
backup_root="$HOME/Library/Application Support/QuickFile Installer Backups"
record_dir="$backup_root/$(/bin/date -u '+%Y%m%dT%H%M%SZ')-${task_temp##*.}"
/bin/mkdir -p "$record_dir"

identity() {
  [[ -d "$1" && ! -L "$1" ]] || return 1
  /usr/bin/stat -f '%d:%i:%u' "$1"
}
matches_identity() { [[ -n "$2" && "$(identity "$1")" == "$2" ]]; }

cleanup() {
  code=$?
  trap - EXIT INT TERM
  set +e
  # Copy/verification failure restores the exact previous app. A setup failure
  # leaves the verified new app installed, reports failure, and preserves backup;
  # never silently replaces the user's handler preferences to simulate rollback.
  if [[ "$destination_verified" -eq 0 ]]; then
    if [[ "$placed" -eq 1 && -e "$destination" ]]; then
      if matches_identity "$destination" "$new_identity"; then
        /bin/rm -rf "$destination" || code=1
      else
        echo "Unknown destination retained; cannot roll back over it: $destination" >&2; code=1
      fi
    fi
    if [[ "$moved_old" -eq 1 ]]; then
      if [[ ! -e "$destination" && ! -L "$destination" ]] && matches_identity "$retired" "$old_identity"; then
        if /bin/mv "$retired" "$destination"; then moved_old=0; else code=1; fi
      elif matches_identity "$destination" "$old_identity" && [[ ! -e "$retired" ]]; then
        moved_old=0
      else
        echo "Previous app retained for recovery; exact rollback was not safe: $retired" >&2; code=1
      fi
    fi
  fi
  if [[ "$staged" -eq 1 && -e "$stage" ]]; then
    if matches_identity "$stage" "$stage_identity"; then /bin/rm -rf "$stage" || code=1
    else echo "Unknown stage retained: $stage" >&2; code=1; fi
  fi
  if [[ "$destination_verified" -eq 1 && "$moved_old" -eq 1 && -f "$record_dir/previous-app.zip" ]] && matches_identity "$retired" "$old_identity"; then
    /bin/rm -rf "$retired" || code=1
  fi
  if [[ "$mounted" -eq 1 ]]; then
    if /usr/bin/hdiutil detach "$mount_path" >"$record_dir/detach.stdout" 2>"$record_dir/detach.stderr"; then mounted=0; else code=1; fi
  fi
  # Keep any unknown/unrecovered previous tree. Otherwise remove only this temp.
  if [[ ! -e "$retired" && "$mounted" -eq 0 ]]; then /bin/rm -rf "$task_temp"; fi
  printf 'installerExitCode=%s\ndestinationVerified=%s\nassociationSetupComplete=%s\nrolesConfigured=%s\nproviderRegistered=%s\nproviderEnabled=%s\nactualDispatch=unverified\nrecordDirectory=%s\n' "$code" "$destination_verified" "$roles_configured" "$roles_configured" "$provider_registered" "$provider_enabled" "$record_dir" >"$record_dir/install-status.txt"
  echo "Installation records: $record_dir" >&2
  exit "$code"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if [[ "$kind" == --dmg ]]; then
  /bin/mkdir "$mount_path"
  /usr/bin/hdiutil attach "$source_input" -readonly -nobrowse -mountpoint "$mount_path" >"$record_dir/attach.stdout" 2>"$record_dir/attach.stderr"
  mounted=1; source_app="$mount_path/QuickFile.app"
else
  source_app="$(cd "$(/usr/bin/dirname "$source_input")" && pwd -P)/$(/usr/bin/basename "$source_input")"
fi
[[ "$source_app" != "$destination" ]] || { echo 'Use a package source, not the already installed app.' >&2; exit 1; }
[[ -d "$source_app" && ! -L "$source_app" ]] || { echo 'Expected exact QuickFile.app in source.' >&2; exit 1; }

verify_app() {
  local app="$1"
  [[ "$(/usr/bin/plutil -extract CFBundleIdentifier raw -o - "$app/Contents/Info.plist")" == dev.quickfile.reader ]] || return 1
  [[ "$(/usr/bin/plutil -extract CFBundleExecutable raw -o - "$app/Contents/Info.plist")" == quickfile ]] || return 1
  [[ -f "$app/Contents/MacOS/quickfile" && ! -L "$app/Contents/MacOS/quickfile" ]] || return 1
  /usr/bin/codesign --verify --deep --strict "$app" >>"$record_dir/verify.stdout" 2>>"$record_dir/verify.stderr"
}
require_setup_mode() {
  local app="$1"
  # Refuse older executables before ever invoking the new flag: an old binary
  # could otherwise interpret it as normal launch and restore the user's session.
  [[ "$(/usr/bin/plutil -extract QFFileAssociationSetupVersion raw -o - "$app/Contents/Info.plist")" == 1 ]] || return 1
  local info="$app/Contents/PlugIns/QuickFileQuickLook.appex/Contents/Info.plist"
  [[ "$(/usr/bin/plutil -extract CFBundleIdentifier raw -o - "$info")" == dev.quickfile.reader.quicklook.markdown ]] || return 1
  [[ "$(/usr/bin/plutil -extract NSExtension.NSExtensionPointIdentifier raw -o - "$info")" == com.apple.quicklook.preview ]] || return 1
  [[ "$(/usr/bin/plutil -extract NSExtension.NSExtensionAttributes.QLSupportedContentTypes.0 raw -o - "$info")" == net.daringfireball.markdown ]] || return 1
  [[ "$(/usr/bin/plutil -extract NSExtension.NSExtensionAttributes.QLSupportedContentTypes.1 raw -o - "$info")" == com.adobe.pdf ]] || return 1
}
verify_app "$source_app"
require_setup_mode "$source_app"
if /usr/bin/pgrep -f '^/Applications/QuickFile[.]app/Contents/MacOS/quickfile($| )' >"$record_dir/running-pids.txt"; then
  echo 'Quit the installed QuickFile before replacing it; no process was terminated.' >&2; exit 1
fi
[[ ! -L "$destination" && ! -e "$stage" ]] || { echo 'Destination symlink or staging collision; stopped.' >&2; exit 1; }

# Fully stage and verify before touching the existing application.
/bin/mkdir "$stage"
stage_identity="$(identity "$stage")"; staged=1
/usr/bin/ditto "$source_app" "$stage"
verify_app "$stage"
require_setup_mode "$stage"
if [[ -e "$destination" ]]; then
  verify_app "$destination"
  old_identity="$(identity "$destination")"
  /usr/bin/ditto -c -k --sequesterRsrc --keepParent "$destination" "$record_dir/previous-app.zip"
  /usr/bin/unzip -tq "$record_dir/previous-app.zip" >"$record_dir/backup-verify.txt"
  /usr/bin/shasum -a 256 "$record_dir/previous-app.zip" >"$record_dir/previous-app.sha256"
  matches_identity "$destination" "$old_identity"
  moved_old=1; /bin/mv "$destination" "$retired"
  matches_identity "$retired" "$old_identity"
fi
new_identity="$stage_identity"; placed=1
/bin/mv "$stage" "$destination"
verify_app "$destination"
require_setup_mode "$destination"
matches_identity "$destination" "$new_identity"
destination_verified=1

# The formal executable validates its compiled config and actual bundle/path.
# This branch exits before migration, WebView creation, or document ingress.
set +e
"$destination/Contents/MacOS/quickfile" --quickfile-setup-file-associations-only >"$record_dir/file-associations.json" 2>"$record_dir/file-associations.stderr"
setup_status=$?
set -e
[[ "$setup_status" -eq 0 ]] || { echo "App copied, but default-open setup failed (exit $setup_status); see JSON and backup. Installation is incomplete." >&2; exit 1; }
[[ "$(/usr/bin/plutil -extract complete raw -o - "$record_dir/file-associations.json")" == true ]] || { echo 'Default-open readback incomplete.' >&2; exit 1; }
for index in 0 1 2; do
  [[ "$(/usr/bin/plutil -extract "readback.$index.verified" raw -o - "$record_dir/file-associations.json")" == true ]] || { echo 'Extension/path verification incomplete.' >&2; exit 1; }
  for role in viewer editor all; do
    [[ "$(/usr/bin/plutil -extract "readback.$index.$role" raw -o - "$record_dir/file-associations.json")" == dev.quickfile.reader ]] || { echo 'Handler readback mismatch.' >&2; exit 1; }
  done
  for role_index in 0 1 2; do
    [[ "$(/usr/bin/plutil -extract "readback.$index.applicationPaths.$role_index" raw -o - "$record_dir/file-associations.json")" == "$destination" ]] || { echo 'Default handler resolves to another app path.' >&2; exit 1; }
  done
done
roles_configured=1

# Explicit install maintenance only. Each tool has its own original monotonic
# deadline and exact unreaped fork child; there is no detached timer/PID-name kill.
# Perl is a stock macOS tool (also used by shasum); no Node/Python is needed.
provider_command() {
  local label="$1"; shift
  /usr/bin/perl -e '
    use strict; use warnings;
    use Time::HiRes qw(clock_gettime CLOCK_MONOTONIC sleep);
    use POSIX qw(WNOHANG);
    my $seconds=shift @ARGV;
    my $pid=fork(); defined($pid) or exit 125;
    if (!$pid) { exec "/bin/bash", "-c", q{ulimit -f 1024; exec "$@"}, "quickfile-provider-command", @ARGV; exit 127; }
    my $end=clock_gettime(CLOCK_MONOTONIC)+$seconds;
    while (1) {
      my $found=waitpid($pid,WNOHANG);
      if ($found==$pid) { my $status=$?; exit(($status & 127) ? 128+($status & 127) : $status >> 8); }
      if ($found<0) { next if $!{EINTR}; exit 125; }
      if (clock_gettime(CLOCK_MONOTONIC)>=$end) { kill "KILL",$pid; while(waitpid($pid,0)<0 && $!{EINTR}){} exit 124; }
      sleep 0.025;
    }
  ' -- 3 "$@" >"$record_dir/$label.stdout" 2>"$record_dir/$label.stderr"
}
provider_record() {
  local file="$1"; local require_enabled="$2"
  [[ "$(/usr/bin/wc -c <"$file")" -le 262144 ]] || return 2
  # Observed public -vv format: header ID(version), then Path/UUID/SDK fields.
  # Elections are by ID: refuse EVERY other physical path before issuing -e use.
  /usr/bin/awk -v expected="$destination/Contents/PlugIns/QuickFileQuickLook.appex" -v enabled="$require_enabled" '
    function finish( n,p) {
      if (!record) return;
      count++; n=split(uuid,p,"-");
      if (count>128 || location!=expected || sdk!="com.apple.quicklook.preview" || n!=5 || length(p[1])!=8 || length(p[2])!=4 || length(p[3])!=4 || length(p[4])!=4 || length(p[5])!=12 || uuid ~ /[^0-9A-Fa-f-]/) bad=1;
      if (state!="=") { active++; if (enabled && state!="+") bad=1; }
      record=0; location=""; uuid=""; sdk="";
    }
    {
      line=$0; sub(/^[[:space:]]+/,"",line); sub(/[[:space:]]+$/,"",line);
      if(length(line)>8192) {bad=1; next;}
      if(line ~ /^[-+!?=]?[[:space:]]*dev[.]quickfile[.]reader[.]quicklook[.]markdown[(][^)]+[)]$/) {
        finish(); record=1; state=substr(line,1,1); if(state !~ /^[-+!?=]$/) state=""; next;
      }
      if(line ~ /^[-+!?=]?[[:space:]]*dev[.]quickfile[.]reader[.]quicklook[.]markdown/) {bad=1; next;}
      if(line ~ /^Path[[:space:]]*=/) {if(!record || location!="")bad=1; sub(/^Path[[:space:]]*=[[:space:]]*/,"",line); location=line; next;}
      if(line ~ /^UUID[[:space:]]*=/) {if(!record || uuid!="")bad=1; sub(/^UUID[[:space:]]*=[[:space:]]*/,"",line); uuid=line; next;}
      if(line ~ /^SDK[[:space:]]*=/) {if(!record || sdk!="")bad=1; sub(/^SDK[[:space:]]*=[[:space:]]*/,"",line); sdk=line; next;}
      if(line=="")finish();
    }
    END {finish(); if(bad)exit 2; if(!count || !active)exit 1; print "exactInstalledRecords=" count "; activeRecords=" active;}
  ' "$file"
}
appex="$destination/Contents/PlugIns/QuickFileQuickLook.appex"
/usr/bin/codesign --verify --strict "$appex" >>"$record_dir/verify.stdout" 2>>"$record_dir/verify.stderr"
provider_command provider-add /usr/bin/pluginkit -a "$appex" || { echo 'Default opening configured, but provider registration failed; installation incomplete.' >&2; exit 1; }
query=0
for attempt in 1 2; do
  query=$((query + 1))
  provider_command "provider-query-$query" /usr/bin/pluginkit -m -A -D -v -v -i dev.quickfile.reader.quicklook.markdown -p com.apple.quicklook.preview || { echo 'Provider query failed; installation incomplete.' >&2; exit 1; }
  set +e
  provider_record "$record_dir/provider-query-$query.stdout" 0 >"$record_dir/provider-query-$query.parsed"
  parsed=$?
  set -e
  if [[ "$parsed" -eq 0 ]]; then provider_registered=1; break; fi
  [[ "$parsed" -eq 1 && "$attempt" -eq 1 ]] || { echo 'Provider record missing, ambiguous or unparseable; no election applied.' >&2; exit 1; }
  /bin/sleep 0.25
done
provider_command provider-enable /usr/bin/pluginkit -e use -i dev.quickfile.reader.quicklook.markdown -p com.apple.quicklook.preview || { echo 'Own-provider enable failed; installation incomplete.' >&2; exit 1; }
query=$((query + 1))
provider_command "provider-query-$query" /usr/bin/pluginkit -m -A -D -v -v -i dev.quickfile.reader.quicklook.markdown -p com.apple.quicklook.preview || { echo 'Own-provider readback failed.' >&2; exit 1; }
provider_record "$record_dir/provider-query-$query.stdout" 1 >"$record_dir/provider-query-$query.parsed" || { echo 'Own-provider use state/path not verified; installation incomplete.' >&2; exit 1; }
provider_enabled=1
committed=1
echo 'Installed QuickFile: default opening verified; own Quick Look provider registered and enabled. Actual system preview dispatch remains unverified. No main window was opened.'
