# Read all paths before launch. EOF is sent by the old process exiting, so
# LaunchServices cannot deliver a document back to that instance.
open_command=$1
app=$2
restart=$3
files=()
while IFS= read -r -d '' file; do
    files+=("$file")
done

if [[ $restart == yes ]]; then
    "$open_command" -n "$app" || echo 'QuickFile UPDATE_RESTART_FAILED' >&2
fi
for file in "${files[@]}"; do
    [[ -e "$file" ]] || continue
    # Each file gets one attempt. A missing or rejected file cannot suppress
    # another delivery, and opening documents lets LaunchServices reuse the app.
    "$open_command" -a "$app" -- "$file" 2>/dev/null ||
        echo 'QuickFile UPDATE_FINDER_HANDOFF: LaunchServices rejected a file' >&2
done
