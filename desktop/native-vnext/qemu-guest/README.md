# OpenBot Desktop guest network policy

Run `ruby build.rb <new-output-directory> [recorder-loopback-port ...]` to create a guest filesystem overlay for native Self-Contained mode. The build uses LLVM 23.1.7 and records the stock Computer and asset SHA-256 digests. `OPENBOT_BPF_CLANG` can select an installation of that exact LLVM version.

Install the overlay before starting the Computer. Keep `openbot-managed-computer.service` pointed at the stock executable in `/opt/openbot-managed-stock`. Its policy drop-in verifies those executable bytes and attaches all the cgroup hooks before the executable starts. Each systemd invocation gets fresh pinned maps. Service shutdown detaches and removes only that invocation's pins.

The private carrier uses the NIC with MAC address `52:54:00:51:13:fa`. The separate uplink service installs the firewall before bringing the NIC up. Its private route table requires the socket mark, and the firewall also requires the socket to belong to the dedicated Computer slice. The stock filter uses its usual direct-mode authorization and numeric connections. The resolver file directs its conventional DNS client over TCP to the owned carrier gateway at `192.0.2.1`. The carrier must provide this DNS endpoint and preserve the original numeric address and TCP connection outcome. The guest policy starts the uplink unit before the stock service and requires the private readiness device.

The boot supervisor owns the host side of the `openbot-vnext.ready` virtio-serial channel. After the stock health route answers, the guest reporter opens the privileged device and requests a challenge. The host verifies the QEMU peer and sends a fresh 64-character lowercase hexadecimal launch nonce. The guest reads one bounded line, then emits the nonce, active systemd invocation and main PID, attached kernel hooks, stable owner identity, and the socket-cookie-backed loopback ports. The host must verify the live proof before admitting carrier traffic. Missing, invalid, or stale readiness leaves the carrier closed.

Guest-only Recorder ports are explicit build inputs. The guest admits a Recorder port only when a socket owned by the registered stock process actually binds it on loopback.

Workload-created guest services remain reachable on their live loopback ports while their registered sockets are open. The stock API and boot reporter retain their separate controls.
