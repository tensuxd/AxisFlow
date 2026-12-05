import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";

const executable = process.argv[2] ?? "target/debug/axisflow-mcp.exe";
const bridge = spawn(executable, { stdio: ["pipe", "pipe", "inherit"], windowsHide: true });
const exited = once(bridge, "exit");
const lines = createInterface({ input: bridge.stdout })[Symbol.asyncIterator]();
const timeout = setTimeout(() => bridge.kill(), 10_000);

function send(message) {
  bridge.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
}

async function request(id, method, params) {
  send({ id, method, params });
  const { done, value } = await lines.next();
  assert.equal(done, false, "Bridge closed before replying");
  const response = JSON.parse(value);
  assert.equal(response.id, id);
  assert.equal(response.error, undefined);
  return response.result;
}

try {
  const initialized = await request(1, "initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "axisflow-smoke-test", version: "1" },
  });
  assert.equal(initialized.serverInfo.name, "axisflow-mcp");
  send({ method: "notifications/initialized" });

  const listed = await request(2, "tools/list", {});
  assert.deepEqual(listed.tools.map(({ name }) => name), ["get_bridge_version"]);
  const version = await request(3, "tools/call", { name: "get_bridge_version", arguments: {} });
  assert.equal(version.content[0].text, initialized.serverInfo.version);

  bridge.stdin.end();
  const [code] = await exited;
  assert.equal(code, 0);
  console.log("MCP initialize, tools/list and get_bridge_version passed.");
} finally {
  clearTimeout(timeout);
  if (bridge.exitCode === null) bridge.kill();
}
