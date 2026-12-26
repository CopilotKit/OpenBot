/* Linux guest entry point. This runs outside the stock chroot and only
 * speaks over the boot supervisor's private virtio-serial port.
 */
typedef unsigned long size_t;

enum {
#if defined(__aarch64__)
    SYS_DUP3 = 24,
    SYS_OPENAT = 56,
    SYS_READ = 63,
    SYS_WRITE = 64,
    SYS_PPOLL = 73,
    SYS_EXIT = 93,
    SYS_CLOCK_GETTIME = 113,
    SYS_CLONE = 220,
    SYS_EXECVE = 221,
    SYS_WAIT4 = 260,
#elif defined(__x86_64__) && defined(__LP64__)
    SYS_READ = 0,
    SYS_WRITE = 1,
    SYS_CLONE = 56,
    SYS_EXECVE = 59,
    SYS_EXIT = 60,
    SYS_WAIT4 = 61,
    SYS_CLOCK_GETTIME = 228,
    SYS_OPENAT = 257,
    SYS_PPOLL = 271,
    SYS_DUP3 = 292,
#else
#error Unsupported Linux guest architecture
#endif
    AT_FDCWD = -100,
    O_RDWR = 2,
    O_CLOEXEC = 02000000,
    EINTR = 4,
    SIGCHLD = 17,
    CLOCK_MONOTONIC = 1,
    POLLIN = 1,
    NONCE_LENGTH = 64,
    CHALLENGE_LIMIT_SECONDS = 8,
};

struct timespec {
    long seconds;
    long nanoseconds;
};

struct pollfd {
    int fd;
    short events;
    short revents;
};

static long linux_call(long number, long first, long second, long third, long fourth, long fifth)
{
#if defined(__aarch64__)
    register long x0 __asm__("x0") = first;
    register long x1 __asm__("x1") = second;
    register long x2 __asm__("x2") = third;
    register long x3 __asm__("x3") = fourth;
    register long x4 __asm__("x4") = fifth;
    register long x5 __asm__("x5") = 0;
    register long x8 __asm__("x8") = number;

    __asm__ volatile("svc #0" : "+r"(x0) : "r"(x1), "r"(x2), "r"(x3), "r"(x4), "r"(x5), "r"(x8) : "memory", "cc");
    return x0;
#elif defined(__x86_64__) && defined(__LP64__)
    register long r10 __asm__("r10") = fourth;
    register long r8 __asm__("r8") = fifth;
    register long r9 __asm__("r9") = 0;

    __asm__ volatile(
        "syscall"
        : "+a"(number)
        : "D"(first), "S"(second), "d"(third), "r"(r10), "r"(r8), "r"(r9)
        : "rcx", "r11", "memory", "cc"
    );
    return number;
#endif
}

static void __attribute__((noreturn)) quit(int status)
{
    linux_call(SYS_EXIT, status, 0, 0, 0, 0);
    __builtin_unreachable();
}

static int send(long port, const char *message, size_t length)
{
    while (length) {
        long written = linux_call(SYS_WRITE, port, (long)message, length, 0, 0);

        if (written == -EINTR)
            continue;
        if (written <= 0)
            return 0;
        message += written;
        length -= written;
    }
    return 1;
}

