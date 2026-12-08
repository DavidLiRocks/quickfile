#include <errno.h>
#include <limits.h>
#include <mach-o/dyld.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sysexits.h>
#include <unistd.h>

int main(void) {
    char executable[PATH_MAX];
    char resolved[PATH_MAX];
    uint32_t capacity = sizeof(executable);
    if (_NSGetExecutablePath(executable, &capacity) != 0 ||
        realpath(executable, resolved) == NULL) {
        return EX_CONFIG;
    }

    char *basename = strrchr(resolved, '/');
    if (basename == NULL || strcmp(basename, "/QuickFileHtmlLauncher") != 0) {
        return EX_CONFIG;
    }

    // The registered launcher is stable across app updates. Run the current
    // QuickFile executable beside it and let it verify its installed bundle.
    strcpy(basename, "/quickfile");
    char *const arguments[] = {
        "quickfile-html-folder-agent", "--html-folder-agent", NULL
    };
    execv(resolved, arguments);
    fprintf(stderr, "QuickFile HTML folder agent could not start: %s\n", strerror(errno));
    return EX_UNAVAILABLE;
}
