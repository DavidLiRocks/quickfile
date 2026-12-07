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
task_temp="$(cd "$task_temp" && pwd -P)"
mount_path="$task_temp/volume"
stage="/Applications/.quickfile-install-stage-${task_temp##*.}.app"
retired="$task_temp/previous-QuickFile.app"
mounted=0; staged=0; moved_old=0; placed=0; destination_verified=0; committed=0
provider_registered=0; provider_enabled=0
stage_identity=''; new_identity=''; old_identity=''
previous_provider_version=''
detached_source_provider=''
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
  # Keep a recovery tree or any mount path that cannot be proved empty.
  if [[ ! -e "$retired" && "$mounted" -eq 0 ]]; then
    if [[ -e "$mount_path" || -L "$mount_path" ]]; then /bin/rmdir "$mount_path" 2>/dev/null || code=1; fi
    if [[ ! -e "$mount_path" && ! -L "$mount_path" ]]; then /bin/rm -rf "$task_temp"; fi
  fi
  printf 'installerExitCode=%s\ndestinationVerified=%s\ndefaultHandlerChange=not-requested\nproviderRegistered=%s\nproviderEnabled=%s\nactualDispatch=unverified\nrecordDirectory=%s\n' "$code" "$destination_verified" "$provider_registered" "$provider_enabled" "$record_dir" >"$record_dir/install-status.txt"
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
verify_install_metadata() {
  local app="$1"
  # Older bundles can assign defaults on their next launch.
  if [[ "$(/usr/bin/plutil -extract QFFileAssociationPolicy raw -o - "$app/Contents/Info.plist")" != user-selected ]]; then
    echo 'Expected a QuickFile package with user-selected default applications.' >&2
    return 1
  fi
  local info="$app/Contents/PlugIns/QuickFileQuickLook.appex/Contents/Info.plist"
  [[ "$(/usr/bin/plutil -extract CFBundleIdentifier raw -o - "$info")" == dev.quickfile.reader.quicklook.markdown ]] || return 1
  [[ "$(/usr/bin/plutil -extract NSExtension.NSExtensionPointIdentifier raw -o - "$info")" == com.apple.quicklook.preview ]] || return 1
  [[ "$(/usr/bin/plutil -extract NSExtension.NSExtensionAttributes.QLSupportedContentTypes.0 raw -o - "$info")" == net.daringfireball.markdown ]] || return 1
  [[ "$(/usr/bin/plutil -extract NSExtension.NSExtensionAttributes.QLSupportedContentTypes.1 raw -o - "$info")" == com.adobe.pdf ]] || return 1
}
verify_app "$source_app"
verify_install_metadata "$source_app"
if /usr/bin/pgrep -f '^/Applications/QuickFile[.]app/Contents/MacOS/quickfile($| )' >"$record_dir/running-pids.txt"; then
  echo 'Quit the installed QuickFile before replacing it; no process was terminated.' >&2; exit 1
fi
[[ ! -L "$destination" && ! -e "$stage" ]] || { echo 'Destination symlink or staging collision; stopped.' >&2; exit 1; }

# Fully stage and verify before touching the existing application.
/bin/mkdir "$stage"
stage_identity="$(identity "$stage")"; staged=1
/usr/bin/ditto "$source_app" "$stage"
verify_app "$stage"
verify_install_metadata "$stage"
# The mounted release contains the same provider ID. Release our owned source
# volume after staging, before replacement and the all-path election checks.
if [[ "$mounted" -eq 1 ]]; then
  /usr/bin/hdiutil detach "$mount_path" >"$record_dir/source-detach.stdout" 2>"$record_dir/source-detach.stderr" || {
    echo 'Could not detach the source DMG after staging. The installed application was left in place.' >&2
    exit 1
  }
  mounted=0
  if [[ -e "$mount_path" || -L "$mount_path" ]]; then
    /bin/rmdir "$mount_path" || { echo 'Source DMG mount point is still in use.' >&2; exit 1; }
  fi
  detached_source_provider="$source_app/Contents/PlugIns/QuickFileQuickLook.appex"
