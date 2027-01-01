"""engine-prepare.py's refusals, on real tars: `python3.12 -I engine-prepare-test.py`.

Each test fails without the protection it names: the whole-tar digest and size, `..` and absolute
names, links that lead outside, device files, setuid bits, ownership, the cut-off download, and the
fixed list of environment names (no plan or sign-in credential, no line break in a value).
"""

import hashlib
import importlib.util
import io
import json
import os
import stat
import tarfile
import tempfile
import unittest
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("engine_prepare", os.path.join(HERE, "engine-prepare.py"))
assert spec is not None and spec.loader is not None
engine = importlib.util.module_from_spec(spec)
spec.loader.exec_module(engine)


def tar_bytes(members):
    """A tar of `members`: (TarInfo, bytes or None) pairs, padded as a disk is."""
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w", format=tarfile.PAX_FORMAT) as tar:
        for info, data in members:
            if data is not None:
                info.size = len(data)
                tar.addfile(info, io.BytesIO(data))
            else:
                tar.addfile(info)
    raw = buffer.getvalue()
    return raw + b"\0" * (-len(raw) % 512)


def entry(name, kind=tarfile.REGTYPE, mode=0o644, linkname="", uid=1001):
    info = tarfile.TarInfo(name)
    info.type = kind
    info.mode = mode
    info.linkname = linkname
    info.uid = uid
    info.gid = uid
    return info


