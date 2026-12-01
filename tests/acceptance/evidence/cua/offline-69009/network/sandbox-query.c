#include <dlfcn.h>
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>
int main(int argc,char **argv){if(argc>2)return 2;int (*check)(pid_t,const char*,int,...)=dlsym(RTLD_DEFAULT,"sandbox_check");if(!check){fprintf(stderr,"sandbox_check unavailable\n");return 3;}pid_t pid=argc==1?getpid():(pid_t)atoi(argv[1]);if(pid<=0)return 2;printf("{\"pid\":%d,\"networkOutboundDenied\":%d,\"networkInboundDenied\":%d}\n",pid,check(pid,"network-outbound",0),check(pid,"network-inbound",0));return 0;}
