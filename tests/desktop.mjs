// Manual macOS smoke test. Run with Node 22+ and a dedicated install directory (the parent of current/)
// as the first argument. CDP is scoped to the disposable Test.app we launch.
// The test opens real windows and may take focus. Use a dedicated desktop.
// --live uses the public site without signing in. Otherwise the guest gets
// a local synthetic document to test navigation and profile-bound media.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createServer } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { compareVersions, macVersion, tagFor } from "../version.mjs";
import { desktopArchive } from "../reuse/archive.mjs";
import { installation } from "../install.mjs";

const home = resolve(process.argv[2]);
const target = installation(home);
if (!process.argv.includes("--allow-window"))
  throw new Error("Needs a dedicated desktop. Pass --allow-window to open a test window.");
const live = process.argv.includes("--live");
const appIndex = process.argv.indexOf("--app");
const app =
  appIndex < 0 ? "/Applications/T3 Code (Nightly).app" : resolve(process.argv[appIndex + 1]);
const tag = tagFor(macVersion(app));
assert.equal(target.status().live?.tag, tag);
desktopArchive(app, tag);
const executable = execFileSync(
  "/usr/bin/plutil",
  ["-extract", "CFBundleExecutable", "raw", join(app, "Contents/Info.plist")],
  { encoding: "utf8" },
).trim();
console.log("Verified signed desktop and matching frontend", tag);
const start = performance.now();
const mark = (label) => console.log(Math.round(performance.now() - start), "ms", label);
async function port() {
  const s = createServer();
  s.listen(0, "127.0.0.1");
  await once(s, "listening");
  const p = s.address().port;
  s.close();
  await once(s, "close");
  return p;
}
async function until(label, fn, timeout = 50000) {
  const deadline = performance.now() + timeout;
  while (performance.now() < deadline) {
    const result = await fn();
    if (result) {
      mark(label);
      return result;
    }
    await sleep(100);
  }
  throw new Error("Timeout: " + label);
}
async function connect(target) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  let id = 0;
  const pending = new Map();
  function send(method, params = {}) {
    return new Promise((resolve, reject) => {
      pending.set(++id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }
  ws.onmessage = ({ data }) => {
    const msg = JSON.parse(data);
    if (msg.method === "Fetch.requestPaused") {
      const { requestId } = msg.params;
      void send("Fetch.fulfillRequest", {
        requestId,
        responseCode: 200,
        responseHeaders: [{ name: "Content-Type", value: "text/html; charset=utf-8" }],
        body: Buffer.from(fixture).toString("base64"),
      });
    }
    const item = pending.get(msg.id);
    if (!item) return;
    pending.delete(msg.id);
    if (msg.error) item.reject(new Error(msg.error.message));
    else item.resolve(msg.result);
  };
  ws.onclose = () => {
    for (const item of pending.values()) item.reject(new Error("CDP closed"));
  };
  async function evaluate(expression) {
    const r = await send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (r.exceptionDetails)
      throw new Error(r.exceptionDetails.exception?.description ?? "Evaluation failed");
    return r.result.value;
  }
  async function click(selector) {
    const point = await evaluate(
      `(()=>{let b=document.querySelector(${JSON.stringify(selector)});if(!b)return null;let r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`,
    );
    assert(point, "Missing " + selector);
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"])
      await send("Input.dispatchMouseEvent", { ...point, type, button: "left", clickCount: 1 });
  }
  return { evaluate, send, click, close: () => ws.close() };
}

const clip = readFileSync(join(target.current, "muse-defaults/light/idle.mp4")).toString("base64");
const fixture = `<!doctype html><body>
<div data-hatch-dock><div style="width:78px" data-testid="hatch-dock-rail" data-hatch-dock-rail>
<a data-testid="hatch-nav-chat" aria-expanded="false"></a></div>
<div data-testid="hatch-side-chats-panel-shell">
<button id="options" data-testid="hatch-side-chats-options"></button><div role="separator"></div></div></div>
<div data-hatch-full-page-shell id="shell" style="--hatch-shell-nav-inset:78px">
<div id="hatch-chat-scroll"></div><textarea data-hatch-composer-prehydration-input>unchanged</textarea>
<div data-hatch-avatar-host data-hatch-avatar-display-stage="chat-nav">
<button data-hatch-avatar-interaction role="button" aria-label="Fixture" id="avatar">
<video id="idle" data-hatch-avatar-layer data-hatch-avatar-slot="current" muted autoplay loop></video></button>
<span data-hatch-avatar-accessory="status-pill" aria-label="Fixture">Fixture</span>
<span data-hatch-connection-status-announcer></span></div></div>
<script>
idle.src=URL.createObjectURL(new Blob([Uint8Array.from(atob("${clip}"),c=>c.charCodeAt(0))],{type:"video/mp4"}));
const nav=document.querySelector('a');
const closeButton=document.createElement("button");closeButton.dataset.testid="hatch-status-panel-close";
closeButton.onclick=()=>closeButton.remove();avatar.onclick=()=>shell.append(closeButton);
const pin=(value,open=true)=>{shell.dataset.hatchSideChatsPanelPinned=String(value);nav.ariaExpanded=String(open)};
pin(false,false);
addEventListener("hatch-toggle-side-chats",()=>nav.ariaExpanded=String(nav.ariaExpanded!=="true"));
document.querySelector('[role=separator]').onpointerup=()=>pin(false,false);
options.onkeydown=()=>{
 const menu=document.createElement('div');menu.id='optionsMenu';options.setAttribute("aria-controls",menu.id);
 const item=document.createElement("button");item.role="menuitemcheckbox";item.ariaChecked=shell.dataset.hatchSideChatsPanelPinned;
 item.onclick=()=>{pin(item.ariaChecked!=="true");menu.remove()};menu.append(item);document.body.append(menu)
};
</script>`;
let child, host, guest;
const temp = mkdtempSync("/private/tmp/mwt-desktop-");
const copy = join(temp, "Test.app");
try {
  execFileSync("/bin/cp", ["-cR", app, copy]);
  const debug = await port(),
    server = await port();
  const user = join(temp, "user"),
    data = join(temp, "t3"),
    tmp = join(temp, "tmp");
  for (const path of [user, join(data, "userdata"), tmp]) mkdirSync(path, { recursive: true });
  writeFileSync(
    join(data, "userdata", "desktop-settings.json"),
    JSON.stringify({
      customFrontend: { directory: target.current },
      mainWindowBounds: { x: 45, y: 55, width: 1430, height: 820 },
    }),
  );
  child = spawn(
    join(copy, "Contents/MacOS", executable),
    [
      "--use-mock-keychain",
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding",
      "--remote-debugging-port=" + debug,
    ],
    {
      cwd: temp,
      env: {
        HOME: user,
        CFFIXED_USER_HOME: user,
        T3CODE_HOME: data,
        T3CODE_PORT: String(server),
        T3CODE_DISABLE_AUTO_UPDATE: "1",
        PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
        USER: process.env.USER,
        LANG: "en_US.UTF-8",
        SHELL: "/bin/zsh",
        TMPDIR: tmp,
      },
      stdio: "ignore",
    },
  );
  mark("isolated launch");
  const targets = async () => {
    try {
      return await (await fetch("http://127.0.0.1:" + debug + "/json/list")).json();
    } catch {
      return [];
    }
  };
  host = await connect(
    await until("desktop", async () =>
      (await targets()).find((t) => t.type === "page" && t.url.startsWith("t3code://app/")),
    ),
  );
  const evaluate = host.evaluate;
  const entry = 'button[aria-label="Muse"]';
  await until("decoded idle", async () => {
    try {
      return await evaluate(
        `(()=>{const b=[...document.querySelectorAll("button")].find(b=>["Skip for now","Start without an agent","Continue without project"].includes(b.innerText));b?.click();return document.querySelector('${entry} video')?.videoWidth>0})()`,
      );
    } catch {
      return false;
    }
  });
  assert(await evaluate("window.desktopBridge.isCustomFrontend()"));
  assert.equal(
    await evaluate("window.desktopBridge.getUpdateState().then(s=>s.currentVersion)"),
    tag.slice(1),
  );
  mark("real custom frontend bridge and desktop version");
  assert(
    await evaluate(
      `(()=>{const b=document.querySelector('${entry}');const p=b.parentElement.getBoundingClientRect(),r=b.getBoundingClientRect();return !document.querySelector('webview')&&Math.abs(p.right-r.right-(r.left-p.left))<1&&r.width<p.width*.75})()`,
    ),
  );
  await evaluate(
    `(()=>{const input=document.querySelector('input[type=search]');input.focus();document.execCommand('insertText',false,'fixture')})()`,
  );
  await until("search hides entry", () => evaluate(`!document.querySelector('${entry}')`));
  for (const type of ["keyDown", "keyUp"])
    await host.send("Input.dispatchKeyEvent", {
      type,
      key: "Escape",
      code: "Escape",
      windowsVirtualKeyCode: 27,
    });
  if (compareVersions(tag, "0.1.17") >= 0) {
    await until("recent searches keep entry hidden", () =>
      evaluate(
        `!!document.querySelector('#sidebar-thread-search-results')&&!document.querySelector('${entry}')&&!document.querySelector('input[type=search]').value`,
      ),
    );
    await evaluate("document.activeElement.blur()");
    await until("leaving search restores entry", () =>
      evaluate(`!!document.querySelector('${entry}')`),
    );
  } else {
    await until("escape clears search and restores entry", () =>
      evaluate(
        `!document.querySelector('input[type=search]').value&&!!document.querySelector('${entry}')`,
      ),
    );
    await evaluate("document.activeElement.blur()");
  }
  await host.click(entry);
  const g = await until("guest created", async () =>
    (await targets()).find((t) => t.type === "webview"),
  );
  guest = await connect(g);
  if (!live) {
    await guest.send("Fetch.enable", {
      patterns: [{ urlPattern: "https://muse.ai/*", resourceType: "Document" }],
    });
    await guest.send("Page.navigate", { url: "https://muse.ai/" });
  }
  await until("visible persistent guest", () =>
    evaluate(
      `(()=>{let g=document.querySelector('webview');return location.hash==="#/muse"&&g?.partition?.startsWith("persist:")&&g.parentElement.style.visibility==="visible"&&g.getBoundingClientRect().width>1024})()`,
    ),
  );
  async function roundTrip(selector) {
    const wc = await evaluate('document.querySelector("webview").getWebContentsId()');
    assert(wc > 0);
    await evaluate('window.__TSR_ROUTER__.navigate({to:"/"}).then(()=>true)');
    await until("guest parked", () =>
      evaluate('document.querySelector("webview")?.parentElement.style.visibility==="hidden"'),
    );
    await sleep(300);
    await host.click(selector);
    await until("guest resumed", () =>
      evaluate('document.querySelector("webview")?.parentElement.style.visibility==="visible"'),
    );
    assert.equal(await evaluate('document.querySelector("webview").getWebContentsId()'), wc);
    mark("same webContentsId " + wc);
  }
  if (live) {
    await until("real login", async () => {
      if (await evaluate("!!document.querySelector('main [role=alert]')"))
        throw new Error("Desktop reported a login page failure.");
      try {
        return await guest.evaluate(
          `(()=>{const i=document.querySelector('input[autocomplete~=username][inputmode=email]');if(location.origin!=="https://muse.ai"||!i||document.readyState!=="complete")return false;i.focus();return document.activeElement===i})()`,
        );
      } catch {
        return false;
      }
    });
    await roundTrip(entry);
  } else {
    await until("synthetic main chat + live bot", () =>
      evaluate(
        `document.querySelector('nav[aria-label=Muse]')?.innerText.includes('Main chat')&&document.querySelector('button[aria-label="Muse · Fixture"] video')?.src.startsWith("blob:")`,
      ),
    );
    await guest.evaluate('history.pushState({},"","/thread/fixture")');
    await until("side chat", () =>
      evaluate(`document.querySelector('nav[aria-label=Muse]')?.innerText.includes('Side chat')`),
    );
    const menu = 'button[aria-label="Muse layout"]';
    // A theme can change while Muse is mounted. Exercise both controls without re-rendering.
    assert.deepEqual(await evaluate(`(() => {
      const header = document.querySelector('.mwt-workspace [data-chat-header]');
      const group = header.querySelector('[data-panel-layout-controls]');
      header.style.setProperty('--workspace-titlebar-control-size', '36px');
      header.style.setProperty('--spacing', '5px');
      try {
        return [getComputedStyle(group).gap, ...Array.from(
          group.querySelectorAll('[data-slot="tooltip-trigger"]'), b => [b.offsetWidth, b.offsetHeight]
        )];
      } finally {
        header.style.removeProperty('--workspace-titlebar-control-size');
        header.style.removeProperty('--spacing');
      }
    })()`), ['5px', [36, 36], [36, 36]]);
    async function toggle(n) {
      await host.click(menu);
      await until("layout ready", () =>
        evaluate(
          `document.querySelectorAll('[role=menuitemcheckbox]:not([aria-disabled=true])').length===3`,
        ),
      );
      await sleep(240);
      await evaluate(`document.querySelectorAll('[role=menuitemcheckbox]')[${n}].click()`);
      await sleep(350);
    }
    for (const i of [0, 1, 2]) await toggle(i);
    const layout = `[!document.querySelector("style[data-mwt-hide-rail]"),shell.dataset.hatchSideChatsPanelPinned==="true",!!document.querySelector("[data-testid=hatch-status-panel-close]"),nav.ariaExpanded,document.querySelector("textarea").value]`;
    assert.deepEqual(await guest.evaluate(layout), [true, true, true, "true", "unchanged"]);
    await toggle(1);
    assert.deepEqual(await guest.evaluate(layout), [true, false, true, "true", "unchanged"]);
    await toggle(1);
    await host.click(menu);
    await until("menu", () =>
      evaluate(`document.querySelectorAll('[role=menuitemradio]').length===2`),
    );
    const radioMarks = `(()=>{return [...document.querySelectorAll('[role=menuitemradio]')].map(r=>{const m=r.querySelector('svg.mwt-radio-mark');const s=m?getComputedStyle(m):null;return {checked:r.getAttribute('aria-checked'),visible:!!m&&s.visibility!=='hidden'&&Number(s.opacity)>0}})})()`;
    assert.deepEqual(await evaluate(radioMarks), [
      { checked: "true", visible: true },
      { checked: "false", visible: false },
    ]);
    await evaluate(`document.querySelectorAll('[role=menuitemradio]')[1].click()`);
    await until("transparent header", () =>
      evaluate(
        `(()=>{let i=document.querySelector('nav[aria-label=Muse] img');if(i?.naturalWidth!==112)return false;let c=document.createElement('canvas');c.width=c.height=112;let x=c.getContext('2d');x.drawImage(i,0,0);return x.getImageData(0,0,1,1).data[3]===0&&x.getImageData(56,56,1,1).data[3]===255})()`,
      ),
    );
    await host.click(menu);
    await until("reopened menu single check", () =>
      evaluate(`document.querySelectorAll('[role=menuitemradio]').length===2`),
    );
    assert.deepEqual(await evaluate(radioMarks), [
      { checked: "false", visible: false },
      { checked: "true", visible: true },
    ]);
    await host.click(menu);
    await roundTrip('button[aria-label="Muse · Fixture"]');
    assert.deepEqual(await guest.evaluate(layout), [true, true, true, "true", "unchanged"]);
    await host.click(menu);
    await until("collapse all", () => evaluate(`!!document.querySelector('[role=menuitem]')`));
    await sleep(220);
    await evaluate(`document.querySelector('[role=menuitem]').click()`);
    await sleep(400);
    assert.deepEqual(await guest.evaluate(layout), [false, false, false, "false", "unchanged"]);
    assert(await guest.evaluate('location.pathname==="/thread/fixture"'));
    await until(
      "profile cache",
      () =>
        evaluate(
          `new Promise(resolve=>{let r=indexedDB.open("muse-with-t3:avatars");r.onsuccess=()=>{let db=r.result;let read=db.transaction("profiles").objectStore("profiles").getAll();read.onsuccess=()=>{resolve(read.result.some(v=>v.name==="Fixture"&&v.light?.idle?.size>0));db.close()}}})`,
        ),
      7000,
    );
    await guest.evaluate(
      `document.body.innerHTML='<input autocomplete="username" inputmode="email">'`,
    );
    await until("logout resets identity", () => evaluate(`!!document.querySelector('${entry}')`));
  }
  mark("pass");
} finally {
  guest?.close();
  host?.close();
  if (child?.pid && child.exitCode === null && child.signalCode === null) {
    const exit = once(child, "exit");
    child.kill("SIGTERM");
    const timer = setTimeout(() => child.kill("SIGKILL"), 7000);
    await exit;
    clearTimeout(timer);
  }
  rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
}