class Unpacking(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp()
        self.disk = os.path.join(self.folder, "engine.tar")
        self.root = os.path.join(self.folder, "root")

    def unpack(self, raw, size=None):
        with open(self.disk, "wb") as handle:
            handle.write(raw)
        engine.unpack(self.disk, len(raw) if size is None else size, self.root)

    def test_an_ordinary_image_unpacks_with_its_links(self):
        self.unpack(
            tar_bytes(
                [
                    (entry("usr/", tarfile.DIRTYPE, 0o755), None),
                    (entry("usr/bin/", tarfile.DIRTYPE, 0o755), None),
                    (entry("usr/bin/python3.12", mode=0o755), b"#!"),
                    (entry("usr/bin/python3", tarfile.SYMTYPE, linkname="python3.12"), None),
                    # Absolute links resolve inside the engine's root at run time.
                    (entry("usr/bin/awk", tarfile.SYMTYPE, linkname="/etc/alternatives/awk"), None),
                    (entry("usr/bin/py", tarfile.LNKTYPE, linkname="usr/bin/python3.12"), None),
                ]
            )
        )
        self.assertEqual(os.readlink(os.path.join(self.root, "usr/bin/python3")), "python3.12")
        self.assertTrue(os.path.isdir(os.path.join(self.root, "proc")))

    def test_dot_dot_is_refused(self):
        with self.assertRaises(engine.Refused):
            self.unpack(tar_bytes([(entry("app/../../escape"), b"x")]))

    def test_an_absolute_name_is_refused(self):
        with self.assertRaises(engine.Refused):
            self.unpack(tar_bytes([(entry("/etc/passwd"), b"x")]))

    def test_a_write_through_a_link_that_leads_outside_is_refused(self):
        outside = tempfile.mkdtemp()
        with self.assertRaises(engine.Refused):
            self.unpack(
                tar_bytes(
                    [
                        (entry("etc", tarfile.SYMTYPE, linkname=outside), None),
                        (entry("etc/planted"), b"x"),
                    ]
                )
            )
        self.assertFalse(os.path.exists(os.path.join(outside, "planted")))

    def test_a_hard_link_that_leads_outside_is_refused(self):
        with self.assertRaises(engine.Refused):
            self.unpack(tar_bytes([(entry("app/shadow", tarfile.LNKTYPE, linkname="/etc/shadow"), None)]))

    def test_a_device_file_is_refused(self):
        with self.assertRaises(engine.Refused):
            self.unpack(tar_bytes([(entry("dev/sda", tarfile.BLKTYPE), None)]))

    def test_setuid_and_setgid_bits_and_writable_bits_are_dropped(self):
        self.unpack(tar_bytes([(entry("usr/bin/su", mode=0o6777), b"x")]))
        mode = os.lstat(os.path.join(self.root, "usr/bin/su")).st_mode
        self.assertEqual(mode & (stat.S_ISUID | stat.S_ISGID | stat.S_IWGRP | stat.S_IWOTH), 0)

    def test_the_engine_can_enter_its_root_under_the_root_step_umask(self):
        # The root step runs with UMask=0077, and an image's tar need not list "./" or its parents
        # (Mastra's names app/ but not ./): the engine user still has to reach / and /app.
        previous = os.umask(0o077)
        try:
            self.unpack(tar_bytes([(entry("app/src/main.js"), b"x")]))
        finally:
            os.umask(previous)
        for folder in ("", "app", "app/src", "proc", "tmp", "var", "var/tmp"):
            mode = os.stat(os.path.join(self.root, folder)).st_mode & 0o777
            self.assertEqual(mode, 0o755, f"/{folder} is {oct(mode)}")

    def test_nothing_is_owned_by_anyone_but_root(self):
        captured = []
        keep = engine.member_filter(self.root)
        os.makedirs(self.root)
        captured.append(keep(entry("app/main.py", uid=1001), self.root))
        self.assertEqual((captured[0].uid, captured[0].gid), (0, 0))

    def test_a_cut_off_tar_is_refused(self):
        raw = tar_bytes([(entry("app/main.py"), b"x" * 4096)])
        with open(self.disk, "wb") as handle:
            handle.write(raw[:-1024])
        with self.assertRaises(engine.Refused):
            engine.check_disk(self.disk, hashlib.sha256(raw).hexdigest(), len(raw))

    def test_a_tar_with_another_digest_is_refused(self):
        raw = tar_bytes([(entry("app/main.py"), b"x")])
        with open(self.disk, "wb") as handle:
            handle.write(raw)
        with self.assertRaises(engine.Refused):
            engine.check_disk(self.disk, hashlib.sha256(b"another").hexdigest(), len(raw))


def layers(*members_per_layer):
    """One combined tar as the host writes it: each image layer begins with the layer marker."""
    combined = []
    for members in members_per_layer:
        combined.append((entry(".wh..wh..layer"), b""))
        combined.extend(members)
    return tar_bytes(combined)


class Whiteouts(unittest.TestCase):
    """OCI whiteouts across the layers of one combined tar (image-spec, layer.md)."""

    def setUp(self):
        self.folder = tempfile.mkdtemp()
        self.disk = os.path.join(self.folder, "engine.tar")
        self.root = os.path.join(self.folder, "root")

    def unpack(self, raw):
        with open(self.disk, "wb") as handle:
            handle.write(raw)
        engine.unpack(self.disk, len(raw), self.root)

    def path(self, name):
        return os.path.join(self.root, name)

    def test_a_whiteout_removes_what_a_lower_layer_put_there(self):
        self.unpack(
            layers(
                [
                    (entry("app/", tarfile.DIRTYPE, 0o755), None),
                    (entry("app/gone.py"), b"x"),
                    (entry("app/kept.py"), b"x"),
                    (entry("app/cache/", tarfile.DIRTYPE, 0o755), None),
                    (entry("app/cache/one"), b"x"),
                ],
                [(entry("app/.wh.gone.py"), b""), (entry("app/.wh.cache"), b"")],
            )
        )
        self.assertFalse(os.path.lexists(self.path("app/gone.py")))
        self.assertFalse(os.path.lexists(self.path("app/cache")))
        self.assertTrue(os.path.isfile(self.path("app/kept.py")))
        self.assertFalse(os.path.lexists(self.path("app/.wh.gone.py")))
        self.assertFalse(os.path.lexists(self.path(".wh..wh..layer")))

    def test_an_opaque_folder_keeps_only_its_own_layer(self):
        self.unpack(
            layers(
                [
                    (entry("app/", tarfile.DIRTYPE, 0o755), None),
                    (entry("app/site/", tarfile.DIRTYPE, 0o755), None),
                    (entry("app/site/old.py"), b"x"),
                ],
                # The marker after one of its own layer's files: that file stays.
                [
                    (entry("app/site/", tarfile.DIRTYPE, 0o755), None),
                    (entry("app/site/new.py"), b"x"),
                    (entry("app/site/.wh..wh..opq"), b""),
                ],
            )
        )
        self.assertEqual(sorted(os.listdir(self.path("app/site"))), ["new.py"])

    def test_a_file_whited_out_comes_back_when_a_higher_layer_adds_it(self):
        self.unpack(
            layers(
                [(entry("app/main.py"), b"one")],
                [(entry("app/.wh.main.py"), b"")],
                [(entry("app/main.py"), b"three")],
            )
        )
        with open(self.path("app/main.py"), "rb") as handle:
            self.assertEqual(handle.read(), b"three")

    def test_a_higher_layer_replaces_a_link_rather_than_writing_through_it(self):
        self.unpack(
            layers(
                [
                    (entry("app/real.conf"), b"lower"),
                    (entry("app/the.conf", tarfile.SYMTYPE, linkname="real.conf"), None),
                ],
                [(entry("app/the.conf"), b"higher")],
            )
        )
        self.assertFalse(os.path.islink(self.path("app/the.conf")))
        with open(self.path("app/real.conf"), "rb") as handle:
            self.assertEqual(handle.read(), b"lower")
        with open(self.path("app/the.conf"), "rb") as handle:
            self.assertEqual(handle.read(), b"higher")

    def test_a_whiteout_through_a_link_that_leads_outside_is_refused(self):
        outside = tempfile.mkdtemp()
        victim = os.path.join(outside, "victim")
        with open(victim, "wb") as handle:
            handle.write(b"keep")
        with self.assertRaises(engine.Refused):
            self.unpack(
                layers(
                    [(entry("etc", tarfile.SYMTYPE, linkname=outside), None)],
                    [(entry("etc/.wh.victim"), b"")],
                )
            )
        self.assertTrue(os.path.exists(victim))

    def test_an_opaque_marker_through_a_link_that_leads_outside_is_refused(self):
        outside = tempfile.mkdtemp()
        victim = os.path.join(outside, "victim")
        with open(victim, "wb") as handle:
            handle.write(b"keep")
        with self.assertRaises(engine.Refused):
            self.unpack(
                layers(
                    [(entry("etc", tarfile.SYMTYPE, linkname=outside), None)],
                    [(entry("etc/.wh..wh..opq"), b"")],
                )
            )
        self.assertTrue(os.path.exists(victim))

    def test_a_whiteout_of_dot_or_dot_dot_is_refused(self):
        for name in ("app/.wh..", "app/.wh...", "app/.wh."):
            with self.subTest(name=name):
                root = tempfile.mkdtemp()
                self.root = os.path.join(root, "root")
                with self.assertRaises(engine.Refused):
                    self.unpack(layers([(entry("app/x"), b"x")], [(entry(name), b"")]))


class Flush(unittest.TestCase):
    def test_the_unpacked_root_is_flushed_before_it_is_named_for_its_digest(self):
        # `final` is trusted for good once it exists: a guest killed right after the rename must
        # not keep empty or cut-off files under the right digest.
        folder = tempfile.mkdtemp()
        digest = "b" * 64
        calls = []
        saved = {name: getattr(engine, name) for name in ("STORE", "RUN", "ENV_FILE", "CURRENT")}
        engine.STORE = os.path.join(folder, "store")
        engine.RUN = os.path.join(folder, "run")
        engine.ENV_FILE = os.path.join(engine.RUN, "env")
        engine.CURRENT = os.path.join(engine.RUN, "digest")
        real_rename = os.rename

        def rename(source, target):
            calls.append(("rename", target))
            real_rename(source, target)

        def unpack(_device, _size, destination):
            os.makedirs(destination)
            calls.append(("unpack", destination))

        config = {"tar": {"sha256": digest, "size": 512}}
        try:
            with mock.patch.object(engine, "read_config", return_value=config), mock.patch.object(
                engine, "check_disk"
            ), mock.patch.object(engine, "unpack", side_effect=unpack), mock.patch.object(
                engine, "bind_read_only"
            ), mock.patch.object(
                engine, "write_environment"
            ), mock.patch.object(
                engine, "check_programs"
            ), mock.patch.object(
                engine.os, "sync", side_effect=lambda: calls.append(("sync", None))
            ), mock.patch.object(
                engine.os, "rename", side_effect=rename
            ):
                engine.prepare()
        finally:
            for name, value in saved.items():
                setattr(engine, name, value)
        final = os.path.join(folder, "store", digest)
        kinds = [kind for kind, _ in calls]
        self.assertIn(("rename", final), calls)
        self.assertIn("sync", kinds, "the unpacked root was never flushed")
        self.assertLess(kinds.index("unpack"), kinds.index("sync"))
        self.assertLess(kinds.index("sync"), calls.index(("rename", final)))


class Programs(unittest.TestCase):
    """The image build cannot see the engine's root, so `prepare` refuses a filled root the unit
    (ExecStart=/usr/bin/env $OPENBOT_ENGINE_COMMAND) cannot start in, before it binds or names it."""

    BASE = [
        (entry("usr/", tarfile.DIRTYPE, 0o755), None),
        (entry("usr/bin/", tarfile.DIRTYPE, 0o755), None),
        (entry("usr/local/", tarfile.DIRTYPE, 0o755), None),
        (entry("usr/local/bin/", tarfile.DIRTYPE, 0o755), None),
        (entry("app/", tarfile.DIRTYPE, 0o755), None),
    ]
    ENV = (entry("usr/bin/env", mode=0o755), b"\x7fELF")
    NODE = (entry("usr/local/bin/node", mode=0o755), b"\x7fELF")

    def prepare(self, members, command=("node", "/app/main.js"), env=None):
        folder = tempfile.mkdtemp()
        raw = tar_bytes(self.BASE + list(members))
        disk = os.path.join(folder, "engine.tar")
        with open(disk, "wb") as handle:
            handle.write(raw)
        config = {
            "tar": {"sha256": hashlib.sha256(raw).hexdigest(), "size": len(raw)},
            "command": list(command),
            "env": env if env is not None else {"PATH": "/usr/local/bin:/usr/bin"},
        }
        saved = {name: getattr(engine, name) for name in ("STORE", "RUN", "ENV_FILE", "CURRENT", "DISK")}
        engine.STORE = os.path.join(folder, "store")
        engine.RUN = os.path.join(folder, "run")
        engine.ENV_FILE = os.path.join(engine.RUN, "env")
        engine.CURRENT = os.path.join(engine.RUN, "digest")
        engine.DISK = disk
        try:
            with mock.patch.object(engine, "read_config", return_value=config), mock.patch.object(
                engine, "bind_read_only"
            ) as bind, mock.patch.object(engine, "write_environment") as write:
                try:
                    engine.prepare()
                    return None, bind.called, write.called
                except engine.Refused as error:
                    return str(error), bind.called, write.called
        finally:
            for name, value in saved.items():
                setattr(engine, name, value)

    def test_a_root_with_env_and_the_command_on_its_path_is_prepared(self):
        refused, bound, written = self.prepare([self.ENV, self.NODE])
        self.assertIsNone(refused)
        self.assertTrue(bound and written)

    def test_a_root_without_usr_bin_env_is_refused_before_it_is_bound(self):
        refused, bound, written = self.prepare([self.NODE])
        self.assertIn("/usr/bin/env", refused)
        self.assertFalse(bound or written)

    def test_a_command_missing_from_the_root_is_refused(self):
        refused, bound, _ = self.prepare([self.ENV])
        self.assertIn("node is not a program in its root", refused)
        self.assertFalse(bound)

    def test_an_absolute_command_must_be_in_the_root(self):
        refused, _, _ = self.prepare([self.ENV, self.NODE], command=("/opt/engine/run",))
        self.assertIn("/opt/engine/run is not a program", refused)
        self.assertIsNone(self.prepare([self.ENV, self.NODE], command=("/usr/local/bin/node",))[0])

    def test_a_file_that_is_not_executable_is_refused(self):
        refused, _, _ = self.prepare([self.ENV, (entry("usr/local/bin/node", mode=0o644), b"x")])
        self.assertIn("node is not a program", refused)

    def test_links_resolve_inside_the_root_only(self):
        # An absolute link, a folder link included, starts again at the engine's root: here it
        # names nothing in the root, whatever the host has at that path.
        host = (entry("usr/local/bin/node", tarfile.SYMTYPE, linkname="/bin/sh"), None)
        refused, _, _ = self.prepare([self.ENV, host])
        self.assertIn("node is not a program", refused)
        inside = [
            self.ENV,
            (entry("opt/", tarfile.DIRTYPE, 0o755), None),
            (entry("opt/node-22/", tarfile.DIRTYPE, 0o755), None),
            (entry("opt/node-22/node", mode=0o755), b"\x7fELF"),
            (entry("usr/local/bin/node", tarfile.SYMTYPE, linkname="/opt/node-22/node"), None),
        ]
        self.assertIsNone(self.prepare(inside)[0])

    def test_with_no_path_in_the_image_the_units_own_path_is_searched(self):
        self.assertIsNone(self.prepare([self.ENV, self.NODE], env={})[0])


class Config(unittest.TestCase):
    def config(self, **changes):
        config = {
            "version": 1,
            "tar": {"sha256": "a" * 64, "size": 1024},
            "port": 4202,
            "workdir": "/app",
            "command": ["uvicorn", "src.main:app", "--host", "0.0.0.0", "--port", "4202"],
            "env": {"MANAGED_AGENT_TOKEN": "t", "PATH": "/usr/local/bin:/usr/bin:/bin"},
        }
        config.update(changes)
        path = os.path.join(tempfile.mkdtemp(), "engine.json")
        with open(path, "w") as handle:
            json.dump(config, handle)
        return engine.read_config(path)

    def test_the_regular_settings_are_read(self):
        self.assertEqual(self.config()["port"], 4202)

    def test_no_plan_or_sign_in_credential_reaches_the_engine(self):
        for name in ("CLAUDE_CODE_OAUTH_TOKEN", "CHATGPT_AUTH_FILE", "COMPUTER_TOKEN"):
            with self.assertRaises(engine.Refused, msg=name):
                self.config(env={name: "x"})

    def test_a_value_with_a_line_break_is_refused(self):
        with self.assertRaises(engine.Refused):
            self.config(env={"BOT_MODEL": "gpt\nMANAGED_AGENT_TOKEN=planted"})

    def test_a_value_with_a_quote_or_a_backslash_is_refused(self):
        # A trailing backslash would join EnvironmentFile='s next line to this value.
        for value in ("gpt\\", "gpt'", 'gpt"', "a\\b"):
            with self.assertRaises(engine.Refused, msg=value):
                self.config(env={"BOT_MODEL": value})

    def test_a_command_word_with_a_space_is_refused(self):
        with self.assertRaises(engine.Refused):
            self.config(command=["sh", "-c", "echo $MANAGED_AGENT_TOKEN"])

    def test_every_engine_starts_with_its_telemetry_off(self):
        # Off in the engines' own settings, so nothing rests on the firewall dropping it.
        folder = tempfile.mkdtemp()
        previous = engine.ENV_FILE
        engine.ENV_FILE = os.path.join(folder, "env")
        try:
            engine.write_environment(self.config())
            with open(engine.ENV_FILE) as handle:
                written = dict(line.rstrip("\n").split("=", 1) for line in handle)
            self.assertEqual(os.stat(engine.ENV_FILE).st_mode & 0o777, 0o600)
        finally:
            engine.ENV_FILE = previous
        for name, value in {
            "LITELLM_LOCAL_MODEL_COST_MAP": "True",
            "CREWAI_DISABLE_TELEMETRY": "true",
            "OTEL_SDK_DISABLED": "true",
            "MASTRA_TELEMETRY_DISABLED": "true",
            "DO_NOT_TRACK": "1",
        }.items():
            self.assertEqual(written.get(name), value, name)

    def test_only_the_carrier_relay_is_known(self):
        self.assertEqual(self.config(relay="carrier")["relay"], "carrier")
        for relay in ("", "guestfwd", "carrier ", None):
            with self.assertRaises(engine.Refused, msg=repr(relay)):
                self.config(relay=relay)


class CarriedRules(unittest.TestCase):
    """Windows' carried rules are exactly one DNAT and one accept for the alias's 3001, both by the
    engine's slice; the Mac's firewall has none of them (engine-carried-test.py runs them)."""

    def test_the_macs_firewall_is_unchanged(self):
        self.assertIn(
            'meta skuid "openbot-engine" ip daddr 10.0.2.100 tcp dport 3001 accept\n', engine.RULESET
        )
        self.assertNotIn("198.51.100.254", engine.RULESET)
        self.assertNotIn("cgroupv2", engine.RULESET)

    def test_one_dnat_and_one_accept_by_the_engines_slice_for_the_alias_3001(self):
        lines = [line.strip() for line in engine.CARRIED_RULESET.splitlines()]
        dnats = [line for line in lines if " dnat " in line]
        accepts = [line for line in lines if line.endswith(" accept")]
        self.assertEqual(
            dnats,
            # Counted, so engine-carried-test.py can see that only the engine's connections took it.
            ['socket cgroupv2 level 1 "openbotengine.slice" ip daddr 10.0.2.100 tcp dport 3001 counter dnat ip to 198.51.100.254:3001'],
        )
        self.assertEqual(len(accepts), 1, accepts)
        self.assertIn('socket cgroupv2 level 1 "openbotengine.slice"', accepts[0])
        self.assertEqual(
            engine.CARRIED_JUMP,
            "ip daddr 198.51.100.254 tcp dport 3001 jump engine_relay",
        )

    def test_the_engines_firewall_passes_only_what_it_sent_to_10_0_2_100_3001(self):
        carried = engine.engine_ruleset(engine.CARRIED_RELAY_ACCEPT)
        self.assertEqual(carried.count(" accept\n"), engine.RULESET.count(" accept\n"))
        self.assertIn(
            "ct original ip daddr 10.0.2.100 ct original proto-dst 3001 ip daddr 198.51.100.254 tcp dport 3001 accept",
            carried,
        )


if __name__ == "__main__":
    unittest.main()