fi
if [[ -e "$destination" ]]; then
  verify_app "$destination"
  old_identity="$(identity "$destination")"
  old_provider_info="$destination/Contents/PlugIns/QuickFileQuickLook.appex/Contents/Info.plist"
  if [[ -f "$old_provider_info" &&
        "$(/usr/bin/plutil -extract CFBundleIdentifier raw -o - "$old_provider_info" 2>/dev/null)" == dev.quickfile.reader.quicklook.markdown &&
        "$(/usr/bin/plutil -extract NSExtension.NSExtensionPointIdentifier raw -o - "$old_provider_info" 2>/dev/null)" == com.apple.quicklook.preview ]]; then
    previous_provider_version="$(/usr/bin/plutil -extract CFBundleVersion raw -o - "$old_provider_info" 2>/dev/null)" || previous_provider_version=''
  fi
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
verify_install_metadata "$destination"
matches_identity "$destination" "$new_identity"
destination_verified=1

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
  # Elections are by ID. The single exception is a cached record of the
  # candidate on this run's verified, detached, now-absent source volume.
  /usr/bin/awk -v expected="$appex" -v release="$provider_version" \
    -v source="$detached_source_provider" -v previous="$previous_provider_version" -v enabled="$require_enabled" '
    function finish( n,p) {
      if (!record) return;
      count++; n=split(uuid,p,"-");
      if (count>128 || sdk!="com.apple.quicklook.preview" || n!=5 || length(p[1])!=8 || length(p[2])!=4 || length(p[3])!=4 || length(p[4])!=4 || length(p[5])!=12 || uuid ~ /[^0-9A-Fa-f-]/) bad=1;
      if (source!="" && location==source && ("v" version)==("v" release)) detached_count++;
      else if (location!=expected) bad=1;
      else if (state!="=") {
        active++;
        if (("v" version)==("v" release)) current_version++;
        else {
          stale_version++;
          if (previous!="" && ("v" version)==("v" previous)) previous_version++;
        }
        if (enabled && state!="+") bad=1;
      }
      record=0; location=""; uuid=""; sdk=""; version="";
    }
    {
      line=$0; sub(/^[[:space:]]+/,"",line); sub(/[[:space:]]+$/,"",line);
      if(length(line)>8192) {bad=1; next;}
      if(line ~ /^[-+!?=]?[[:space:]]*dev[.]quickfile[.]reader[.]quicklook[.]markdown[(][^)]+[)]$/) {
        finish(); record=1; state=substr(line,1,1); if(state !~ /^[-+!?=]$/) state="";
        version=line; sub(/^[^(]*[(]/,"",version); sub(/[)]$/,"",version); next;
      }
      if(line ~ /^[-+!?=]?[[:space:]]*dev[.]quickfile[.]reader[.]quicklook[.]markdown/) {bad=1; next;}
      if(line ~ /^Path[[:space:]]*=/) {if(!record || location!="")bad=1; sub(/^Path[[:space:]]*=[[:space:]]*/,"",line); location=line; next;}
      if(line ~ /^UUID[[:space:]]*=/) {if(!record || uuid!="")bad=1; sub(/^UUID[[:space:]]*=[[:space:]]*/,"",line); uuid=line; next;}
      if(line ~ /^SDK[[:space:]]*=/) {if(!record || sdk!="")bad=1; sub(/^SDK[[:space:]]*=[[:space:]]*/,"",line); sdk=line; next;}
      if(line=="") {finish(); next;}
      if(line=="(no matches)") {no_matches++; nonempty_other++; next;}
      if(line ~ /^[(][0-9]+ plug-ins?[)]$/) {
        finish(); summaries++; declared_count=substr(line,2)+0; nonempty_other++; next;
      }
      if(!record || line !~ /^[A-Za-z][A-Za-z0-9 ]*[[:space:]]*=/) bad=1;
      nonempty_other++;
    }
    END {
      finish();
      installed=count-detached_count;
      if(bad || current_version>1 || (current_version && stale_version) ||
        (summaries && (summaries!=1 || declared_count!=count)) ||
        (no_matches && (count || no_matches!=1 || nonempty_other!=1))) {
        print "providerRecord=ambiguous-or-malformed";
        exit 2;
      }
      if(current_version) {
        print "exactInstalledRecords=" installed "; activeRecords=" active "; activeVersion=" release "; detachedSourceRecords=" (detached_count+0);
        exit 0;
      }
      if (!enabled && installed==1 && previous_version==1) {
        print "providerRecord=previous-version-at-install-path";
        exit 3;
      }
      if(no_matches || (count && !installed)) {
        print "providerRecord=no-matches; detachedSourceRecords=" (detached_count+0);
        exit 1;
      }
      print "providerRecord=unknown-stale-or-unparseable";
      exit 2;
    }
  ' "$file"
}
appex="$destination/Contents/PlugIns/QuickFileQuickLook.appex"
/usr/bin/codesign --verify --strict "$appex" >>"$record_dir/verify.stdout" 2>>"$record_dir/verify.stderr"
appex_identity="$(identity "$appex")"
provider_version="$(/usr/bin/plutil -extract CFBundleVersion raw -o - "$appex/Contents/Info.plist")"
[[ -n "$provider_version" ]] || { echo 'Quick Look bundle version missing.' >&2; exit 1; }

