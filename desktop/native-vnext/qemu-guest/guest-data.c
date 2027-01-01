/* Prepare the private data disk before the managed Computer chroot starts.
 * The native launcher owns the attached disks and supplies their fixed virtio serials.
 */
typedef unsigned long size_t;
typedef unsigned int u32;
typedef unsigned short u16;
typedef unsigned long long u64;

#if defined(__aarch64__)
enum { O_DIRECTORY = 0x4000, O_NOFOLLOW = 0x8000 };

enum {
    SYS_READ = 63, SYS_WRITE = 64, SYS_CLOSE = 57, SYS_IOCTL = 29, SYS_DUP3 = 24,
    SYS_MOUNT = 40, SYS_UMOUNT2 = 39, SYS_GETDENTS64 = 61, SYS_OPENAT = 56, SYS_MKDIRAT = 34,
    SYS_FCHMOD = 52, SYS_FCHOWN = 55, SYS_FSYNC = 82, SYS_SYNCFS = 267, SYS_STATX = 291,
    SYS_CLONE = 220, SYS_EXECVE = 221, SYS_WAIT4 = 260, SYS_EXIT = 93, SYS_PREAD64 = 67,
};

static long linux_call(long number, long first, long second, long third, long fourth, long fifth)
{
    register long x0 __asm__("x0") = first;
    register long x1 __asm__("x1") = second;
    register long x2 __asm__("x2") = third;
    register long x3 __asm__("x3") = fourth;
    register long x4 __asm__("x4") = fifth;
    register long x5 __asm__("x5") = 0;
    register long x8 __asm__("x8") = number;

    __asm__ volatile("svc #0" : "+r"(x0) : "r"(x1), "r"(x2), "r"(x3), "r"(x4), "r"(x5), "r"(x8) : "memory", "cc");
    return x0;
}
#elif defined(__x86_64__)
enum { O_DIRECTORY = 0x10000, O_NOFOLLOW = 0x20000 };

enum {
    SYS_READ = 0, SYS_WRITE = 1, SYS_CLOSE = 3, SYS_IOCTL = 16, SYS_DUP3 = 292,
    SYS_MOUNT = 165, SYS_UMOUNT2 = 166, SYS_GETDENTS64 = 217, SYS_OPENAT = 257, SYS_MKDIRAT = 258,
    SYS_FCHMOD = 91, SYS_FCHOWN = 93, SYS_FSYNC = 74, SYS_SYNCFS = 306, SYS_STATX = 332,
    SYS_CLONE = 56, SYS_EXECVE = 59, SYS_WAIT4 = 61, SYS_EXIT = 60, SYS_PREAD64 = 17,
};

static long linux_call(long number, long first, long second, long third, long fourth, long fifth)
{
    register long r10 __asm__("r10") = fourth;
    register long r8 __asm__("r8") = fifth;
    register long r9 __asm__("r9") = 0;
    long result;

    __asm__ volatile("syscall" : "=a"(result) : "a"(number), "D"(first), "S"(second), "d"(third),
                         "r"(r10), "r"(r8), "r"(r9) : "rcx", "r11", "memory", "cc");
    return result;
}
#else
#error Unsupported guest architecture
#endif

enum {
    AT_FDCWD = -100, AT_EMPTY_PATH = 0x1000, STATX_TYPE = 1, STATX_MODE = 2,
    STATX_UID = 8, STATX_GID = 16, STATX_NLINK = 4, STATX_BASIC_STATS = 0x7ff,
    O_CLOEXEC = 02000000,
    O_WRONLY = 1, O_CREAT = 0100, O_EXCL = 0200,
    S_IFMT = 0170000, S_IFDIR = 0040000, S_IFREG = 0100000, S_IFBLK = 0060000,
    MS_RDONLY = 1, MS_NOSUID = 2, MS_NODEV = 4, MS_NOEXEC = 8,
    EINTR = 4, SIGCHLD = 17,
};

/* Only the stable prefix of statx is used. Leave its remaining ABI bytes available. */
struct file_status {
    u32 mask;
    u32 block_size;
    u64 attributes;
    u32 links;
    u32 uid;
    u32 gid;
    u16 mode;
    u16 reserved;
    u64 inode;
    unsigned char tail[216];
};

_Static_assert(sizeof(struct file_status) == 256, "Linux statx status size");

struct directory_entry {
    u64 inode;
    u64 offset;
    u16 length;
    unsigned char type;
    char name[];
};

struct disk_set {
    char data[32];
    char import[32];
    int initialize;
};

