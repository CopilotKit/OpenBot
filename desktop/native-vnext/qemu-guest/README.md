# OpenBot Desktop guest network policy

Run `ruby build.rb <new-output-directory> [recorder-loopback-port ...]` to create a guest filesystem overlay for native Self-Contained mode. The build uses LLVM 23.1.7 and records the stock Computer and asset SHA-256 digests. `OPENBOT_BPF_CLANG` can select an installation of that exact LLVM version.

Install the overlay before starting the Computer. Keep `openbot-managed-computer.service` pointed at the stock executable in `/opt/openbot-managed-stock`. Its policy drop-in verifies those executable bytes and attaches all the cgroup hooks before the executable starts. Each systemd invocation gets fresh pinned maps. Service shutdown detaches and removes only that invocation's pins.

The private carrier uses the NIC with MAC address `52:54:00:51:13:fa`. The separate uplink service installs the firewall before bringing the NIC up. Its private route table requires the socket mark, and the firewall also requires the socket to belong to the dedicated Computer slice. The stock filter uses its usual direct-mode authorization and numeric connections. The resolver file directs its conventional DNS client over TCP to the owned carrier gateway at `192.0.2.1`. The carrier must provide this DNS endpoint and preserve the original numeric address and TCP connection outcome. The guest policy starts the uplink unit before the stock service and requires the private readiness device.

The boot supervisor owns the host side of the `openbot-vnext.ready` virtio-serial channel. After the stock health route answers, the guest reporter opens the privileged device and requests a challenge. The host verifies the QEMU peer and sends a fresh 64-character lowercase hexadecimal launch nonce. The guest reads one bounded line, then emits the nonce, active systemd invocation and main PID, attached kernel hooks, stable owner identity, and the socket-cookie-backed loopback ports. The host must verify the live proof before admitting carrier traffic. Missing, invalid, or stale readiness leaves the carrier closed.

Guest-only Recorder ports are explicit build inputs. The guest admits a Recorder port only when a socket owned by the registered stock process actually binds it on loopback.

Workload-created guest services remain reachable on their live loopback ports while their registered sockets are open. The stock API and boot reporter retain their separate controls.

## Guest data disk

Build the thin native guest overlay with `ruby build.rb <new-output-directory> --split-data [recorder-loopback-port ...]`. This mode installs a separate data service and records `guestDataLayout` version `1` in the guest asset manifest. Without the flag the bundled pilot overlay stays the same.

Attach one private data QCOW2 as a virtio block device. Set its serial to `openbot-data-v1` for an existing disk or `openbot-init-v1` only for a newly allocated, blank disk. The guest verifies the serial on an actual block device. It initializes a blank disk as ext4, mounts it, and records the layout version after preparing its two durable trees. Subsequent boots require that layout marker and both directories. Duplicate identities, a missing disk, and unrecognized layouts stop the Computer before it can report healthy.

The data service binds `workspace` and `profiles` into the stock Computer's `/workspace` and `/profiles`. Fresh directories inherit the original stock directories' owners and modes. The managed Computer still uses its own per-generation root overlay, the same policy and readiness sequence, and the same stock Browser and Terminal routes. Start the guest with `openbot-data-v1` after successful initialization.

One-time adoption attaches an already verified, stopped old overlay as a second virtio disk with serial `openbot-import-v1` and QEMU read-only mode. Use a freshly allocated data disk as its destination. The importer expects ext4 on partition 1 of the approved old disk. It mounts that partition read-only without journal replay, execution, devices, or set-user-ID support. It copies only the managed stock workspace and profile roots, supports directories and single-linked regular files, preserves ownership and permissions, and compares the resulting trees before recording the new layout. A failed import leaves the old disk available for recovery. The host retains responsibility for approving the exact old package and backing chain, discarding failed staged copies, and committing the new selection after readiness.
