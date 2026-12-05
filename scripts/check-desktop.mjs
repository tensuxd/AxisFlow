import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { access, mkdtemp, realpath, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const executable = process.argv[2] ?? "target/debug/axisflow.exe";
await access(executable);

const listener = createServer().listen(0, "127.0.0.1");
await once(listener, "listening");
const { port } = listener.address();
await new Promise((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()));

const temporaryRoot = await realpath(tmpdir());
const profile = await mkdtemp(join(temporaryRoot, "axisflow-webview-"));
const app = spawn(executable, {
  stdio: "inherit",
  windowsHide: true,
  env: {
    ...process.env,
    WEBVIEW2_USER_DATA_FOLDER: profile,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=" + port,
  },
});
const exited = once(app, "exit");
let socket;

async function eventually(operation) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const result = await operation();
    if (result) return result;
    if (app.exitCode !== null) break;
    await delay(150);
  }
  throw new Error("AxisFlow desktop smoke check timed out or the application exited");
}

try {
  const target = await eventually(async () => {
    const response = await fetch("http://127.0.0.1:" + port + "/json/list").catch(() => null);
    return response?.ok && (await response.json()).find(({ type }) => type === "page");
  });

  socket = new WebSocket(target.webSocketDebuggerUrl);
  await once(socket, "open");

  let id = 0;
  async function evaluate(expression) {
    const requestId = ++id;
    const result = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("WebView request timed out")), 3000);
      socket.addEventListener("message", function onMessage(event) {
        const reply = JSON.parse(event.data);
        if (reply.id !== requestId) return;
        clearTimeout(timeout);
        socket.removeEventListener("message", onMessage);
        if (reply.error || reply.result.exceptionDetails) {
          reject(new Error(JSON.stringify(reply.error ?? reply.result.exceptionDetails)));
        } else {
          resolve(reply.result.result.value);
        }
      });
    });
    socket.send(JSON.stringify({ id: requestId, method: "Runtime.evaluate", params: { expression, returnByValue: true } }));
    return result;
  }

  await eventually(() => evaluate("Boolean(document.querySelector('main h1'))"));
  assert.equal(await evaluate("document.title"), "AxisFlow");
  await evaluate("document.querySelectorAll('nav button')[1].click()");
  await eventually(() => evaluate("document.querySelectorAll('input[type=checkbox]').length === 2"));
  await evaluate("document.querySelectorAll('nav button')[2].click()");
  const diagnostics = await eventually(() => evaluate(
    "Array.from(document.querySelectorAll('dd'), node => node.textContent).join('|')",
  ));
  assert.match(diagnostics, /^\d+\.\d+\.\d+\|windows \/ x86_64\|.*axisflow\.log$/);
  console.log("Windows WebView rendered the workspace, loaded settings and returned native diagnostics.");
} finally {
  socket?.close();
  if (app.exitCode === null) app.kill();
  await exited;
  const resolvedProfile = await realpath(profile);
  if (dirname(resolvedProfile) === temporaryRoot && basename(resolvedProfile).startsWith("axisflow-webview-")) {
    await rm(resolvedProfile, { recursive: true, maxRetries: 10, retryDelay: 150 });
  }
}