static const char data_mount[] = "/run/openbot-vnext-guest-data/data";
static const char import_mount[] = "/run/openbot-vnext-guest-data/import";
static const char layout_file[] = ".openbot-layout";
static const char layout_value[] = "openbot-guest-data-v1\n";
static const char stock_workspace[] = "/opt/openbot-managed-stock/workspace";
static const char stock_profiles[] = "/opt/openbot-managed-stock/profiles";
static const char import_workspace[] = "/run/openbot-vnext-guest-data/import/opt/openbot-managed-stock/workspace";
static const char import_profiles[] = "/run/openbot-vnext-guest-data/import/opt/openbot-managed-stock/profiles";
static const char data_workspace[] = "/run/openbot-vnext-guest-data/data/workspace";
static const char data_profiles[] = "/run/openbot-vnext-guest-data/data/profiles";

static size_t length(const char *text)
{
    size_t result = 0;
    while (text[result])
        result++;
    return result;
}

static int equals(const char *left, const char *right)
{
    while (*left && *left == *right) {
        left++;
        right++;
    }
    return *left == *right;
}

static void copy_string(char *target, const char *source)
{
    while ((*target++ = *source++)) {}
}

static long open_file(long parent, const char *name, long flags, long mode)
{
    return linux_call(SYS_OPENAT, parent, (long)name, flags | O_CLOEXEC, mode, 0);
}

static void close_file(long fd)
{
    if (fd >= 0)
        linux_call(SYS_CLOSE, fd, 0, 0, 0, 0);
}

static int status(long fd, struct file_status *result)
{
    const long required = STATX_TYPE | STATX_MODE | STATX_UID | STATX_GID | STATX_NLINK;
    return fd >= 0 && linux_call(SYS_STATX, fd, (long)"", AT_EMPTY_PATH, STATX_BASIC_STATS, (long)result) == 0 &&
           (result->mask & required) == required;
}

static void __attribute__((noreturn)) quit(int code)
{
    linux_call(SYS_EXIT, code, 0, 0, 0, 0);
    __builtin_unreachable();
}

static void refuse(const char *reason)
{
    linux_call(SYS_WRITE, 2, (long)reason, length(reason), 0, 0);
    linux_call(SYS_WRITE, 2, (long)"\n", 1, 0, 0);
}

static int run(const char *const argv[])
{
    static const char *const environment[] = { "PATH=/usr/sbin:/usr/bin", "LANG=C", 0 };
    long child = linux_call(SYS_CLONE, SIGCHLD, 0, 0, 0, 0);
    if (child == 0) {
        long sink = open_file(AT_FDCWD, "/dev/null", O_WRONLY | O_NOFOLLOW, 0);
        if (sink < 3 || linux_call(SYS_DUP3, sink, 1, 0, 0, 0) < 0 ||
            linux_call(SYS_DUP3, sink, 2, 0, 0, 0) < 0)
            quit(1);
        close_file(sink);
        linux_call(SYS_EXECVE, (long)argv[0], (long)argv, (long)environment, 0, 0);
        quit(1);
    }
    if (child < 0)
        return 0;
    int result;
    long waited;
    do {
        waited = linux_call(SYS_WAIT4, child, (long)&result, 0, 0, 0);
    } while (waited == -EINTR);
    return waited == child && result == 0;
}

static int virtio_name(const char *name)
{
    if (name[0] != 'v' || name[1] != 'd' || !name[2] || length(name) > 8)
        return 0;
    for (size_t i = 2; name[i]; i++)
        if (name[i] < 'a' || name[i] > 'z')
            return 0;
    return 1;
}

static int register_disk(long parent, const char *name, struct disk_set *disks)
{
    char serial[32];
    long block = open_file(parent, name, O_DIRECTORY, 0);
    if (block < 0)
        return 1;
    long descriptor = open_file(block, "serial", O_NOFOLLOW, 0);
    long count = descriptor >= 0 ? linux_call(SYS_READ, descriptor, (long)serial, sizeof(serial) - 1, 0, 0) : -1;
    close_file(descriptor);
    close_file(block);
    if (count < 1)
        return 1;
    /* virtio-blk reports a bare serial on some guest kernels. */
    if (serial[count - 1] == '\n')
        count--;
    serial[count] = 0;
    if (length(serial) != (size_t)count)
        return 1;
    char *target;
    if (equals(serial, "openbot-data-v1") || equals(serial, "openbot-init-v1")) {
        target = disks->data;
        disks->initialize = equals(serial, "openbot-init-v1");
    } else if (equals(serial, "openbot-import-v1")) {
        target = disks->import;
    } else {
        return 1;
    }
    if (*target)
        return 0;
    copy_string(target, "/dev/");
    copy_string(target + 5, name);
    return 1;
}

