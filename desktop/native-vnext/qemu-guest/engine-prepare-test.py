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


if __name__ == "__main__":
    unittest.main()
