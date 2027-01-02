"""host-share-agent.py's slot users, on Linux as root: `sudo python3 -I host-share-agent-test.py`.

Two operations run at once through the agent's own run path and the real per-operation helper:
the helper drops to the sandbox user (setresuid under no_new_privs) and runs the script, which
records its uid. Only the 9P mount and the tmpfs mounts are left out, so no guest is needed. The
users come from host-share.sysusers, as systemd-sysusers makes them in the guest.
"""

import base64
import importlib.util
import json
import os
import pwd
import shutil
import subprocess
import tempfile
import threading
import time
import unittest
import warnings
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("host_share_agent", os.path.join(HERE, "host-share-agent.py"))
assert spec is not None and spec.loader is not None
agent_module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(agent_module)


def sysusers():
    """The user names host-share.sysusers declares."""
    with open(os.path.join(HERE, "host-share.sysusers")) as entries:
        return [line.split()[1] for line in entries if line.startswith("u ")]


@unittest.skipUnless(os.uname().sysname == "Linux" and os.geteuid() == 0, "needs Linux and root")
class SlotUsers(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.made = []
        for name in sysusers():
            try:
                pwd.getpwnam(name)
            except KeyError:
                subprocess.run(["useradd", "--system", "--user-group", "--no-create-home",
                                "--home-dir", "/nonexistent", "--shell", "/usr/sbin/nologin", name],
                               check=True)
                cls.made.append(name)
        os.makedirs("/workspace", exist_ok=True)

    @classmethod
    def tearDownClass(cls):
        for name in cls.made:
            subprocess.run(["userdel", name], check=False)

    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix="host-share-test-")
        self.ports = os.path.join(self.dir, "ports")
        self.cgroups = os.path.join(self.dir, "cgroups")
        self.out = os.path.join(self.dir, "out")
        for path in (self.ports, self.cgroups):
            os.mkdir(path)
        os.mkdir(self.out)
        os.chmod(self.dir, 0o755)
        os.chmod(self.out, 0o1777)

    def tearDown(self):
        shutil.rmtree(self.dir)

    def run_at_once(self, count):
        """Starts `count` operations that overlap and returns each one's answer and recorded uid."""
        answers = {}

        def send(_agent, value):
            answers[value["id"]] = value

        def helper(_agent, ident, entry, frame, request):
            # The real helper, in a child process as the agent starts it, with the mounts left out.
            request_read, request_write = os.pipe()
            status_read, status_write = os.pipe()
            os.write(request_write, json.dumps(request).encode())
            os.close(request_write)
            pid = os.fork()
            if pid == 0:
                try:
                    os.close(status_read)
                    agent_module.operation(request_read, status_write)
                finally:
                    os._exit(0)
            os.close(request_read)
            os.close(status_write)
            with os.fdopen(status_read) as status:
                outcome = [json.loads(line) for line in status]
            os.waitpid(pid, 0)
            _agent.finish(ident, {"type": "result", "id": ident, "outcome": outcome})

        def remove_cgroup(cgroup):
            shutil.rmtree(cgroup)
            return True

        with warnings.catch_warnings(), \
                mock.patch.object(agent_module, "PORTS", self.ports), \
                mock.patch.object(agent_module, "mount", lambda *args: None), \
                mock.patch.object(agent_module, "unmount", lambda target: None), \
                mock.patch.object(agent_module.Agent, "own_cgroup", staticmethod(lambda: self.cgroups)), \
                mock.patch.object(agent_module.Agent, "remove_cgroup", staticmethod(remove_cgroup)), \
                mock.patch.object(agent_module.Agent, "send", send), \
                mock.patch.object(agent_module.Agent, "run_helper", helper):
            # The agent forks its helpers from a threaded process too; the child only runs the helper.
            warnings.simplefilter("ignore", DeprecationWarning)
            warnings.simplefilter("ignore", ResourceWarning)
            agent = agent_module.Agent()
            others = set(threading.enumerate())
            for index in range(count):
                port = f"openbot-vnext.share.{index + 1}"
                open(os.path.join(self.ports, port), "w").close()
                agent.run({"type": "run", "id": f"op-{index}", "kind": "run", "port": port,
                           "tag": "openbot-approved", "writable": False,
                           "script": f"id -u > {self.out}/op-{index}; sleep 2",
                           "timeout_ms": 20000, "memory_bytes": 1 << 28, "pids_limit": 64,
                           "output_limit": 4096, "msize": 65536, "stdin_b64": ""})
            # The agent answers before it removes the operation's cgroup. Wait for its threads to end,
            # not for the answers: until then they use the patches above and the folder tearDown removes.
            deadline = time.monotonic() + 60
            for thread in set(threading.enumerate()) - others:
                thread.join(max(0, deadline - time.monotonic()))
                self.assertFalse(thread.is_alive(), f"still running: {thread.name}, answers: {answers}")
            self.assertEqual(len(answers), count, answers)
            self.assertEqual(os.listdir(self.cgroups), [], "an operation's cgroup is still there")
            self.assertEqual(agent.slots, set(), "a slot is still taken")
        uids = {}
        for index in range(count):
            with open(os.path.join(self.out, f"op-{index}")) as recorded:
                uids[f"op-{index}"] = int(recorded.read())
        return answers, uids

    def test_operations_at_once_run_as_different_users(self):
        answers, uids = self.run_at_once(agent_module.MAX_CONCURRENT)
        for ident, answer in answers.items():
            self.assertIn({"started": True}, answer["outcome"], ident)
        self.assertEqual(len(set(uids.values())), agent_module.MAX_CONCURRENT, uids)
        for uid in uids.values():
            self.assertNotEqual(uid, 0)

    def test_every_slot_user_is_declared_for_the_guest(self):
        users = getattr(agent_module, "SANDBOX_USERS", None)
        self.assertIsNotNone(users)
        self.assertEqual(sorted(users), sorted(sysusers()))