static int find_disks(struct disk_set *disks)
{
    union { u64 alignment; char bytes[4096]; } buffer;
    long directory = open_file(AT_FDCWD, "/sys/class/block", O_DIRECTORY, 0);
    if (directory < 0)
        return 0;
    for (;;) {
        long used = linux_call(SYS_GETDENTS64, directory, (long)buffer.bytes, sizeof(buffer.bytes), 0, 0);
        if (used <= 0) {
            close_file(directory);
            return used == 0;
        }
        for (long offset = 0; offset < used;) {
            struct directory_entry *entry = (void *)(buffer.bytes + offset);
            if (entry->length < 20 || entry->length > used - offset ||
                (virtio_name(entry->name) && !register_disk(directory, entry->name, disks))) {
                close_file(directory);
                return 0;
            }
            offset += entry->length;
        }
    }
}

static int block_device(const char *path, int require_read_only)
{
    struct file_status metadata;
    int read_only;
    long disk = open_file(AT_FDCWD, path, O_NOFOLLOW, 0);
    int valid = status(disk, &metadata) && (metadata.mode & S_IFMT) == S_IFBLK &&
                linux_call(SYS_IOCTL, disk, 0x125e, (long)&read_only, 0, 0) == 0 && read_only == require_read_only;
    close_file(disk);
    return valid;
}

enum { BLANK_EDGE = 1024 * 1024 };

/* Whether [offset, offset + count) of the disk reads back as all zero bytes. */
static int zero_range(long disk, u64 offset, u64 count)
{
    static unsigned char bytes[BLANK_EDGE];
    while (count > 0) {
        long want = count < sizeof(bytes) ? (long)count : (long)sizeof(bytes);
        long got = linux_call(SYS_PREAD64, disk, (long)bytes, want, (long)offset, 0);
        if (got == -EINTR)
            continue;
        if (got < 1 || got > want)
            return 0;
        for (long index = 0; index < got; index++) {
            if (bytes[index] != 0)
                return 0;
        }
        offset += (u64)got;
        count -= (u64)got;
    }
    return 1;
}

static int initialize_disk(const char *path)
{
    /* Never format a disk carrying an existing filesystem or any other data. Every partition table
       and filesystem signature mkfs or blkid would see lives in the first MiB (MBR, GPT, the ext2/3/4,
       XFS and Btrfs superblocks), and the GPT backup in the last, so those two MiBs decide. Reading
       all of a 16 GiB disk byte by byte outran the unit's start timeout on a slow virtual CPU, and
       the host only ever sends the initialization serial with a disk it has just created empty. */
    long disk = open_file(AT_FDCWD, path, O_NOFOLLOW, 0);
    if (disk < 0)
        return 0;
    u64 size;
    const long get_size_in_bytes = 0x80081272;
    int blank = linux_call(SYS_IOCTL, disk, get_size_in_bytes, (long)&size, 0, 0) == 0 && size > 0;
    if (blank && size <= 2 * (u64)BLANK_EDGE) {
        blank = zero_range(disk, 0, size);
    } else if (blank) {
        blank = zero_range(disk, 0, BLANK_EDGE) && zero_range(disk, size - BLANK_EDGE, BLANK_EDGE);
    }
    close_file(disk);
    const char *const format[] = { "/usr/sbin/mkfs.ext4", "-q", "-F", "-L", "openbot-data-v1", path, 0 };
    return blank && run(format);
}

static int open_root(long parent, const char *name, struct file_status *metadata)
{
    long root = open_file(parent, name, O_DIRECTORY | O_NOFOLLOW, 0);
    if (!status(root, metadata) || (metadata->mode & S_IFMT) != S_IFDIR) {
        close_file(root);
        return -1;
    }
    return (int)root;
}

static int setup_root(long volume, const char *name, const char *stock)
{
    struct file_status source;
    int stock_root = open_root(AT_FDCWD, stock, &source);
    close_file(stock_root);
    if (stock_root < 0 || linux_call(SYS_MKDIRAT, volume, (long)name, 0700, 0, 0) != 0)
        return 0;
    struct file_status fresh;
    int root = open_root(volume, name, &fresh);
    int valid = root >= 0 && linux_call(SYS_FCHOWN, root, source.uid, source.gid, 0, 0) == 0 &&
                linux_call(SYS_FCHMOD, root, source.mode & 07777, 0, 0, 0) == 0;
    close_file(root);
    return valid;
}

static int checked_roots(long volume)
{
    struct file_status workspace;
    struct file_status profiles;
    int workspace_dir = open_root(volume, "workspace", &workspace);
    int profiles_dir = open_root(volume, "profiles", &profiles);
    close_file(workspace_dir);
    close_file(profiles_dir);
    return workspace_dir >= 0 && profiles_dir >= 0;
}

static int safe_import_roots(void)
{
    struct file_status metadata;
    int mount = open_root(AT_FDCWD, import_mount, &metadata);
    int opt = mount >= 0 ? open_root(mount, "opt", &metadata) : -1;
    int stock = opt >= 0 ? open_root(opt, "openbot-managed-stock", &metadata) : -1;
    int valid = stock >= 0 && checked_roots(stock);
    close_file(stock);
    close_file(opt);
    close_file(mount);
    return valid;
}

