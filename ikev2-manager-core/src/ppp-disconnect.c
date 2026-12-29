// SPDX-License-Identifier: MIT
// Pin the process before asking the managed-session inventory to verify it.
// Never fall back to kill(pid): the PID may have been recycled.
#define _GNU_SOURCE
#include <errno.h>
#include <limits.h>
#include <signal.h>
#include <stdlib.h>
#include <string.h>
/*
 * OpenWrt 21.02 SDK uses old musl syscall definitions that lack
 * SYS_pidfd_open. Use the target Linux UAPI syscall numbers instead.
 * asm/unistd.h selects the correct ABI; do not hard-code x86 numbers.
 */
#include <asm/unistd.h>
#include <sys/wait.h>
#include <unistd.h>

#ifndef SESSION_VERIFIER
#define SESSION_VERIFIER "/usr/libexec/ike-manager/sessions"
#endif

static int verify(const char *token)
{
    pid_t child = fork();
    if (child < 0)
        return 0;
    if (child == 0) {
        execl(SESSION_VERIFIER, SESSION_VERIFIER, "verify-ppp", token, (char *)NULL);
        _exit(127);
    }
    int status;
    pid_t result;
    do {
        result = waitpid(child, &status, 0);
    } while (result < 0 && errno == EINTR);
    return result == child && WIFEXITED(status) && WEXITSTATUS(status) == 0;
}

int main(int argc, char **argv)
{
    const char digits[] = "0123456789";
    if (argc != 2 || strncmp(argv[1], "p-", 2) || strlen(argv[1]) > 34)
        return 2;
    const char *id = argv[1] + 2;
    size_t n = strspn(id, digits);
    if (!n || id[0] == '0' || id[n] != '-' || !id[n + 1] ||
        id[n + 1 + strspn(id + n + 1, digits)] != 0)
        return 2;
    errno = 0;
    long pid = strtol(id, NULL, 10);
    if (errno || pid <= 1 || pid > INT_MAX)
        return 2;

    /*
     * Older kernels may return ENOSYS. Fail safely instead of falling
     * back to kill(pid), which could signal a recycled PID.
     */
    int fd = syscall(__NR_pidfd_open, (pid_t)pid, 0);
    if (fd < 0)
        return 1;
    alarm(12);
    int ok = verify(argv[1]) &&
             syscall(__NR_pidfd_send_signal, fd, SIGTERM, NULL, 0) == 0;
    close(fd);
    return ok ? 0 : 1;
}