class LongOutput(unittest.TestCase):
    """A real failing command's 3,000 lines, drained as the agent drains a script's pipes: the
    answer carries the real start and the real end, and counts exactly what is left out."""

    def test_a_long_failing_output_keeps_both_ends_and_counts_the_middle(self):
        line = "assertion failed: expected the build to pass, but it failed at this step"
        script = f'i=1; while [ $i -le 3000 ]; do echo "FAILLINE $i {line} é"; i=$((i+1)); done; exit 1'
        process = subprocess.Popen(["sh", "-c", script], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        stdout, stderr = agent_module.Ends(64 * 1024), agent_module.Ends(64 * 1024)
        readers = [threading.Thread(target=agent_module.drain, args=(process.stdout, stdout)),
                   threading.Thread(target=agent_module.drain, args=(process.stderr, stderr))]
        for reader in readers:
            reader.start()
        self.assertEqual(process.wait(), 1)
        for reader in readers:
            reader.join()
        answer = agent_module.printed(stdout, stderr)

        whole = "".join(f"FAILLINE {n} {line} é\n" for n in range(1, 3001)).encode()
        self.assertGreater(len(whole), 200_000)
        start = base64.b64decode(answer["stdout_start_b64"])
        end = base64.b64decode(answer["stdout_b64"])
        self.assertTrue(answer["stdout_truncated"])
        self.assertTrue(whole.startswith(start) and start.startswith(b"FAILLINE 1 "))
        self.assertTrue(whole.endswith(end) and end.endswith(f"FAILLINE 3000 {line} é\n".encode()))
        self.assertEqual(len(start) + len(end), 64 * 1024)
        self.assertEqual(agent_module.characters(start) + answer["stdout_omitted"] + agent_module.characters(end),
                         len(whole.decode()))
        self.assertEqual(answer["stderr_b64"], "")
        self.assertEqual(answer["stderr_omitted"], 0)
        self.assertFalse(answer["stderr_truncated"])

    def test_a_short_output_is_kept_whole(self):
        ends = agent_module.Ends(64)
        ends.add(b"short")
        self.assertEqual(ends.value(), (b"short", b"", 0))
        exact = agent_module.Ends(8)
        exact.add(b"0123")
        exact.add(b"4567")
        self.assertEqual(exact.value(), (b"0123", b"4567", 0))
        self.assertFalse(exact.total > exact.limit)


if __name__ == "__main__":
    unittest.main(verbosity=2)
