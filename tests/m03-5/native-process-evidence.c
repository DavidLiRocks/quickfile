/* Non-shipping, read-only process counters. No task-port escalation or writes. */
#include <libproc.h>
#include <sys/proc_info.h>
#include <sys/resource.h>
#include <mach/mach_time.h>
#include <errno.h>
#include <inttypes.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static uint64_t ns(uint64_t ticks) {
    mach_timebase_info_data_t tb;
    if (mach_timebase_info(&tb) != KERN_SUCCESS || !tb.denom) exit(4);
    return ticks / tb.denom * tb.numer + ticks % tb.denom * tb.numer / tb.denom;
}
static uint64_t number(const char *text) {
    char *end = NULL; errno = 0;
    if (!text[0] || text[0] == '-') exit(2);
    unsigned long long value = strtoull(text, &end, 10);
    if (errno || !end || *end || !value) exit(2);
    return (uint64_t)value;
}
static int record(pid_t pid, uint64_t expected) {
    struct rusage_info_v0 before = {0}, after = {0};
    struct proc_taskinfo task = {0};
    const uint64_t began = ns(mach_absolute_time());
    errno = 0;
    const int first = proc_pid_rusage(pid, RUSAGE_INFO_V0, (rusage_info_t *)&before);
    const int first_error = first ? errno : 0;
    errno = 0;
    const int size = proc_pidinfo(pid, PROC_PIDTASKINFO, 0, &task, sizeof(task));
    const int task_error = size == sizeof(task) ? 0 : errno;
    errno = 0;
    const int last = proc_pid_rusage(pid, RUSAGE_INFO_V0, (rusage_info_t *)&after);
    const int last_error = last ? errno : 0;
    const int identity = first == 0 && last == 0 && ns(before.ri_proc_start_abstime) == expected && before.ri_proc_start_abstime == after.ri_proc_start_abstime;
    printf("{\"pid\":%d,\"expectedStartNs\":\"%" PRIu64 "\",\"readBeforeMachNs\":\"%" PRIu64 "\",\"readAfterMachNs\":\"%" PRIu64 "\",\"identityVerified\":%s,\"rusageBeforeError\":%d,\"rusageAfterError\":%d,\"taskInfoReturnedBytes\":%d,\"taskInfoExpectedBytes\":%zu,\"taskInfoError\":%d,\"rusage\":", pid, expected, began, ns(mach_absolute_time()), identity ? "true" : "false", first_error, last_error, size, sizeof(task), task_error);
    if (first == 0) {
        printf("{\"startNs\":\"%" PRIu64 "\",\"cpuUserRaw\":\"%" PRIu64 "\",\"cpuSystemRaw\":\"%" PRIu64 "\",\"pageins\":\"%" PRIu64 "\",\"rssBytes\":%" PRIu64 ",\"wiredBytes\":%" PRIu64 ",\"physFootprintBytes\":%" PRIu64 "}", ns(before.ri_proc_start_abstime), before.ri_user_time, before.ri_system_time, before.ri_pageins, before.ri_resident_size, before.ri_wired_size, before.ri_phys_footprint);
    } else printf("null");
    printf(",\"taskInfo\":");
    if (size == sizeof(task)) {
        printf("{\"virtualBytes\":%" PRIu64 ",\"rssBytes\":%" PRIu64 ",\"cpuUserRaw\":\"%" PRIu64 "\",\"cpuSystemRaw\":\"%" PRIu64 "\",\"pageFaultsRaw\":%d,\"pageinsRaw\":%d,\"copyOnWriteFaultsRaw\":%d,\"messagesSentRaw\":%d,\"messagesReceivedRaw\":%d,\"threads\":%d}", task.pti_virtual_size, task.pti_resident_size, task.pti_total_user, task.pti_total_system, task.pti_faults, task.pti_pageins, task.pti_cow_faults, task.pti_messages_sent, task.pti_messages_received, task.pti_threadnum);
    } else printf("null");
    printf("}");
    return identity;
}
int main(int argc, char **argv) {
    if (argc != 5) { fprintf(stderr, "usage: native-process-evidence ROOT_PID ROOT_START_NS WC_PID WC_START_NS\n"); return 2; }
    const uint64_t root = number(argv[1]), root_start = number(argv[2]), wc = number(argv[3]), wc_start = number(argv[4]);
    if (root > INT32_MAX || wc > INT32_MAX || root == wc) return 2;
    printf("{\"clock\":\"mach-absolute\",\"observedAtNs\":\"%" PRIu64 "\",\"cpuCounterUnits\":\"raw-libproc-cumulative;not-wallclock\",\"records\":[", ns(mach_absolute_time()));
    const int a = record((pid_t)root, root_start); printf(",");
    const int b = record((pid_t)wc, wc_start); printf("]}\n");
    return a && b ? 0 : 3;
}
