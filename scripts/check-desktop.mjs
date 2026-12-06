import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { access, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

const editorSmoke = process.argv.includes("--editor");
const executable = process.argv.slice(2).find((arg) => arg !== "--editor") ?? "target/debug/axisflow.exe";
await access(executable);
const powershell = promisify(execFile);

async function withDesktop(check) {
  const listener = createServer().listen(0, "127.0.0.1");
  await once(listener, "listening");
  const { port } = listener.address();
  await new Promise((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()));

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
    async function command(method, params) {
      const requestId = ++id;
      const result = new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error("WebView request timed out: " + method)), 3000);
        socket.addEventListener("message", function onMessage(event) {
          const reply = JSON.parse(event.data);
          if (reply.id !== requestId) return;
          clearTimeout(timeout);
          socket.removeEventListener("message", onMessage);
          if (reply.error || reply.result.exceptionDetails) {
            reject(new Error(JSON.stringify(reply.error ?? reply.result.exceptionDetails)));
          } else {
            resolve(reply.result);
          }
        });
      });
      socket.send(JSON.stringify({ id: requestId, method, params }));
      return result;
    }

    async function evaluate(expression) {
      return (await command("Runtime.evaluate", { expression, returnByValue: true })).result.value;
    }

    await eventually(() => evaluate("Boolean(document.querySelector('main h1'))"));
    assert.equal(await evaluate("document.title"), "AxisFlow");
    await check({ evaluate, command, eventually, app, profile, exited });
  } finally {
    socket?.close();
    if (app.exitCode === null) app.kill();
    await exited;
    await removeTemporary(profile, "axisflow-webview-");
  }
}

async function removeTemporary(path, prefix) {
  const resolved = await realpath(path);
  if (dirname(resolved) === temporaryRoot && basename(resolved).startsWith(prefix)) {
    await rm(resolved, { recursive: true, maxRetries: 10, retryDelay: 150 });
  }
}

async function diagnostics({ evaluate, eventually }) {
  const clock = "document.querySelector('footer > time:last-child')";
  const firstTick = await eventually(() => evaluate(`${clock}?.textContent`));
  assert.match(firstTick, /\d{2}[./]\d{2}[./]\d{4}.*\d{2}:\d{2}:\d{2}/);
  await eventually(() => evaluate(`${clock}?.textContent !== ${JSON.stringify(firstTick)}`));
  await evaluate("document.querySelectorAll('nav button')[1].click()");
  await eventually(() => evaluate("document.querySelectorAll('.settings-panel input[type=checkbox]').length === 2"));
  assert.ok(await evaluate("Boolean(document.querySelector('fieldset select[name=openEncoding]')) && !document.querySelector('.editor-actions select[name=openEncoding]')"));
  await evaluate("document.querySelectorAll('nav button')[2].click()");
  return eventually(() => evaluate(
    "Array.from(document.querySelectorAll('dd'), node => node.textContent).join('|')",
  ));
}

