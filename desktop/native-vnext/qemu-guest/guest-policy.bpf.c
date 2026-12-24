/* OpenBot Desktop's native Self-Contained Computer uses a private guest uplink.
 * The stock executable keeps its network policy and DNS pinning. This program
 * confines its children to live loopback listeners in the stock workload.
 */
#define SEC(name) __attribute__((section(name), used))
#define INLINE __attribute__((always_inline)) inline
#define BTF_INT(name, value) int (*name)[value]
#define BTF_TYPE(name, value) value *name

typedef unsigned int u32;
typedef unsigned long long u64;

struct sock_addr {
    u32 user_family;
    u32 user_ip4;
    u32 user_ip6[4];
    u32 user_port;
    u32 family;
    u32 type;
    u32 protocol;
};

struct sock {
    u32 bound_dev_if;
    u32 family;
    u32 type;
    u32 protocol;
    u32 mark;
    u32 priority;
    u32 src_ip4;
    u32 src_ip6[4];
    u32 src_port;
};

struct task_struct {
    struct task_struct *group_leader;
    u64 start_boottime;
} __attribute__((preserve_access_index));

struct process {
    u32 tgid;
    u32 endpoint;
    u64 started;
};

struct {
    BTF_INT(type, 1);
    BTF_INT(max_entries, 1);
    BTF_TYPE(key, u32);
    BTF_TYPE(value, struct process);
} openbot_owner SEC(".maps");

struct binding_record {
    struct process owner;
    u32 workload;
};

struct {
    BTF_INT(type, 1);
    BTF_INT(max_entries, 288);
    BTF_TYPE(key, u64);
    BTF_TYPE(value, struct binding_record);
} openbot_binding SEC(".maps");

struct {
    BTF_INT(type, 1);
    BTF_INT(max_entries, 32);
    BTF_TYPE(key, struct process);
    BTF_TYPE(value, u64);
} openbot_listen SEC(".maps");

/* The kernel retires the tag with its socket, independently of reuse-port peers. */
struct {
    BTF_INT(type, 24);
    BTF_INT(map_flags, 1);
    BTF_TYPE(key, int);
    BTF_TYPE(value, u32);
} openbot_local SEC(".maps");

/* Populated with exactly the install's explicitly owned Recorder relay ports. */
struct {
    BTF_INT(type, 1);
    BTF_INT(max_entries, 8);
    BTF_TYPE(key, u32);
    BTF_TYPE(value, u32);
} openbot_rec SEC(".maps");

static void *(*map_lookup)(void *, const void *) = (void *)1;
static long (*map_update)(void *, const void *, const void *, u64) = (void *)2;
static long (*map_delete)(void *, const void *) = (void *)3;
static u64 (*task_id)(void) = (void *)14;
static u64 (*socket_cookie)(void *) = (void *)46;
static long (*socket_set_option)(void *, int, int, void *, int) = (void *)49;
static struct sock *(*lookup_tcp)(void *, const void *, u32, u64, u64) = (void *)84;
static long (*release_socket)(struct sock *) = (void *)86;
static void *(*socket_storage)(void *, struct sock *, const void *, u64) = (void *)107;
static struct task_struct *(*task_btf)(void) = (void *)158;

static const u32 uplink_mark = 0x4f42;
static const u32 ipv6_endpoint = 1U << 16;
static const u32 loopback_ip = __builtin_bswap32(0x7f000001U);
static const u32 recorder_ip = __builtin_bswap32(0x0a000264U);
static const u32 recorder_network_port = __builtin_bswap16(17648);

static INLINE struct process current_process(void)
{
    struct task_struct *task = task_btf();
    return (struct process) {
        .tgid = task_id() >> 32,
        .started = task->group_leader->start_boottime,
    };
}

static INLINE int active_owner(const struct process *candidate)
{
    const u32 key = 0;
    const struct process *active = map_lookup(&openbot_owner, &key);

    return active && active->tgid == candidate->tgid && active->started == candidate->started;
}