static int write_layout(long volume)
{
    long fd = open_file(volume, layout_file, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0400);
    int valid = fd >= 0 &&
                linux_call(SYS_WRITE, fd, (long)layout_value, sizeof(layout_value) - 1, 0, 0) == (long)sizeof(layout_value) - 1 &&
                linux_call(SYS_FSYNC, fd, 0, 0, 0, 0) == 0;
    close_file(fd);
    return valid && linux_call(SYS_SYNCFS, volume, 0, 0, 0, 0) == 0;
}

static int read_layout(long volume)
{
    char value[sizeof(layout_value) + 1];
    struct file_status metadata;
    long fd = open_file(volume, layout_file, O_NOFOLLOW, 0);
    int valid = status(fd, &metadata) && (metadata.mode & S_IFMT) == S_IFREG && metadata.uid == 0 &&
                metadata.links == 1 && (metadata.mode & 0777) == 0400 &&
                linux_call(SYS_READ, fd, (long)value, sizeof(value), 0, 0) == (long)sizeof(layout_value) - 1;
    close_file(fd);
    if (!valid)
        return 0;
    value[sizeof(layout_value) - 1] = 0;
    return equals(value, layout_value);
}

static int import_roots(const char *disk)
{
    char root_partition[32];
    copy_string(root_partition, disk);
    copy_string(root_partition + length(disk), "1");
    if (!block_device(disk, 1) || !block_device(root_partition, 1) ||
        linux_call(SYS_MOUNT, (long)root_partition, (long)import_mount, (long)"ext4",
                   MS_RDONLY | MS_NODEV | MS_NOSUID | MS_NOEXEC, (long)"noload") != 0)
        return 0;

    /* App-generated or older data can contain links. Refuse the whole import if either root holds anything
       other than directories and single-linked regular files. Static tables keep the compiler from emitting
       a memcpy call, which this freestanding helper does not link. */
    static const char *const safe[] = {
        "/usr/bin/find", "-P", import_workspace, import_profiles, "-xdev", "(", "!", "-type", "d", "!", "-type", "f",
        "-o", "-type", "f", "-links", "+1", ")", "-exec", "/usr/bin/false", "{}", "+", 0
    };
    static const char *const copy[] = {
        "/usr/bin/cp", "--recursive", "--no-dereference", "--one-file-system", "--preserve=mode,ownership,timestamps",
        "--", import_workspace, import_profiles, data_mount, 0
    };
    static const char *const workspace_ok[] = {
        "/usr/bin/diff", "--recursive", "--brief", "--no-dereference", "--", import_workspace, data_workspace, 0
    };
    static const char *const profiles_ok[] = {
        "/usr/bin/diff", "--recursive", "--brief", "--no-dereference", "--", import_profiles, data_profiles, 0
    };
    int imported = safe_import_roots() && run(safe) && run(copy) && run(workspace_ok) && run(profiles_ok);
    return linux_call(SYS_UMOUNT2, (long)import_mount, 0, 0, 0, 0) == 0 && imported;
}

#if defined(__x86_64__)
__attribute__((force_align_arg_pointer))
#endif
void _start(void)
{
    struct disk_set disks;
    disks.data[0] = 0;
    disks.import[0] = 0;
    disks.initialize = 0;
    if (!find_disks(&disks) || !*disks.data || (*disks.import && !disks.initialize) || !block_device(disks.data, 0)) {
        refuse("OpenBot guest data disk identity is missing, duplicate, or invalid.");
        quit(1);
    }
    if ((disks.initialize && !initialize_disk(disks.data)) ||
        linux_call(SYS_MOUNT, (long)disks.data, (long)data_mount, (long)"ext4", MS_NODEV | MS_NOSUID, (long)"errors=remount-ro") != 0) {
        refuse("OpenBot guest data disk could not be prepared or mounted.");
        quit(1);
    }
    struct file_status metadata;
    int volume = open_root(AT_FDCWD, data_mount, &metadata);
    int ready = volume >= 0 && metadata.uid == 0 && !(metadata.mode & 0022);
    if (ready && disks.initialize) {
        ready = *disks.import ? import_roots(disks.import) :
                setup_root(volume, "workspace", stock_workspace) && setup_root(volume, "profiles", stock_profiles);
        ready = ready && checked_roots(volume) && write_layout(volume);
    } else if (ready) {
        ready = read_layout(volume) && checked_roots(volume);
    }
    close_file(volume);
    if (!ready) {
        linux_call(SYS_UMOUNT2, (long)data_mount, 0, 0, 0, 0);
        refuse("OpenBot guest data disk layout or supported state is invalid.");
    }
    quit(ready ? 0 : 1);
}
