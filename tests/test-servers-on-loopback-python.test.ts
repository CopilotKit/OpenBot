import { expect, test, setDefaultTimeout } from "bun:test";
import { findInPythonSource } from "../scripts/test-servers-on-loopback";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (36 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

/**
 * The Python half of the rule (scripts/test_servers_on_loopback.py): every server a Python test
 * starts listens on 127.0.0.1, on a port the system hands out and the test keeps.
 *
 * Fourteen harness stand-ins found a free port by binding a socket and closing it, then told uvicorn
 * to bind that port. Between the two the port was free for any process on the machine to take, and
 * then the stand-in failed to start or the test talked to somebody else's server. They now bind the
 * socket once and hand it to uvicorn, as agent-crewai/tests/test_main.py's `start_loopback_app` did.
 * tests/test-servers-on-loopback.test.ts runs both halves over the whole repository.
 */

const problems = (text: string) =>
  findInPythonSource("x_test.py", text).map((one) => one.problem);

// agent-ag2/tests/test_main.py's provider, as it was.
const PROBE_THEN_REBIND = `
import socket, threading, time, uvicorn

def provider():
    seen = []
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    server = uvicorn.Server(
        uvicorn.Config(_provider_app(seen), host="127.0.0.1", port=port, log_level="error")
    )
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    yield f"http://127.0.0.1:{port}", seen
`;

// The same provider, as it is now.
const KEPT_AND_HANDED_OVER = `
import socket, threading, time, uvicorn

def provider():
    seen = []
    listener = socket.socket()
    listener.bind(("127.0.0.1", 0))
    port = listener.getsockname()[1]
    server = uvicorn.Server(uvicorn.Config(_provider_app(seen), log_level="error"))
    thread = threading.Thread(target=server.run, kwargs={"sockets": [listener]}, daemon=True)
    thread.start()
    yield f"http://127.0.0.1:{port}", seen
    listener.close()
`;

test("the stand-in that found a port and let it go is found, and the one that keeps it is not", () => {
  expect(problems(PROBE_THEN_REBIND)).toEqual([
    "socket probe is bound for its port and closed when the with block ends, so the port is free for another process before the server binds it; keep the socket and hand it over",
    'uvicorn.Config: told a port to bind, which is free for another process until it does; bind a socket on "127.0.0.1", port 0, and hand it over with server.run(sockets=[...])',
  ]);
  expect(problems(KEPT_AND_HANDED_OVER)).toEqual([]);
});

test("every address and a fixed port are found on a socket, an HTTP server and uvicorn", () => {
  expect(
    problems(`
import socket
from http.server import ThreadingHTTPServer
listener = socket.socket()
listener.bind(("0.0.0.0", 0))
other = socket.socket()
other.bind(("127.0.0.1", 8123))
server = ThreadingHTTPServer(("", 0), Handler)
uvicorn.run(app, host="0.0.0.0")
`),
  ).toEqual([
    'listener.bind: host is "0.0.0.0", not "127.0.0.1"',
    "other.bind: a fixed port (8123), not port 0",
    'ThreadingHTTPServer: host is "", not "127.0.0.1"',
    'uvicorn.run: host is "0.0.0.0", not "127.0.0.1"',
  ]);
});

test("a port held for the test, an HTTP server on port 0, and a start that says why pass", () => {
  expect(
    problems(`
import socket
from http.server import ThreadingHTTPServer

@pytest.fixture
def closed_port():
    with socket.socket() as held:
        held.bind(("127.0.0.1", 0))
        yield held.getsockname()[1]

def serving():
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        run(listener)

server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)

# test-server-binding: a stock agent in its own container, reached over the container network.
uvicorn.run(app, host="0.0.0.0", port=8000)
`),
  ).toEqual([]);
});