source_is_detached() {
  [[ -z "$detached_source_provider" || ( ! -e "$mount_path" && ! -L "$mount_path" ) ]]
}

query_provider() {
  local require_enabled="$1"
  source_is_detached || return 4
  query=$((query + 1))
  provider_command "provider-query-$query" /usr/bin/pluginkit -m -A -D -v -v -i dev.quickfile.reader.quicklook.markdown -p com.apple.quicklook.preview || return 4
  source_is_detached || return 4
  provider_record "$record_dir/provider-query-$query.stdout" "$require_enabled" >"$record_dir/provider-query-$query.parsed"
}

await_provider() {
  local attempt parsed
  for attempt in 1 2; do
    if query_provider 0; then return 0; else parsed=$?; fi
    [[ "$parsed" -eq 1 || "$parsed" -eq 3 ]] || break
    if [[ "$attempt" -eq 1 ]]; then /bin/sleep 0.25; fi
  done
  return "$parsed"
}

provider_command provider-add /usr/bin/pluginkit -a "$appex" || { echo 'Quick Look provider registration failed; installation incomplete.' >&2; exit 1; }
query=0
parsed=0
await_provider || parsed=$?
if [[ "$parsed" -eq 1 || "$parsed" -eq 3 ]]; then
  # An accepted add can remain invisible during same-path replacement.
  # Give PlugInKit time to converge and check for new ambiguity before re-adding.
  /bin/sleep 3
  parsed=0
  query_provider 0 || parsed=$?
  if [[ "$parsed" -eq 1 || "$parsed" -eq 3 ]]; then
    if ! source_is_detached || ! matches_identity "$destination" "$new_identity" ||
      ! matches_identity "$appex" "$appex_identity" ||
      ! /usr/bin/codesign --verify --strict "$appex" >>"$record_dir/verify.stdout" 2>>"$record_dir/verify.stderr"; then
      echo 'Installed Quick Look extension or source mount changed before registration retry; no election applied.' >&2
      exit 1
    fi
    provider_command provider-readd /usr/bin/pluginkit -a "$appex" || { echo 'Could not re-register the installed Quick Look extension; no election applied.' >&2; exit 1; }
    parsed=0
    await_provider || parsed=$?
  fi
fi
[[ "$parsed" -eq 0 ]] || { echo 'Provider record missing, stale, ambiguous or unparseable; no election applied.' >&2; exit 1; }
source_is_detached && matches_identity "$destination" "$new_identity" && matches_identity "$appex" "$appex_identity" || { echo 'Installed Quick Look extension or source mount changed before election; no election applied.' >&2; exit 1; }
provider_registered=1
provider_command provider-enable /usr/bin/pluginkit -e use -i dev.quickfile.reader.quicklook.markdown -p com.apple.quicklook.preview || { echo 'Own-provider enable failed; installation incomplete.' >&2; exit 1; }
query_provider 1 || { echo 'Own-provider active version, state or path not verified; installation incomplete.' >&2; exit 1; }
provider_enabled=1
committed=1
echo 'Installed QuickFile. Quick Look provider registered and enabled. Manage default applications in QuickFile Settings. Actual system preview dispatch remains unverified. No main window was opened.'