async function chooseSetting({ evaluate, eventually }, name, value, applied) {
  const selector = `document.querySelector('select[name=${name}]')`;
  await eventually(() => evaluate(`!!${selector} && !${selector}.matches(':disabled')`));
  await evaluate(`(() => {
    const select = ${selector};
    if (select.value === ${JSON.stringify(value)}) return;
    select.value = ${JSON.stringify(value)};
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await eventually(() => evaluate(`(${applied}) && !${selector}.matches(':disabled')`));
}

const customColors = { g: "#12ab34", m: "#ab34cd", rapid: "#ab6512", cut: "#12ab89" };
const toolButton = "document.querySelector('.backplot-toolbar button[aria-haspopup=dialog]')";
const toolDialog = "document.querySelector('.tool-settings[open]')";

async function saveCustomColors({ evaluate, eventually }) {
  await evaluate(`(() => {
    const form = document.querySelector('.motion-color-form');
    for (const [name, value] of Object.entries(${JSON.stringify(customColors)})) form.elements.namedItem(name).value = value;
    form.querySelector('button[type=submit]').click();
  })()`);
  await eventually(() => evaluate("document.querySelector('.body').style.getPropertyValue('--g-command') === '#12ab34'"));
}

const temporaryRoot = await realpath(tmpdir());
if (!editorSmoke) {
  await withDesktop(async (desktop) => {
    assert.match(await diagnostics(desktop), /^\d+\.\d+\.\d+\|windows \/ x86_64\|.*axisflow\.log$/);
  });
  console.log("Windows WebView rendered the workspace, loaded settings and returned native diagnostics.");
} else {
  const fixtureFolder = await mkdtemp(join(temporaryRoot, "axisflow-fixture-"));
  const fixture = join(fixtureFolder, basename(fixtureFolder) + ".nc");
  const copyPath = join(fixtureFolder, "copy.nc");
  const original = "\ufeffO1000 (Smoke)\r\nN10 G0 X0\r\nT2 M6 (FREZA 63)\r\nG43 H1 Z100.\r\nG1 X8 F100\r\nT3 M6 (FREZA 12)\r\nG1 X12\r\n";
  await writeFile(fixture, original);
  let draftTitle;
  let savedWindowSize;
  let savedEditorShare;

  try {
    await withDesktop(async (desktop) => {
      const { evaluate, command, eventually, app, exited } = desktop;
      const info = await diagnostics(desktop);
      assert.match(info, /[\\/]com\.axisflow\.editor-smoke[\\/]axisflow\.log$/, "Use the dedicated editor-smoke configuration");
      await evaluate("document.querySelectorAll('nav button')[1].click()");
      await eventually(() => evaluate("Boolean(document.querySelector('.settings-panel input[type=checkbox]'))"));
      await chooseSetting(desktop, "language", "ru", "document.documentElement.lang === 'ru-RU'");
      await chooseSetting(desktop, "theme", "graphite", "document.documentElement.dataset.theme === 'graphite'");
      assert.equal(await evaluate("Boolean(document.querySelector('.sidebar'))"), false);
      if (await evaluate("document.querySelector('.shell').dataset.compact === 'true'")) {
        await evaluate("document.querySelector('.settings-panel input[type=checkbox]').click()");
        await eventually(() => evaluate("document.querySelector('.shell').dataset.compact === 'false'"));
      }
      const toolbarHeight = await evaluate("document.querySelector('.topbar').getBoundingClientRect().height");
      await evaluate("document.querySelector('.settings-panel input[type=checkbox]').click()");
      await eventually(() => evaluate(`document.querySelector('.shell').dataset.compact === 'true' && document.querySelector('.topbar').getBoundingClientRect().height < ${toolbarHeight - 4}`));
      await evaluate("document.querySelectorAll('nav button')[0].click()");
      await eventually(() => evaluate("!document.querySelector('.editor-actions button').disabled"));
      while (await evaluate("document.querySelectorAll('.document-tab').length")) {
        const count = await evaluate("document.querySelectorAll('.document-tab').length");
        await evaluate("document.querySelector('.document-tab button:last-child').click()");
        await evaluate("document.querySelector('.editor-prompt button')?.click()");
        await eventually(() => evaluate(`document.querySelectorAll('.document-tab').length < ${count}`));
        await eventually(() => evaluate("!document.querySelector('.editor-actions button').disabled"));
      }
      const clickAction = (index) => evaluate(`document.querySelectorAll('.editor-actions button')[${index}].click()`);
      async function selectFile(path) {
        try {
          await powershell("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "scripts/select-smoke-file.ps1", "-ApplicationId", String(app.pid), "-Path", path], { windowsHide: true });
        } catch (error) {
          const problem = await evaluate("document.querySelector('.editor-error')?.textContent ?? document.querySelector('.editor-status').textContent");
          throw new Error("Selecting the fixture failed: " + problem, { cause: error });
        }
      }
      await clickAction(1);
      await selectFile(fixture);
      await eventually(() => evaluate("document.querySelector('.cm-content')?.textContent.includes('N10 G0 X0')"));
      await eventually(() => evaluate("document.querySelector('.outline')?.textContent.includes('O1000')"));
      await eventually(() => evaluate("document.querySelector('.cnc-result')?.textContent.includes('Z 100')"));
      await eventually(() => evaluate("document.querySelector('.backplot-viewport canvas')?.width > 1"));
      const graphite = await evaluate("getComputedStyle(document.documentElement).backgroundColor");
      for (const [language, tag, label, plot, find] of [
        ["en", "en-US", "Program text", "Toolpath", "Find"],
        ["uk", "uk-UA", "Текст програми", "Траєкторія інструмента", "Знайти"],
      ]) {
        await evaluate("document.querySelectorAll('nav button')[1].click()");
        if (language === "en") {
          assert.equal(await evaluate("document.querySelector('select[name=theme]').options.length"), 15);
          await chooseSetting(desktop, "theme", "light-modern", "document.documentElement.dataset.theme === 'light-modern'");
          assert.equal(await evaluate("getComputedStyle(document.documentElement).colorScheme"), "light");
          assert.notEqual(await evaluate("getComputedStyle(document.documentElement).backgroundColor"), graphite);
        }
        await chooseSetting(desktop, "language", language, `document.documentElement.lang === '${tag}'`);
        await evaluate("document.querySelectorAll('nav button')[0].click()");
        assert.equal(await evaluate("document.querySelector('.cm-content').getAttribute('aria-label')"), label);
        assert.equal(await evaluate("document.querySelector('.backplot-viewport').getAttribute('aria-label')"), plot);
        assert.ok(await evaluate("document.querySelector('.cm-content').textContent.includes('N10 G0 X0')"));
        await clickAction(4);
        await eventually(() => evaluate(`document.querySelector('.cm-search input[name=search]')?.placeholder === ${JSON.stringify(find)}`));
        await evaluate("document.querySelector('.cm-search button[name=close]').click()");
      }
      await evaluate("document.querySelectorAll('nav button')[1].click()");
      await chooseSetting(desktop, "language", "ru", "document.documentElement.lang === 'ru-RU'");
      await chooseSetting(desktop, "theme", "graphite", "document.documentElement.dataset.theme === 'graphite'");
      await saveCustomColors(desktop);
      await evaluate("document.querySelectorAll('nav button')[0].click()");
      assert.equal(await evaluate("getComputedStyle(document.querySelector('.cm-content .gcode-g-command')).color"), "rgb(18, 171, 52)");
      assert.equal(await evaluate("getComputedStyle(document.querySelector('.cm-content .gcode-m-command')).color"), "rgb(171, 52, 205)");
      assert.equal(await evaluate("document.querySelector('.plot-key i').style.backgroundColor"), "rgb(171, 101, 18)");
      assert.equal(await evaluate("Array.from(document.querySelectorAll('.plot-key span')).find((item) => item.textContent.trim() === 'T2').querySelector('i').style.backgroundColor"), "rgb(18, 171, 137)");
      await evaluate("document.querySelectorAll('nav button')[1].click()");
      await chooseSetting(desktop, "theme", "abyss", "document.documentElement.dataset.theme === 'abyss'");
      assert.equal(await evaluate("document.querySelector('.motion-color-form input[name=g]').value"), "#7fb7ff");
      await chooseSetting(desktop, "theme", "graphite", "document.documentElement.dataset.theme === 'graphite'");
      assert.equal(await evaluate("document.querySelector('.motion-color-form input[name=g]').value"), "#65ddba");
      await evaluate("document.querySelectorAll('nav button')[0].click()");
      await evaluate(`${toolButton}.click()`);
      await eventually(() => evaluate(`!!${toolDialog}`));
      assert.match(await evaluate(`${toolDialog}.querySelector('[data-tool="2"]').textContent`), /T2FREZA 63/);
      assert.match(await evaluate(`${toolDialog}.querySelector('[data-tool="3"]').textContent`), /T3FREZA 12/);
      await evaluate(`(() => {
        const dialog = ${toolDialog};
        dialog.querySelector('[name="diameter-2"]').value = "63";
        dialog.querySelector('[name="stickout-2"]').value = "42,5";
        dialog.querySelector('button[type=submit]').click();
      })()`);
      await eventually(() => evaluate(`!${toolDialog}`));
      assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('.cm-content .gcode-block-number, .outline .gcode-block-number'), node => node.textContent)"), ["N10", "N10"]);
      assert.equal(await evaluate("document.querySelector('.backplot-viewport').hasAttribute('data-traced-segments')"), false);
      const cornerAxes = "document.querySelector('.backplot-orientation')";
      assert.equal(await evaluate(`${cornerAxes}.textContent`), "XYZ");
      await evaluate("const origin = document.querySelector('.plot-origin-setting input'); if (origin.checked) origin.click()");
      await eventually(() => evaluate(`document.querySelector('.backplot-viewport').dataset.originAxes === 'false' && !!${cornerAxes}`));
      await evaluate("document.querySelector('.plot-origin-setting input').click()");
      const legend = await evaluate("Array.from(document.querySelectorAll('.plot-key span'), (item) => [item.textContent.trim(), item.querySelector('i').style.backgroundColor])");
      assert.notEqual(legend.find(([label]) => label === "T2")[1], legend.find(([label]) => label === "T3")[1]);
      const [splitX, splitY, plotWidth, share] = await evaluate(`(() => {
        const separator = document.querySelector('.pane-resizer');
        const divider = separator.getBoundingClientRect();
        return [divider.left + divider.width / 2, divider.top + divider.height / 2,
          document.querySelector('#backplot-pane').getBoundingClientRect().width, Number(separator.getAttribute('aria-valuenow'))];
      })()`);
      const draggedX = splitX + (share < 40 ? 80 : -80);
      await command("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", clickCount: 1, x: splitX, y: splitY });
      await command("Input.dispatchMouseEvent", { type: "mouseMoved", button: "left", buttons: 1, x: draggedX, y: splitY });
      await command("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount: 1, x: draggedX, y: splitY });
      await eventually(() => evaluate(`Math.abs(document.querySelector('#backplot-pane').getBoundingClientRect().width - ${plotWidth}) > 40`));
      await evaluate("document.querySelector('.backplot-readout-toggle').click()");
      assert.equal(await evaluate("document.querySelector('#backplot-readout').hidden"), true);
      assert.equal(await evaluate("document.querySelector('.cnc-result').getClientRects().length"), 0);
      assert.equal(await evaluate("document.querySelector('.backplot-readout-toggle').textContent.trim()"), "");
      await evaluate("document.querySelector('.backplot-readout-toggle').click()");
      assert.equal(await evaluate("document.querySelector('#backplot-readout').hidden"), false);
      assert.match(await evaluate("document.querySelector('.cnc-result').textContent"), /Z 100/);
      const playbackButton = (label) => `document.querySelector('.backplot-playback button[aria-label="${label}"]')`;
      const timeline = "document.querySelector('.backplot-playback input[type=range]')";
      await evaluate(`${timeline}.focus()`);
      const timelineEnd = { key: "End", code: "End", windowsVirtualKeyCode: 35 };
      await command("Input.dispatchKeyEvent", { type: "rawKeyDown", ...timelineEnd });
      await command("Input.dispatchKeyEvent", { type: "keyUp", ...timelineEnd });
      await eventually(() => evaluate("document.querySelector('.playback-position')?.textContent.includes('Строка 7 · T3 · X 12')"));
      await eventually(() => evaluate("document.querySelector('.cm-activeLine')?.textContent.includes('G1 X12')"));
      await evaluate(`${playbackButton("Предыдущий кадр")}.click()`);
      await eventually(() => evaluate("document.querySelector('.playback-position')?.textContent.includes('Строка 5 · T2 · X 8')"));
      assert.ok(await evaluate("const p = document.querySelector('.backplot-viewport'); Number(p.dataset.tracedSegments) < Number(p.dataset.segments)"));
      await eventually(() => evaluate("document.querySelector('.cm-activeLine')?.textContent.includes('G1 X8')"));
      await evaluate(`${playbackButton("Предыдущий кадр")}.click()`);
      await eventually(() => evaluate("document.querySelector('.playback-position')?.textContent.includes('Строка 4 · T2')"));
      await evaluate(`${playbackButton("Следующий кадр")}.click()`);
      await eventually(() => evaluate("document.querySelector('.playback-position')?.textContent.includes('Строка 5 · T2')"));
      await evaluate("const speed = document.querySelector('.backplot-playback select'); speed.value = '0.25'; speed.dispatchEvent(new Event('change', { bubbles: true }))");
      const pausedPosition = await evaluate(`${timeline}.valueAsNumber`);
      await evaluate(`const play = ${playbackButton("Воспроизвести")}; play.focus(); play.click()`);
      await eventually(() => evaluate(`document.activeElement === ${playbackButton("Пауза")} && ${timeline}.valueAsNumber > ${pausedPosition}`));
      await evaluate(`${playbackButton("Пауза")}.click()`);
      await evaluate(`${playbackButton("Показать всю траекторию")}.click()`);
      await eventually(() => evaluate("!document.querySelector('.backplot-viewport').hasAttribute('data-traced-segments')"));
      assert.ok(await evaluate("Array.from(document.querySelectorAll('.editor-workspace > .editor-actions > button, .backplot-toolbar > button, .plot-offset-actions > button')).every((button) => button.querySelector('svg[aria-hidden=true]'))"));
      await evaluate("const mode = document.querySelector('.backplot-toolbar select'); mode.value = 'advanced'; mode.dispatchEvent(new Event('change', { bubbles: true }))");
      await evaluate("document.querySelector('.cnc-options').open = true; document.querySelector('[name=automaticPreview]').click()");
      await evaluate("document.querySelector('.cnc-analysis .editor-actions button').click()");
      await eventually(() => evaluate("document.querySelector('.cnc-result')?.textContent.includes('G0 · 1')"));
      assert.match(await evaluate("document.querySelector('.cnc-issue').textContent"), /Строка 4.*H1/);
      await evaluate("document.querySelector('[name=lengths]').focus()");
      await command("Input.insertText", { text: "1=125.4" });
      await evaluate("document.querySelector('.cnc-analysis .editor-actions button').click()");
      await eventually(() => evaluate("document.querySelector('.cnc-result')?.textContent.includes('Z 225,4')"));
      await evaluate("document.querySelector('[name=programmedCoordinates]').click()");
      await evaluate("document.querySelector('.cnc-options').open = false; document.querySelector('.cnc-analysis .editor-actions button').click()");
      await eventually(() => evaluate("document.querySelector('.cnc-result')?.textContent.includes('Z 100')"));
      assert.match(await evaluate("document.querySelector('#backplot-diagnostics').textContent"), /без компенсации длины/);
      assert.match(await evaluate("document.querySelector('.cnc-result').textContent"), /G0 · 2/);
      await evaluate("document.querySelector('.plot-offsets').open = true; const field = document.querySelector('[aria-label=\"G55 X\"]'); field.value = '100'; field.focus(); field.blur(); document.querySelector('.plot-offsets').open = false");
      assert.equal(await evaluate("document.querySelector('[aria-label=\"G55 X\"]').value"), "100");
      const outlineWidth = await evaluate("document.querySelector('.outline').getBoundingClientRect().width");
      await evaluate("document.querySelector('.outline-toggle').click()");
      assert.ok(await eventually(() => evaluate(`document.querySelector('.outline-toggle').getAttribute('aria-expanded') === 'false' && document.querySelector('#program-outline-content').hidden && document.querySelector('.outline').getBoundingClientRect().width < ${outlineWidth}`)));
      await evaluate("document.querySelector('.outline-toggle').click()");
      await eventually(() => evaluate("document.querySelector('.outline-toggle').getAttribute('aria-expanded') === 'true' && document.querySelector('.outline-item')?.textContent.includes('O1000')"));
      await clickAction(5);
      await eventually(() => evaluate("document.querySelector('.cm-goto-line input[name=line]')?.getBoundingClientRect().height >= 30"));
      assert.ok(await evaluate("Array.from(document.querySelectorAll('.cm-goto-line button')).every((button) => button.getBoundingClientRect().height >= 30)"));
      await command("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
      await command("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
      await eventually(() => evaluate("!document.querySelector('.cm-goto-line')"));
      await clickAction(4);
      await eventually(() => evaluate("document.querySelector('.cm-search input[name=search]')?.getBoundingClientRect().height >= 30"));
      assert.ok(await evaluate("Array.from(document.querySelectorAll('.cm-search button')).every((button) => button.getBoundingClientRect().height >= 30)"));
      assert.equal(await evaluate("Array.from(document.querySelectorAll('.cm-search input[type=checkbox]')).filter((input) => input.getBoundingClientRect().width >= 17 && input.getBoundingClientRect().height >= 17).length"), 3);
      await evaluate("document.querySelector('.cm-search button[name=close]').click()");
      await evaluate("document.querySelector('.cm-content').focus()");
      const home = { key: "Home", code: "Home", modifiers: 2, windowsVirtualKeyCode: 36 };
      await command("Input.dispatchKeyEvent", { type: "rawKeyDown", ...home });
      await command("Input.dispatchKeyEvent", { type: "keyUp", ...home });
      await command("Input.insertText", { text: "(Edit) " });
      await eventually(() => evaluate("document.querySelector('.cm-content')?.textContent.includes('(Edit)')"));
      await clickAction(2);
      await eventually(async () => (await readFile(fixture, "utf8")) === "\ufeff(Edit) " + original.slice(1));
      await eventually(() => evaluate("!document.querySelector('.editor-actions button').disabled"));
      await clickAction(0);
      await eventually(() => evaluate("document.querySelectorAll('.document-tab').length === 2"));
      await command("Input.insertText", { text: "G54 G0 X2\nG55 G0 X3\nG55 G41 G1 X7 D1" });
      await eventually(() => evaluate("Number(document.querySelector('.backplot-viewport')?.dataset.segments) === 3"));
      assert.match(await evaluate("document.querySelector('#backplot-diagnostics').textContent"), /накладываться.*G41\/G42/);
      await evaluate("document.querySelector('.plot-offsets').open = true; document.querySelector('.plot-offset-actions button').click(); document.querySelector('.plot-offsets').open = false");
      await eventually(() => evaluate("Number(document.querySelector('.backplot-viewport')?.dataset.segments) === 2"));
      assert.match(await evaluate("document.querySelector('#backplot-diagnostics').textContent"), /Быстрые переходы/);
      assert.match(await evaluate("document.querySelector('.cnc-result').textContent"), /X 7/);
      await evaluate("document.querySelector('.cm-content').focus()");
      await command("Input.dispatchKeyEvent", { type: "rawKeyDown", ...home });
      await command("Input.dispatchKeyEvent", { type: "keyUp", ...home });
      await eventually(() => evaluate("document.querySelector('.editor-status').textContent.includes('Строка 1,')"));
      assert.match(await evaluate("document.querySelector('.backplot-frame').textContent"), /Строка 1.*X 2/);
      const beforeOrientation = await evaluate(`${cornerAxes}.innerHTML`);
      await evaluate("Array.from(document.querySelectorAll('.backplot-toolbar button')).find((button) => button.textContent === 'Сверху').click()");
      await eventually(() => evaluate(`${cornerAxes}.innerHTML !== ${JSON.stringify(beforeOrientation)}`));
      const [x, y] = await evaluate(`(() => {
        const canvas = document.querySelector('.backplot-viewport canvas');
        canvas.scrollIntoView({ block: 'nearest' });
        const rect = canvas.getBoundingClientRect();
        const fit = canvas.getContext('webgl2') ? 1 / 1.16 : 0.73;
        return [rect.left + rect.width / 2 + 51.5 * Math.min(rect.width, rect.height) * fit / 107,
          rect.top + rect.height / 2];
      })()`);
      await command("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", clickCount: 1, x, y });
      await command("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount: 1, x, y });
      await eventually(() => evaluate("document.querySelector('.editor-status').textContent.includes('Строка 3,')"));
      assert.match(await evaluate("document.querySelector('.backplot-frame').textContent"), /Строка 3.*X 7/);
      await evaluate("Array.from(document.querySelectorAll('.backplot-toolbar button')).find((button) => button.textContent === 'G0').click()");
      await eventually(() => evaluate("Number(document.querySelector('.backplot-viewport')?.dataset.segments) === 1"));
      await evaluate("Array.from(document.querySelectorAll('.backplot-toolbar button')).find((button) => button.textContent === 'G0').click()");
      await evaluate("document.querySelector('.cm-content').focus()");
      const end = { key: "End", code: "End", windowsVirtualKeyCode: 35 };
      await command("Input.dispatchKeyEvent", { type: "rawKeyDown", ...end });
      await command("Input.dispatchKeyEvent", { type: "keyUp", ...end });
      await command("Input.insertText", { text: "\nG68" });
      await eventually(() => evaluate("document.querySelector('.cnc-issue')?.textContent.includes('G68')"));
      assert.match(await evaluate("document.querySelector('.cnc-result').textContent"), /Траектория неполна/);
      await evaluate("document.querySelector('.backplot-readout-toggle').click()");
      assert.equal(await evaluate("document.querySelector('.cnc-result').getClientRects().length"), 0);
      assert.equal(await evaluate("document.querySelector('.cnc-issue').getClientRects().length"), 0);
      await evaluate("document.querySelector('.backplot-readout-toggle').click()");
      assert.match(await evaluate("document.querySelector('.cnc-issue').textContent"), /Строка 4/);
      assert.equal(await evaluate("Number(document.querySelector('.backplot-viewport').dataset.segments)"), 2);
      await evaluate("document.querySelector('.document-tab[data-active=true] button:last-child').click()");
      await evaluate("document.querySelector('.editor-prompt button').click()");
      await eventually(() => evaluate("document.querySelectorAll('.document-tab').length === 1 && document.querySelector('.cm-content')?.textContent.includes('(Edit)')"));
      const undo = { key: "z", code: "KeyZ", modifiers: 2, windowsVirtualKeyCode: 90 };
      await command("Input.dispatchKeyEvent", { type: "rawKeyDown", ...undo });
      await command("Input.dispatchKeyEvent", { type: "keyUp", ...undo });
      await eventually(() => evaluate("!document.querySelector('.cm-content')?.textContent.includes('(Edit)')"));
      await clickAction(3);
      await evaluate("document.querySelector('.editor-prompt button').click()");
      await selectFile(copyPath);
      try {
        await eventually(async () => (await readFile(copyPath, "utf8").catch(() => "")) === original);
      } catch (error) {
        const listing = await readdir(fixtureFolder);
        const status = await evaluate("document.querySelector('.editor-error')?.textContent ?? document.querySelector('.editor-status').textContent");
        throw new Error("Save As did not produce the expected temporary file: " + listing.join(", ") + " / " + status, { cause: error });
      }
      await eventually(() => evaluate("document.querySelector('.document-tab[data-active=true]').textContent.includes('copy.nc')"));
      const external = original + "M30\r\n";
      await writeFile(copyPath, external);
      await evaluate("document.querySelector('.cm-content').focus()");
      await command("Input.insertText", { text: "(Draft) " });
      await clickAction(2);
      await eventually(() => evaluate("Boolean(document.querySelector('.editor-error[role=alert]'))"));
      assert.equal(await readFile(copyPath, "utf8"), external);
      draftTitle = basename(copyPath);
      await eventually(() => evaluate("Boolean(document.querySelector('.backplot-readout-toggle'))"));
      await evaluate("document.querySelector('.outline-toggle').click(); document.querySelector('.backplot-readout-toggle').click()");
      assert.equal(await evaluate("document.querySelector('.outline[data-collapsed=true] h2').textContent"), "Структура программы");
      await evaluate("document.querySelector('.plot-origin-setting input').click()");
      await evaluate("Array.from(document.querySelectorAll('.backplot-toolbar button')).find((button) => button.textContent === 'G0').click()");
      savedEditorShare = await evaluate("document.querySelector('.pane-resizer').getAttribute('aria-valuenow')");
      await clickAction(6);
      const beforeSize = await evaluate("[innerWidth, innerHeight]");
      const requestedWidth = beforeSize[0] > 1100 ? 1080 : 1230;
      const setWindowSize = `
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class SmokeWindow {
    [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, uint flags);
}
'@
if (-not [SmokeWindow]::SetWindowPos((Get-Process -Id ${app.pid}).MainWindowHandle, [IntPtr]::Zero, 0, 0, ${requestedWidth}, 745, 22)) { exit 1 }
`;
      await powershell("powershell.exe", ["-NoProfile", "-EncodedCommand", Buffer.from(setWindowSize, "utf16le").toString("base64")], { windowsHide: true });
      savedWindowSize = await eventually(() => evaluate(`Math.abs(innerWidth - ${beforeSize[0]}) > 10 || Math.abs(innerHeight - ${beforeSize[1]}) > 10 ? [innerWidth, innerHeight] : null`));
      await evaluate("document.querySelectorAll('nav button')[1].click()");
      await chooseSetting(desktop, "theme", "solarized-dark", "document.documentElement.dataset.theme === 'solarized-dark'");
      await chooseSetting(desktop, "language", "uk", "document.documentElement.lang === 'uk-UA'");
      await saveCustomColors(desktop);

      await powershell("powershell.exe", ["-NoProfile", "-Command", `if (-not (Get-Process -Id ${app.pid}).CloseMainWindow()) { exit 1 }`], { windowsHide: true });
      const [code] = await Promise.race([exited, delay(5000).then(() => Promise.reject(new Error("Closing the editor timed out")))]);
      assert.equal(code, 0);
    });

    await withDesktop(async ({ evaluate, eventually }) => {
      await eventually(() => evaluate("document.querySelector('.cm-content')?.textContent.includes('(Draft)')"));
      await eventually(() => evaluate("document.documentElement.lang === 'uk-UA' && document.documentElement.dataset.theme === 'solarized-dark'"));
      assert.equal(await evaluate("document.querySelector('.body').style.getPropertyValue('--g-command')"), "#12ab34");
      await evaluate("document.querySelectorAll('nav button')[1].click()");
      await chooseSetting({ evaluate, eventually }, "language", "ru", "document.documentElement.lang === 'ru-RU'");
      await chooseSetting({ evaluate, eventually }, "theme", "graphite", "document.documentElement.dataset.theme === 'graphite'");
      await evaluate("document.querySelectorAll('nav button')[0].click()");
      assert.ok((await evaluate("document.querySelector('.document-tab[data-active=true]').textContent")).includes(draftTitle));
      assert.deepEqual(await evaluate("[innerWidth, innerHeight]"), savedWindowSize);
      assert.equal(await evaluate("document.querySelector('.shell').dataset.compact"), "true");
      assert.equal(await evaluate("document.querySelector('.outline').dataset.collapsed"), "true");
      assert.equal(await evaluate("Boolean(document.querySelector('#backplot-pane'))"), false);
      await evaluate("document.querySelector('.editor-workspace > .editor-actions > button[aria-expanded]').click()");
      await eventually(() => evaluate("document.querySelector('.backplot-readout-toggle')?.getAttribute('aria-expanded') === 'false'"));
      assert.equal(await evaluate("document.querySelector('.pane-resizer').getAttribute('aria-valuenow')"), savedEditorShare);
      assert.equal(await evaluate("Array.from(document.querySelectorAll('.backplot-toolbar button')).find((button) => button.textContent === 'G0').getAttribute('aria-pressed')"), "false");
      assert.equal(await evaluate("document.querySelector('[aria-label=\"G55 X\"]').value"), "100");
      assert.equal(await evaluate("document.querySelector('.plot-origin-setting input').checked"), false);
      await evaluate(`${toolButton}.click()`);
      await eventually(() => evaluate(`!!${toolDialog}`));
      assert.equal(await evaluate(`${toolDialog}.querySelector('[name="diameter-2"]').value`), "63");
      assert.equal(await evaluate(`${toolDialog}.querySelector('[name="stickout-2"]').value`), "42.5");
      await evaluate(`${toolDialog}.querySelector('button[type=button]').click()`);
      await evaluate("document.querySelector('.outline-toggle').click(); document.querySelector('.backplot-readout-toggle').click(); Array.from(document.querySelectorAll('.backplot-toolbar button')).find((button) => button.textContent === 'G0').click()");
      await evaluate("document.querySelector('.document-tab[data-active=true] button:last-child').click()");
      await eventually(() => evaluate("Boolean(document.querySelector('.editor-prompt'))"));
      await evaluate("document.querySelector('.editor-prompt button').click()");
      await eventually(() => evaluate("!document.querySelector('.cm-content')"));
      await delay(600);
    });
    console.log("Native NC open/save/save-as, CodeMirror tabs/history/search, outline, external-change protection and draft recovery passed.");
  } finally {
    await removeTemporary(fixtureFolder, "axisflow-fixture-");
  }
}