static INLINE int register_owner(void)
{
    const u32 key = 0;
    const struct process candidate = current_process();

    map_update(&openbot_owner, &key, &candidate, 1);
    return active_owner(&candidate);
}

static INLINE int is_loopback6(const u32 address[4])
{
    return address[0] == 0 && address[1] == 0 && address[2] == 0 &&
        address[3] == __builtin_bswap32(1);
}

static INLINE int is_recorder_port(u32 network_port)
{
    const u32 port = __builtin_bswap16((unsigned short)network_port);

    return map_lookup(&openbot_rec, &port) != (void *)0;
}

static INLINE int ipv4_loopback(u32 address)
{
    return (__builtin_bswap32(address) >> 24) == 127;
}

static INLINE int build_binding(struct sock_addr *address, int stock_bind, int workload_bind)
{
    const u32 key = 0;
    const struct process candidate = current_process();
    const struct process *active = map_lookup(&openbot_owner, &key);
    const int workload = active &&
        (active->tgid != candidate.tgid || active->started != candidate.started);

    if (workload && is_recorder_port(address->user_port))
        return 0;
    if ((workload && workload_bind) || (!workload && stock_bind)) {
        const u64 cookie = socket_cookie(address);
        const struct binding_record record = {
            .owner = candidate,
            .workload = workload,
        };

        if (cookie)
            map_update(&openbot_binding, &cookie, &record, 1);
    }
    return 1;
}

SEC("cgroup/bind4")
int bind4(struct sock_addr *address)
{
    if (address->protocol != 6)
        return 1;
    if (address->user_port == __builtin_bswap16(4100))
        return register_owner();
    return build_binding(address,
        address->user_ip4 == loopback_ip &&
            (address->user_port == 0 || is_recorder_port(address->user_port)),
        address->user_ip4 == 0 || ipv4_loopback(address->user_ip4));
}

SEC("cgroup/bind6")
int bind6(struct sock_addr *address)
{
    if (address->protocol != 6)
        return 1;
    if (address->user_port == __builtin_bswap16(4100))
        return register_owner();

    const int loopback = is_loopback6(address->user_ip6);
    const int wildcard = address->user_ip6[0] == 0 && address->user_ip6[1] == 0 &&
        address->user_ip6[2] == 0 && address->user_ip6[3] == 0;

    return build_binding(address, loopback && is_recorder_port(address->user_port), loopback || wildcard);
}

static INLINE void register_listener(struct sock *socket, u32 family)
{
    const u64 cookie = socket_cookie(socket);
    const struct binding_record *before = map_lookup(&openbot_binding, &cookie);

    if (before && socket->src_port != 0) {
        struct binding_record registered = *before;
        const u32 endpoint = family | socket->src_port;

        if (registered.workload) {
            const u32 owned = 1;

            socket_storage(&openbot_local, socket, &owned, 1);
            map_delete(&openbot_binding, &cookie);
        } else {
            registered.owner.endpoint = endpoint;
            map_update(&openbot_listen, &registered.owner, &cookie, 1);
            map_update(&openbot_binding, &cookie, &registered, 0);
        }
    }
}

SEC("cgroup/post_bind4")
int postbind4(struct sock *socket)
{
    register_listener(socket, 0);
    return 1;
}

SEC("cgroup/post_bind6")
int postbind6(struct sock *socket)
{
    register_listener(socket, ipv6_endpoint);
    return 1;
}

SEC("cgroup/sock_release")
int sockrelease(struct sock *socket)
{
    const u64 cookie = socket_cookie(socket);
    const struct binding_record *registered = map_lookup(&openbot_binding, &cookie);

    if (registered && registered->owner.endpoint) {
        const u64 *active = map_lookup(&openbot_listen, &registered->owner);

        if (active && *active == cookie)
            map_delete(&openbot_listen, &registered->owner);
    }
    map_delete(&openbot_binding, &cookie);
    return 1;
}

static INLINE int owned_workload_socket(struct sock *socket)
{
    if (!socket)
        return 0;

    const int owned = socket_storage(&openbot_local, socket, (void *)0, 0) != (void *)0;

    release_socket(socket);
    return owned;
}

