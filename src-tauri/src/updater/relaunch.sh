# Read all paths before launch. EOF is sent by the old process exiting, so
# LaunchServices cannot deliver a document back to that instance.
open_command=$1
app=$2
restart=$3
export LC_ALL=C
records=()
while IFS= read -r -d '' file; do
    records+=("$file")
done

deliver() {
    local file count middle
    local -a present=()
    for file in "$@"; do
        [[ -e "$file" ]] && present+=("$file")
    done
    count=${#present[@]}
    (( count )) || return 0
    if "$open_command" -a "$app" -- "${present[@]}" 2>/dev/null; then
        return 0
    fi
    if (( count == 1 )); then
        echo 'QuickFile UPDATE_FINDER_HANDOFF: LaunchServices rejected a file' >&2
        return 0
    fi
    # Retry only failed groups. Each half checks again for vanished paths.
    middle=$(( count / 2 ))
    deliver "${present[@]:0:middle}"
    deliver "${present[@]:middle}"
}

if [[ $restart == yes ]]; then
    "$open_command" -n "$app" || echo 'QuickFile UPDATE_RESTART_FAILED' >&2
fi
chunk=()
bytes=0
for file in "${records[@]}"; do
    if [[ -z "$file" ]]; then
        deliver "${chunk[@]}"
        chunk=()
        bytes=0
        continue
    fi
    [[ -e "$file" ]] || continue
    # Bound argv by bytes, with room for each NUL, pointer and fixed arguments.
    size=$(( ${#file} + 16 ))
    if (( bytes + size > 64 * 1024 && ${#chunk[@]} > 0 )); then
        deliver "${chunk[@]}"
        chunk=()
        bytes=0
    fi
    chunk+=("$file")
    bytes=$(( bytes + size ))
done
