// TEMPORARY: what range the runner hands out for port 0. Removed before merge.
import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";

test("port range probe", () => {
  const file = "/proc/sys/net/ipv4/ip_local_port_range";
  const range = existsSync(file) ? readFileSync(file, "utf8").trim() : "n/a";
  const ports: number[] = [];
  for (let i = 0; i < 200; i++) {
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("") });
    ports.push(server.port as number);
    server.stop(true);
  }
  const low = ports.filter((p) => p < 32768).length;
  console.log(`PORTPROBE range=${range} min=${Math.min(...ports)} max=${Math.max(...ports)} below32768=${low}/200`);
  expect(ports.length).toBe(200);
});