static int receive_challenge(long port, char nonce[NONCE_LENGTH])
{
    static const char prefix[] = "openbot-guest-challenge/1 ";
    char line[sizeof(prefix) - 1 + NONCE_LENGTH + 1];
    struct timespec deadline;

    if (linux_call(SYS_CLOCK_GETTIME, CLOCK_MONOTONIC, (long)&deadline, 0, 0, 0) != 0)
        return 0;
    deadline.seconds += CHALLENGE_LIMIT_SECONDS;

    for (size_t used = 0; used < sizeof(line);) {
        struct timespec now;
        struct pollfd watch = { .fd = port, .events = POLLIN };

        if (linux_call(SYS_CLOCK_GETTIME, CLOCK_MONOTONIC, (long)&now, 0, 0, 0) != 0)
            return 0;
        struct timespec remaining = {
            .seconds = deadline.seconds - now.seconds,
            .nanoseconds = deadline.nanoseconds - now.nanoseconds,
        };
        if (remaining.nanoseconds < 0) {
            remaining.seconds--;
            remaining.nanoseconds += 1000000000L;
        }
        if (remaining.seconds < 0 || (!remaining.seconds && !remaining.nanoseconds))
            return 0;
        long polled = linux_call(SYS_PPOLL, (long)&watch, 1, (long)&remaining, 0, 0);

        if (polled == -EINTR)
            continue;
        if (polled != 1 || !(watch.revents & POLLIN))
            return 0;

        long received = linux_call(SYS_READ, port, (long)&line[used], 1, 0, 0);

        if (received == -EINTR)
            continue;
        if (received != 1 || (line[used] == '\n') != (used == sizeof(line) - 1))
            return 0;
        used++;
    }

    for (size_t index = 0; index < sizeof(prefix) - 1; index++)
        if (line[index] != prefix[index])
            return 0;

    for (size_t index = 0; index < NONCE_LENGTH; index++) {
        char digit = line[sizeof(prefix) - 1 + index];

        if (!((digit >= '0' && digit <= '9') || (digit >= 'a' && digit <= 'f')))
            return 0;
        nonce[index] = digit;
    }
    return 1;
}

static int report(long output, const char *const arguments[])
{
    static const char *const environment[] = {
        "PATH=/usr/bin:/usr/sbin",
        "LANG=C",
        "SYSTEMD_COLORS=0",
        0,
    };
    long child = linux_call(SYS_CLONE, SIGCHLD, 0, 0, 0, 0);

    if (child == 0) {
        if (linux_call(SYS_DUP3, output, 1, 0, 0, 0) < 0)
            quit(1);
        linux_call(SYS_EXECVE, (long)arguments[0], (long)arguments, (long)environment, 0, 0);
        quit(1);
    }
    if (child < 0)
        return 0;

    int status;
    long waited;
    do {
        waited = linux_call(SYS_WAIT4, child, (long)&status, 0, 0, 0);
    } while (waited == -EINTR);
    return waited == child && status == 0;
}

#if defined(__x86_64__)
/* The kernel enters _start without a C call frame. */
__attribute__((force_align_arg_pointer))
#endif
void __attribute__((noreturn)) _start(void)
{
    static const char device[] = "/dev/virtio-ports/openbot-vnext.ready";
    static const char request[] = "openbot-guest-challenge-request/1\n";
    static const char heading[] = "openbot-guest-policy/1 ";
    static const char newline[] = "\n";
    static const char end[] = "openbot-guest-policy-end\n";
    static const char *const service[] = {
        "/usr/bin/systemctl", "show", "openbot-managed-computer.service",
        "--property=MainPID,InvocationID,ActiveState", 0,
    };
    static const char *const hooks[] = {
        "/usr/sbin/bpftool", "-j", "cgroup", "show", "/sys/fs/cgroup/openbotvnext.slice/openbot-managed-computer.service", 0,
    };
    static const char *const owner[] = {
        "/usr/sbin/bpftool", "-j", "map", "dump", "name", "openbot_owner", 0,
    };
    static const char *const listeners[] = {
        "/usr/sbin/bpftool", "-j", "map", "dump", "name", "openbot_listen", 0,
    };

    char nonce[NONCE_LENGTH];
    long port = linux_call(SYS_OPENAT, AT_FDCWD, (long)device, O_RDWR | O_CLOEXEC, 0, 0);

    if (port < 0 || !send(port, request, sizeof(request) - 1) || !receive_challenge(port, nonce))
        quit(1);
    if (!send(port, heading, sizeof(heading) - 1) || !send(port, nonce, sizeof(nonce)) ||
        !send(port, newline, 1) || !report(port, service) || !report(port, hooks) ||
        !report(port, owner) || !report(port, listeners) || !send(port, end, sizeof(end) - 1))
        quit(1);
    quit(0);
}
