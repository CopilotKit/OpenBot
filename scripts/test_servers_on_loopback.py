"""The Python half of scripts/test-servers-on-loopback.ts: every server a Python test starts listens
on 127.0.0.1, on a port the system hands out and the test keeps.

Read with Python's own parser, so a call split over lines or written with keywords reads the same.
Each finding is a place a test server can be answered by another process on a busy machine:

- `sock.bind((host, port))` and `HTTPServer((host, port), ...)` (any `...Server`) on a host other
  than "127.0.0.1" ("" and "0.0.0.0" are every address), or on a fixed port.
- `with socket.socket() as probe: probe.bind(...)` that neither listens nor yields inside the
  block: the socket closes when the block ends, and the port it found is free again for anything
  else on the machine before the test's server binds it. Keep the socket and hand it over.
- `uvicorn.Config(..., port=...)` or `uvicorn.run(..., port=...)`: uvicorn binds a port it was
  told, the same race. Bind a socket on 127.0.0.1, port 0, and pass it to `server.run(sockets=[...])`
  (agent-crewai/tests/test_main.py's `start_loopback_app`).

A start that must differ says why within three lines before it: `# test-server-binding: <why>`.

Usage: python3 -I scripts/test_servers_on_loopback.py <file>...   (JSON list of findings on stdout)
       python3 -I scripts/test_servers_on_loopback.py --stdin <name>  (one file's text on stdin)
"""

import ast
import json
import sys

LOOPBACK = "127.0.0.1"
EXEMPT = "test-server-binding:"


def _name(node):
    """`uvicorn.Config` -> "uvicorn.Config", `ThreadingHTTPServer` -> "ThreadingHTTPServer"."""
    if isinstance(node, ast.Name):
        return node.id
    if isinstance(node, ast.Attribute):
        owner = _name(node.value)
        return f"{owner}.{node.attr}" if owner else node.attr
    return ""


def _address_problems(address):
    """Problems with a `(host, port)` tuple, as far as it is written as constants."""
    if not isinstance(address, ast.Tuple) or len(address.elts) < 2:
        return []
    host, port = address.elts[0], address.elts[1]
    problems = []
    if isinstance(host, ast.Constant) and isinstance(host.value, str) and host.value != LOOPBACK:
        problems.append(f'host is "{host.value}", not "{LOOPBACK}"')
    if isinstance(port, ast.Constant) and isinstance(port.value, int) and port.value != 0:
        problems.append(f"a fixed port ({port.value}), not port 0")
    return problems


def _contains(nodes, predicate):
    return any(predicate(inner) for node in nodes for inner in ast.walk(node))


def find(name, text):
    tree = ast.parse(text, filename=name)
    lines = text.split("\n")
    findings = []

    def exempt(node):
        start = node.lineno - 1
        return any(EXEMPT in lines[index] for index in range(max(0, start - 3), start + 1) if index < len(lines))

    def report(node, problem):
        if not exempt(node):
            findings.append({"file": name, "line": node.lineno, "problem": problem})

    for node in ast.walk(tree):
        if isinstance(node, ast.Call):
            called = _name(node.func)
            last = called.rsplit(".", 1)[-1]
            if last == "bind" and node.args:
                problems = _address_problems(node.args[0])
                if problems:
                    report(node, f"{called}: {'; '.join(problems)}")
            elif last.endswith("Server") and node.args:
                problems = _address_problems(node.args[0])
                if problems:
                    report(node, f"{called}: {'; '.join(problems)}")
            if called in ("uvicorn.Config", "uvicorn.run"):
                keywords = {keyword.arg: keyword.value for keyword in node.keywords}
                host = keywords.get("host")
                if isinstance(host, ast.Constant) and host.value != LOOPBACK:
                    report(node, f'{called}: host is "{host.value}", not "{LOOPBACK}"')
                if "port" in keywords:
                    report(
                        node,
                        f"{called}: told a port to bind, which is free for another process until it does; "
                        f'bind a socket on "{LOOPBACK}", port 0, and hand it over with server.run(sockets=[...])',
                    )
        elif isinstance(node, (ast.With, ast.AsyncWith)):
            for item in node.items:
                if not (
                    isinstance(item.context_expr, ast.Call)
                    and _name(item.context_expr.func) in ("socket.socket", "socket")
                    and isinstance(item.optional_vars, ast.Name)
                ):
                    continue
                held = item.optional_vars.id

                def method(inner, wanted, held=held):
                    return (
                        isinstance(inner, ast.Call)
                        and isinstance(inner.func, ast.Attribute)
                        and inner.func.attr == wanted
                        and isinstance(inner.func.value, ast.Name)
                        and inner.func.value.id == held
                    )

                binds = _contains(node.body, lambda inner: method(inner, "bind"))
                kept = _contains(
                    node.body,
                    lambda inner: method(inner, "listen") or isinstance(inner, (ast.Yield, ast.YieldFrom)),
                )
                if binds and not kept:
                    report(
                        node,
                        f"socket {held} is bound for its port and closed when the with block ends, so the port "
                        "is free for another process before the server binds it; keep the socket and hand it over",
                    )
    return findings


def main(argv):
    if argv[:1] == ["--stdin"]:
        findings = find(argv[1], sys.stdin.read())
    else:
        findings = []
        for path in argv:
            with open(path, encoding="utf-8") as handle:
                findings.extend(find(path, handle.read()))
    json.dump(findings, sys.stdout)


if __name__ == "__main__":
    main(sys.argv[1:])