/* Use the kernel's actual listener lookup. Its IPv4 lookup rejects IPv6-only
 * sockets, and each reuse-port peer retains its own socket storage.
 */
static INLINE int workload_loopback4(struct sock_addr *address)
{
    const struct {
        u32 source_ip;
        u32 destination_ip;
        unsigned short source_port;
        unsigned short destination_port;
    } tuple = {
        .source_ip = loopback_ip,
        .destination_ip = address->user_ip4,
        .destination_port = address->user_port,
    };

    return owned_workload_socket(lookup_tcp(address, &tuple, sizeof(tuple), (u64)-1, 0));
}

static INLINE int workload_loopback6(struct sock_addr *address)
{
    const struct {
        u32 source_ip[4];
        u32 destination_ip[4];
        unsigned short source_port;
        unsigned short destination_port;
    } tuple = {
        .source_ip = { 0, 0, 0, __builtin_bswap32(1) },
        .destination_ip = { 0, 0, 0, __builtin_bswap32(1) },
        .destination_port = address->user_port,
    };

    return owned_workload_socket(lookup_tcp(address, &tuple, sizeof(tuple), (u64)-1, 0));
}

static INLINE int owned_loopback_listener(u32 network_port, u32 family)
{
    const u32 key = 0;
    const struct process *current_owner = map_lookup(&openbot_owner, &key);

    if (current_owner) {
        struct process listener = *current_owner;

        listener.endpoint = family | __builtin_bswap16((unsigned short)network_port);
        return map_lookup(&openbot_listen, &listener) != (void *)0;
    }
    return 0;
}

static INLINE int route_owned_connection(struct sock_addr *address, u32 mark)
{
    const struct process candidate = current_process();

    const int socket_level = 1;
    const int socket_mark = 36;

    return active_owner(&candidate) &&
        socket_set_option(address, socket_level, socket_mark, &mark, sizeof(mark)) == 0;
}

/* A Bot's UDP and ICMP, as its shell has them in Regular's computer container. They leave
 * through the private uplink, which the firewall's route chain chooses and the carrier
 * holds to the same address floor as TCP; on loopback they stay in the guest.
 */
static INLINE int datagram(u32 protocol)
{
    return protocol == 17 || protocol == 1 || protocol == 58;
}

SEC("cgroup/connect4")
int connect4(struct sock_addr *address)
{
    if (datagram(address->protocol))
        return 1;
    if (address->protocol != 6)
        return 0;
    if (ipv4_loopback(address->user_ip4))
        return (address->user_ip4 == loopback_ip && owned_loopback_listener(address->user_port, 0)) ||
            workload_loopback4(address);
    /* The explicit Recorder relay is forwarded on the restricted first NIC. */
    if (address->user_ip4 == recorder_ip && address->user_port == recorder_network_port)
        return is_recorder_port(address->user_port) && route_owned_connection(address, 0);
    return route_owned_connection(address, uplink_mark);
}

SEC("cgroup/connect6")
int connect6(struct sock_addr *address)
{
    if (datagram(address->protocol))
        return 1;
    if (address->protocol != 6)
        return 0;
    if (is_loopback6(address->user_ip6))
        return owned_loopback_listener(address->user_port, ipv6_endpoint) ||
            workload_loopback6(address);
    /* Native callers use the corresponding address-family hook. */
    if (address->user_ip6[0] == 0 && address->user_ip6[1] == 0 &&
        address->user_ip6[2] == __builtin_bswap32(0xffff))
        return 0;
    return route_owned_connection(address, uplink_mark);
}

/* The chroot resolver still uses TCP to the private DNS service; a Bot's own UDP is sent. */
SEC("cgroup/sendmsg4")
int sendmsg4(struct sock_addr *address)
{
    return 1;
}

SEC("cgroup/sendmsg6")
int sendmsg6(struct sock_addr *address)
{
    return 1;
}

char proof_license[] SEC("license") = "GPL";
