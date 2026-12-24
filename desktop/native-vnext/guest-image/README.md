# The native Computer's guest image

The native Self-Contained Computer runs in a QEMU guest (`base.qcow2`). This directory builds that
image from scratch, for arm64 (the Mac) and amd64 (Windows). It starts from no earlier image and
downloads no disk. Everything it uses is named here:

- **Ubuntu 24.04 LTS (noble)** from one frozen snapshot of the Ubuntu archive,
  `https://snapshot.ubuntu.com/ubuntu/<snapshot>/`. The snapshot date is in `recipe.json` and
  nowhere else.
- **The archive key**, `keys/ubuntu-archive-2018.gpg`: one key, the Ubuntu Archive Automatic Signing
  Key (2018), fingerprint `F6ECB3762474EDA9D21B7022871920D1991BC93C`. `recipe.json` pins the file's
  sha256 and the fingerprint.
- **The packages**, `recipe.json` `packages`, with no recommends. `packages-arm64.lock` and
  `packages-amd64.lock` list every installed package with its version and the sha256 of its `.deb`.
- **The Computer**, the released OpenBot image named in `recipe.json` `stockComputer`, by digest. Its
  signature is checked with `docs/cosign.pub`, and its `openbot-computer` must have the pinned sha256.
- **The guest layers**, the output of `../qemu-guest/build.rb --split-data`: the guest policy, the
  readiness reporter, the data disk helper, the folder-share agent and their units. Each file is
  checked against that bundle's manifest. `rootfs/` adds the stock Computer's unit, cloud-init's
  settings and the primary network.

## Build

On Ubuntu 24.04 of the same architecture, as root:

```sh
ruby ../qemu-guest/build.rb /tmp/overlay --arch=arm64 --split-data
sudo ruby build-image.rb --arch arm64 --overlay /tmp/overlay --out /tmp/guest --cosign "$(command -v cosign)"
sudo ruby check-image.rb /tmp/guest/guest-arm64.qcow2
```

`build-image.rb` stops when any of these is not true:

1. Each suite's `InRelease` has a good signature from the pinned key, and from no other key.
2. apt trusts only that key (`signed-by`). There is no other source, and nothing is unauthenticated.
3. The installed packages are exactly the lock file.
4. The Computer is the pinned digest and the pinned executable.
5. Every setuid or setgid file is in `setuid-allow.txt`.

The build then cleans the image:

- No password: every `/etc/shadow` entry is `*` or `!`.
- No SSH server, no SSH keys, no `authorized_keys`.
- An empty `/etc/machine-id`.
- No logs, apt lists, caches or cloud-init state.

It applies the layers offline: `systemd-sysusers --root`, `systemctl --root enable`. Nothing ever ran
in the image before its first boot.

The disk is GPT: an EFI system partition with systemd-boot, the kernel and its initrd, then an ext4
root. Every identifier and time comes from `recipe.json` and the snapshot date.

The output directory holds the image and its `SHA256SUMS`. It also holds the receipt
(`guest-<arch>.receipt.json`): what the image was built from, the sha256 of its file manifest
(`manifest-<arch>.tsv`), and the versions of the build tools.

## Checks

- `check-image.rb IMAGE` checks a finished image: no `authorized_keys`, no sshd, no working password,
  no private keys, an empty machine-id, no logs, no cloud-init leftovers, only allowed setuid files,
  and the network limits and in-guest seal all present.
- `compare-images.rb OLD NEW` lists what differs between two images: the OpenBot layers, enabled
  units, accounts and packages.
- `check-release-pin.rb --branch-kind main|release [RECEIPT]` fails unless the Computer is the
  published vX.Y.Z release the recipe names, at the commit and digest the recipe pins. With `main`,
  `backend-images.env` names `main` or that release, and the release is not older than the latest
  published one. With `release`, or no kind, `backend-images.env` names the release's own vX.Y.Z,
  and the recipe's release is not newer than it. `check-release-pin.test.rb` covers both.

## Release

`.github/workflows/guest-image.yml` builds both images from main, in the protected `guest-image`
environment, so a second person approves each build. It fails when the snapshot is more than 30 days
old, or when the Computer is not the release the recipe names. `pinned.json` pins the sha256 of the
image to ship and the Computer release it was built from. `native-part-publish.yml` publishes a guest
only from a successful run of that workflow (`guest_run_id`). The image, its receipt and `pinned.json`
must agree. A Desktop release's gate (`desktop/scripts/check-native-parts-release.rb`) refuses a channel
guest that `pinned.json` does not pin, or one whose Computer is not the release `recipe.json` names.

Release vN's GitHub release is published only after its signed Desktop (`publish-release.yml`), so
vN's Desktop ships a guest built from an earlier published release. In order:

1. On main, pin the latest published release in `recipe.json` `stockComputer` (version, commit,
   index and per-architecture digests, `openbot-computer` sha256) and the same sha256 in
   `../qemu-guest/build.rb`.
2. Run `guest-image.yml` on main. Its check refuses a Computer older than the latest published release.
3. Copy each receipt's `sha256`, `manifestSha256` and `stockComputer.release` into `pinned.json`.
4. Publish the guest with `native-part-publish.yml` from that run.
5. Cut release vN from main, so its branch carries that recipe and `pinned.json`. The release PR
   pins vN in `backend-images.env`.
6. The signing workflows check the recipe's release (published, no newer than vN) and the channel's
   guest against `pinned.json`, then build and sign vN's Desktop; the signing run publishes vN.
7. After vN is published, repeat from step 1 with vN for the next release.

With every release, raise `minimum_runtime_sequence` and `minimum_guest_sequence` in
`desktop/src-tauri/native-parts-policy.stable.json` and `native-parts-policy.windows.stable.json` to
the sequences that release publishes.

## Reproducibility

Two builds from the same inputs install the same packages and give the same file manifest. Each
output records its own digest. Where two builds are not bit-identical, the receipt shows it:

- The guest layers include compiled BPF and helpers. Their bytes depend on the LLVM build that made
  them, so a Mac build and a Linux build of the layers differ.
- The initrd is made by `update-initramfs` inside the build, and the qcow2 holds compressed
  clusters. Both are compared by sha256 in the receipt.
