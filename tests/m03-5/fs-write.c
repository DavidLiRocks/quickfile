/* External fixture writer: real filesystem action and mach-absolute timestamps.
 * Never linked into the release app. Paths are only isolated fixture files. */
#include <errno.h>
#include <fcntl.h>
#include <mach/mach_time.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>
static unsigned long long now_ns(void) { mach_timebase_info_data_t b; mach_timebase_info(&b); return (unsigned long long)(((__uint128_t)mach_absolute_time()*b.numer)/b.denom); }
int main(int argc,char **argv) {
  if(argc!=3) return 2;
  const char *prefixes[]={"/private/var/folders/","/var/folders/","/private/tmp/quickfile-","/tmp/quickfile-"};
  int allowed=0; for(int i=0;i<4;i++) if(strncmp(argv[1],prefixes[i],strlen(prefixes[i]))==0) allowed=1;
  if(!allowed||!strstr(argv[1],"quickfile-")) return 3;
  int input=open(argv[2],O_RDONLY|O_NOFOLLOW);struct stat source;
  if(input<0||fstat(input,&source)||!S_ISREG(source.st_mode)||source.st_size<0||source.st_size>8*1024*1024) return 4;
  size_t bytes=(size_t)source.st_size;char *data=malloc(bytes?bytes:1);size_t read_bytes=0;
  while(read_bytes<bytes){ssize_t n=read(input,data+read_bytes,bytes-read_bytes);if(n<=0)return 5;read_bytes+=(size_t)n;}close(input);
  int output=open(argv[1],O_WRONLY|O_NOFOLLOW);struct stat target;
  if(output<0||fstat(output,&target)||!S_ISREG(target.st_mode)||target.st_uid!=getuid()) return 6;
  unsigned long long started=now_ns();if(ftruncate(output,0))return 7;
  size_t written=0;while(written<bytes){ssize_t n=write(output,data+written,bytes-written);if(n<=0)return 8;written+=(size_t)n;}
  if(fsync(output)||close(output))return 9;unsigned long long completed=now_ns();free(data);
  printf("{\"clock\":\"mach-absolute\",\"writeStartedNs\":\"%llu\",\"stableWriteNs\":\"%llu\",\"bytes\":%zu,\"method\":\"real write/ftruncate/fsync/close\"}\n",started,completed,bytes);
  return 0;
}
