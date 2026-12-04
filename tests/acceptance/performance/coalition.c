/* External, non-shipping observer. Public SDK omits coalition SPI declarations.
 * ABI checked against Apple xnu-12377.1.9 bsd/sys/proc_info_private.h and
 * osfmk/mach/coalition.h. Runtime short/error results fail closed.
 * https://github.com/apple-oss-distributions/xnu/tree/xnu-12377.1.9
 */
#include <libproc.h>
#include <sys/resource.h>
#include <mach/mach_time.h>
#include <unistd.h>
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <string.h>
#include <time.h>
struct qf_coalition_info { uint64_t ids[2]; uint64_t reserved[3]; };
_Static_assert(sizeof(struct qf_coalition_info) == 40, "coalition SPI ABI");
static int coalition(pid_t pid, struct qf_coalition_info *out) { return proc_pidinfo(pid, 20, 0, out, sizeof(*out)) == sizeof(*out); }
static uint64_t ns(uint64_t ticks) { mach_timebase_info_data_t timebase; mach_timebase_info(&timebase); return ticks / timebase.denom * timebase.numer + ticks % timebase.denom * timebase.numer / timebase.denom; }
static int usage(pid_t pid, struct rusage_info_v0 *info) { return proc_pid_rusage(pid, RUSAGE_INFO_V0, (rusage_info_t *)info) == 0; }
static void json_string(const char *value) {
  putchar('"'); for (const unsigned char *p = (const unsigned char *)value; *p; p++) {
    if (*p == '"' || *p == '\\') { putchar('\\'); putchar(*p); }
    else if (*p < 32) printf("\\u%04x", *p); else putchar(*p);
  } putchar('"');
}
int main(int argc, char **argv) {
  if (argc < 2) { fprintf(stderr, "usage: coalition --self | ROOT_PID [--confirm-coalition-isolation]\n"); return 2; }
  if (strcmp(argv[1], "--clock") == 0) {
    printf("{\"clock\":\"mach-absolute\",\"ns\":\"%llu\",\"UIAction\":false}\n", ns(mach_absolute_time())); return 0;
  }
  const int self = strcmp(argv[1], "--self") == 0, confirmed = argc == 3 && strcmp(argv[2], "--confirm-coalition-isolation") == 0;
  char *end = NULL; long parsed = self ? getpid() : strtol(argv[1], &end, 10);
  if ((!self && (!end || *end)) || parsed <= 0 || parsed > INT32_MAX) return 2;
  pid_t root = (pid_t)parsed; struct qf_coalition_info root_coalition = {0}, own_coalition = {0}; struct rusage_info_v0 root_usage = {0};
  if (!coalition(root, &root_coalition) || !root_coalition.ids[0] || !usage(root, &root_usage) || !coalition(getpid(), &own_coalition)) { fprintf(stderr, "coalition/rusage unavailable, errno=%d\n", errno); return 3; }
  const int separate = root_coalition.ids[0] != own_coalition.ids[0];
  printf("{\"rootPid\":%d,\"resourceCoalition\":\"%llu\",\"jetsamCoalition\":\"%llu\",\"rootStartNs\":\"%llu\",\"clock\":\"mach-absolute\",\"observedAtNs\":\"%llu\",\"observerSeparateCoalition\":%s,\"members\":[", root, root_coalition.ids[0], root_coalition.ids[1], ns(root_usage.ri_proc_start_abstime), ns(mach_absolute_time()), separate ? "true" : "false");
  int errors = 0, first = 1, saw_root = 0; uint64_t total = 0;
  const int capacity = proc_listallpids(NULL, 0) + 1024; pid_t *pids = calloc((size_t)capacity, sizeof(pid_t)); if (!pids) return 4;
  int count = self ? 1 : proc_listallpids(pids, capacity * sizeof(pid_t)); if (self) pids[0] = root;
  if (count < 0) { free(pids); return 4; }
  for (int i = 0; i < count; i++) {
    struct qf_coalition_info current = {0}; struct rusage_info_v0 measured = {0};
    if (!coalition(pids[i], &current) || current.ids[0] != root_coalition.ids[0]) continue;
    if (!usage(pids[i], &measured)) { errors++; continue; }
    char process_path[PROC_PIDPATHINFO_MAXSIZE] = {0}; if (proc_pidpath(pids[i], process_path, sizeof(process_path)) <= 0) strcpy(process_path, "unavailable");
    if (!first) putchar(','); first = 0; saw_root |= pids[i] == root; total += measured.ri_resident_size;
    printf("{\"pid\":%d,\"startNs\":\"%llu\",\"rssBytes\":%llu,\"physFootprintBytes\":%llu,\"command\":", pids[i], ns(measured.ri_proc_start_abstime), measured.ri_resident_size, measured.ri_phys_footprint); json_string(process_path); putchar('}');
  }
  free(pids); struct rusage_info_v0 final_root = {0}; int unchanged = usage(root, &final_root) && root_usage.ri_proc_start_abstime == final_root.ri_proc_start_abstime;
  printf("],\"rssBytes\":%llu,\"memberReadErrors\":%d,\"ownershipComplete\":%s,\"attribution\":\"resource-coalition; requires LaunchServices app isolation, helper membership review and explicit confirmation\"}\n", total, errors, (!self && confirmed && separate && saw_root && unchanged && !errors) ? "true" : "false");
  return 0;
}
