const $ = (id) => document.getElementById(id);
const worker = new Worker("worker.js");
const pending = new Map();
let nextId = 1;

const ui = {
  state: null,
  email: "",
  cwd: "/",
  found: null,
  busy: false,
  creating: false,
  heartbeat: null,
  searchTimer: null,
  noticeTimer: null,
  onProgress: null,
  quota: {},
  dropped: null,
  rows: [],
  picked: new Set(),
  cursor: -1,
  anchor: 0,
  asking: null,
  sort: { key: "name", direction: 1 },
  opened: new Set(),
  closed: new Set(),
};

function call(op, ...args) {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, op, args });
  });
}

worker.onmessage = async ({ data }) => {
  if (data.type === "token") {
    try {
      worker.postMessage({ type: "token-reply", id: data.id, token: await Auth.tokenFor(data.account) });
    } catch (err) {
      worker.postMessage({ type: "token-reply", id: data.id, error: err.message });
    }
    return;
  }
  if (data.type === "boot") return bootStep();
  if (data.type === "progress") return ui.onProgress && ui.onProgress(data.done, data.total, data.idx);
  if (data.id === 0) {
    if (!data.ok) {
      $("boot").append(element("p", "note", data.error));
      return;
    }
    await call("start", Auth.sessionId());
    return showGate();
  }
  const waiter = pending.get(data.id);
  pending.delete(data.id);
  data.ok ? waiter.resolve(data.result) : waiter.reject(new Error(data.error));
};

const LOGO_D = ["...#", "...#", ".###", "#..#", "#..#", "#..#", ".@##"];

function pixels(rows) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", `0 0 ${rows[0].length} ${rows.length}`);
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("shape-rendering", "crispEdges");
  svg.setAttribute("aria-hidden", "true");
  rows.forEach((row, y) => {
    [...row].forEach((mark, x) => {
      if (mark === ".") return;
      const cell = document.createElementNS(ns, "rect");
      cell.setAttribute("x", x);
      cell.setAttribute("y", y);
      cell.setAttribute("width", 1);
      cell.setAttribute("height", 1);
      cell.setAttribute("class", mark === "@" ? "c1" : "c0");
      svg.append(cell);
    });
  });
  return svg;
}

const buildLogo = () => pixels(LOGO_D);

document.querySelectorAll(".logo").forEach((node) => node.append(buildLogo()));

function startDemo() {
  const root = $("demo");
  const content = "datadatadatadatada";
  const blocks = content.length;
  const drives = 3;
  const perDrive = blocks / drives;
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const hexDigit = () => "0123456789abcdef"[Math.floor(Math.random() * 16)];
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const wait = async (ms) => {
    await sleep(ms);
    while ($("gate").hidden) await sleep(400);
  };

  const lane = element("div", "lane");
  const fileBox = element("div", "col");
  const driveBox = element("div", "col");
  fileBox.append(element("span", "lab", "file"));
  driveBox.append(element("span", "lab", "your drives"));
  const fileGrid = element("div", "filegrid solid");
  fileBox.append(fileGrid);
  const driveRows = element("div", "driverows");
  driveBox.append(driveRows);
  lane.append(fileBox, driveBox);

  const fileCells = Array.from({ length: blocks }, () => fileGrid.appendChild(element("span", "cell plain")));
  const slots = Array.from({ length: drives }, (_, d) => {
    const line = element("div", "drow");
    const cells = element("span", "sq");
    line.append(element("span", "lab", "drive " + (d + 1)), cells);
    driveRows.append(line);
    return Array.from({ length: perDrive }, () => cells.appendChild(element("span", "cell slot")));
  });

  const steps = [
    ["your file", "you pick a file"],
    ["split", "it is cut into blocks"],
    ["encrypt", "every block is locked with a key made from your password"],
    ["send", "the locked blocks are spread across your google drives"],
  ];
  const stepper = element("div", "stages");
  const stages = steps.map(([text]) => stepper.appendChild(element("span", "", text)));
  const caption = element("p", "caption");
  root.append(lane, stepper, caption);

  const stage = (n) => {
    stages.forEach((node, i) => node.classList.toggle("on", i === n));
    caption.textContent = steps[n][1];
  };
  const glyphs = Array.from({ length: blocks }, hexDigit);
  const place = (cell, drive, glyph) => {
    cell.className = "cell enc " + shardClass(drive);
    cell.textContent = glyph;
  };

  const reset = () => {
    fileGrid.classList.add("solid");
    fileCells.forEach((cell, i) => { cell.className = "cell plain"; cell.textContent = content[i]; });
    slots.flat().forEach((cell) => { cell.className = "cell slot"; cell.textContent = ""; });
  };

  const encrypt = async (cell, index, delay) => {
    await wait(delay);
    cell.className = "cell enc s0 working";
    for (let n = 0; n < 9; n++) {
      cell.textContent = hexDigit();
      await sleep(60);
    }
    cell.textContent = glyphs[index];
    cell.className = "cell enc s0";
  };

  const fly = (index) => {
    const drive = index % drives;
    const target = slots[drive][Math.floor(index / drives)];
    const from = fileCells[index];
    const base = root.getBoundingClientRect();
    const start = from.getBoundingClientRect();
    const end = target.getBoundingClientRect();
    const ghost = element("span", "cell enc ghost " + shardClass(drive), glyphs[index]);
    ghost.style.left = end.left - base.left + "px";
    ghost.style.top = end.top - base.top + "px";
    root.append(ghost);
    from.className = "cell slot";
    from.textContent = "";
    ghost.animate(
      [{ transform: `translate(${start.left - end.left}px, ${start.top - end.top}px)` }, { transform: "translate(0, 0)" }],
      { duration: 700, easing: "cubic-bezier(0.5, 0, 0.2, 1)" },
    ).finished.then(() => {
      place(target, drive, glyphs[index]);
      ghost.remove();
    });
  };

  if (reduced) {
    fileGrid.classList.remove("solid");
    fileCells.forEach((cell) => { cell.className = "cell slot"; });
    slots.forEach((cells, d) => cells.forEach((cell, k) => place(cell, d, glyphs[k * drives + d])));
    stage(3);
    return;
  }

  (async () => {
    for (;;) {
      reset();
      stage(0);
      await wait(1800);
      stage(1);
      fileGrid.classList.remove("solid");
      await wait(1800);
      stage(2);
      await Promise.all(fileCells.map((cell, i) => encrypt(cell, i, i * 90)));
      await wait(1800);
      stage(3);
      for (let i = 0; i < blocks; i++) {
        fly(i);
        await wait(200);
      }
      await wait(2800);
    }
  })();
}

const BOOT_STEPS = ["crypto library", "vault engine"];
let bootDone = 0;

function bootStep() {
  const next = BOOT_STEPS[bootDone++];
  if (next) return bootLine(next);
  $("boot-steps").querySelectorAll(".active").forEach((line) => { line.className = "done"; });
}

function makeSelect(root, onChange) {
  const button = root.querySelector(".select-btn");
  const list = root.querySelector(".select-list");
  const label = root.querySelector(".select-label");
  const items = [...list.children];
  let active = Math.max(0, items.findIndex((item) => item.getAttribute("aria-selected") === "true"));

  const highlight = (index) => {
    active = index;
    items.forEach((item, n) => item.classList.toggle("active", n === index));
  };
  const open = () => {
    list.hidden = false;
    button.setAttribute("aria-expanded", "true");
    highlight(items.findIndex((item) => item.getAttribute("aria-selected") === "true"));
  };
  const close = () => {
    list.hidden = true;
    button.setAttribute("aria-expanded", "false");
  };
  const choose = (index) => {
    items.forEach((item, n) => item.setAttribute("aria-selected", String(n === index)));
    label.textContent = items[index].textContent;
    root.dataset.value = items[index].dataset.value;
    close();
    button.focus();
    onChange();
  };

  button.onclick = () => (list.hidden ? open() : close());
  button.onkeydown = (event) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step) {
      event.preventDefault();
      if (list.hidden) open();
      else highlight((active + step + items.length) % items.length);
    } else if (event.key === "Enter" && !list.hidden) {
      event.preventDefault();
      choose(active);
    } else if (event.key === "Escape" && !list.hidden) {
      event.stopPropagation();
      close();
    } else if (event.key === "Tab") {
      close();
    }
  };
  items.forEach((item, index) => {
    item.onmouseenter = () => highlight(index);
    item.onclick = () => choose(index);
  });
  document.addEventListener("click", (event) => {
    if (!root.contains(event.target)) close();
  });
}

const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;

function formatBytes(bytes) {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${unit ? value.toFixed(value < 10 ? 2 : 1) : value} ${units[unit]}`;
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function textButton(label, onclick, className = "") {
  const node = element("button", className, label);
  node.type = "button";
  node.onclick = onclick;
  return node;
}

const FOLDER = ["####......", "##########", "##########", "##########", "##########", "##########", "##########", "##########"];

function glyph() {
  const svg = pixels(FOLDER);
  svg.setAttribute("class", "glyph");
  return svg;
}

function accountIndex(email) {
  return ui.state ? ui.state.accounts.indexOf(email) : -1;
}

const DRIVE_SLOTS = 24;
const BASE_COLORS = ["#efe8dd", "#76abae", "#ff5722"];

function driveColor(index) {
  if (index < BASE_COLORS.length) return BASE_COLORS[index];
  const hue = Math.round((183 + 137.508 * (index - 2)) % 360);
  return `hsl(${hue} 32% 64%)`;
}

const palette = new CSSStyleSheet();
palette.replaceSync(Array.from({ length: DRIVE_SLOTS }, (_, i) => `.s${i} { color: ${driveColor(i)}; }`).join("\n"));
document.adoptedStyleSheets = [...document.adoptedStyleSheets, palette];

const shardClass = (index) => (index < 0 ? "sx" : "s" + (index % DRIVE_SLOTS));

const percentOf = (count, total) => Math.max(1, Math.round((count / total) * 100));

function shareBar(shards) {
  const box = element("span", "strip");
  if (!shards.length) return box;
  const counts = new Map();
  for (const email of shards) counts.set(email, (counts.get(email) || 0) + 1);
  const parts = [...counts].sort((x, y) => accountIndex(x[0]) - accountIndex(y[0]));
  const bar = element("span", "share");
  for (const [email, count] of parts) {
    const part = element("span", shardClass(accountIndex(email)));
    part.style.flexGrow = count;
    bar.append(part);
  }
  box.title = parts.map(([email, count]) => `${email} ${percentOf(count, shards.length)}%`).join(", ");
  box.append(bar);
  return box;
}

function lookup(path) {
  let node = ui.state.tree;
  for (const name of path.split("/").filter(Boolean)) {
    if (node.type !== "dir" || !node.children[name]) return null;
    node = node.children[name];
  }
  return node;
}

function weight(node) {
  return node.type === "file" ? node.size : Object.values(node.children).reduce((sum, child) => sum + weight(child), 0);
}

function entries(node, base) {
  const join = (name) => (base === "/" ? "" : base) + "/" + name;
  return Object.entries(node.children)
    .map(([name, child]) => ({ name, path: join(name), type: child.type, size: weight(child), shards: child.shards || [], encrypted: child.encrypted !== false }))
    .sort((a, b) => (b.type === "dir") - (a.type === "dir") || a.name.localeCompare(b.name));
}

const parentOf = (path) => "/" + path.split("/").filter(Boolean).slice(0, -1).join("/");

function syncDock() {
  $("dock").hidden = !$("transfers").children.length;
  document.body.classList.toggle("has-dock", !$("dock").hidden);
}

function notice(text, isError = false) {
  clearTimeout(ui.noticeTimer);
  $("notice").textContent = text;
  $("toast").classList.toggle("err", isError);
  if (text && !isError) ui.noticeTimer = setTimeout(() => notice(""), 5000);
}

function setBusy(text) {
  if (text && !$("boot").hidden) bootLine(text);
  $("busy-text").textContent = text || "";
  $("gate-busy").hidden = !text;
}

async function run(action, target = "app", label = "working") {
  if (ui.busy) {
    notice("wait for the current job to finish.", true);
    return false;
  }
  ui.busy = true;
  document.body.classList.add("busy");
  if (target === "gate") setBusy(label);
  try {
    await action();
    return true;
  } catch (err) {
    if (err.cancelled) return false;
    if (target === "gate") $("gate-note").textContent = err.message;
    else notice(err.message, true);
    return false;
  } finally {
    ui.busy = false;
    document.body.classList.remove("busy");
    if (target === "gate") setBusy("");
  }
}

function requireConnected() {
  const missing = ui.state.accounts.filter((email) => !Auth.isConnected(email));
  if (missing.length) throw new Error(`connect ${missing.join(", ")} first (see accounts)`);
}

const MAX_BLOCKS = 20;
const LINGER = 1200;

function transfer(label, owner = () => 0) {
  const row = element("div", "xfer");
  const box = element("span", "bar");
  const what = element("span", "what", label);
  row.append(what, box);
  $("transfers").append(row);
  while ($("transfers").children.length > 4) $("transfers").firstChild.remove();
  syncDock();

  let total = -1;
  let slots = [];
  let left = false;
  const build = (count) => {
    total = count;
    box.replaceChildren();
    slots = Array.from({ length: Math.min(count, MAX_BLOCKS) }, () => box.appendChild(element("span", "pending")));
  };
  const fill = (upto) => {
    slots.forEach((slot, i) => {
      if (i < upto) slot.className = shardClass(owner(Math.floor((i * total) / slots.length), i));
    });
  };
  const leave = (ms) => {
    if (left) return;
    left = true;
    setTimeout(() => { row.remove(); syncDock(); }, ms);
  };

  ui.onProgress = (done, count) => {
    if (count <= 0) return;
    if (count !== total) build(count);
    fill(Math.floor((done / count) * slots.length));
    if (done >= count) leave(LINGER);
  };

  return {
    finish() {
      ui.onProgress = null;
      fill(slots.length);
      leave(LINGER);
    },
    fail() {
      ui.onProgress = null;
      row.classList.add("bad");
      what.textContent = `${label} stopped`;
      left = false;
      leave(6000);
    },
  };
}

const uploadOwner = (drives) => (position, slot) => accountIndex(drives[slot % drives.length]);

async function tracked(bar, work) {
  try {
    const result = await work;
    bar.finish();
    return result;
  } catch (err) {
    bar.fail();
    throw err;
  }
}

function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

function toggleLabel(open) {
  if (open) return "close";
  return Auth.ownClientId ? "edit" : "use your own google project";
}

function revealGate() {
  $("boot").hidden = true;
  $("gate").hidden = false;
}

function bootLine(text) {
  const list = $("boot-steps");
  list.querySelectorAll(".active").forEach((line) => { line.className = "done"; });
  const line = element("li", "active", text);
  line.prepend(element("i"));
  list.append(line);
}

function showGate() {
  $("origin").textContent = location.origin;
  $("own-id").hidden = false;
  $("own-id-reset").hidden = !Auth.ownClientId;
  $("own-id-state").textContent = Auth.ownClientId ? "using your own google project" : "";
  $("own-id-toggle").textContent = toggleLabel(false);
  if (!Auth.clientId) {
    $("own-id-state").textContent = "none set";
    $("own-id-toggle").hidden = true;
    $("own-id-form").hidden = false;
    $("owner-note").hidden = false;
    $("why-default").hidden = true;
  } else if (Auth.remembered() || Auth.lastAccount()) {
    const email = Auth.lastAccount() || Auth.remembered();
    showUnlock(email);
    const automatic = Keep.has() && Auth.isConnected(email);
    if (!automatic) revealGate();
    return restoreSession(email).finally(() => {
      if ($("app").hidden) revealGate();
    });
  } else {
    $("signin").hidden = false;
  }
  revealGate();
}

function setPasswordMode(on, automatic = false) {
  $("forgot").hidden = !on;
  $("password").hidden = !on;
  document.querySelector('label[for="password"]').hidden = !on;
  $("unlock-btn").hidden = !on;
  $("mode").hidden = !on;
  $("resume").hidden = on || automatic;
  $("use-password").hidden = on || automatic;
}

function showUnlock(email) {
  ui.email = email;
  setPasswordMode(!Keep.has(), true);
  Auth.remember(email);
  $("who").textContent = email;
  $("about").hidden = true;
  $("signin").hidden = true;
  $("own-id").hidden = true;
  $("unlock").hidden = false;
  setCreating(false);
  $("password").focus();
}

function setNote(text, info = false) {
  $("gate-note").textContent = text;
  $("gate-note").classList.toggle("info", info);
}

async function openSaved(saved, email) {
  for (let attempt = 0; ; attempt++) {
    try {
      await call("open_with_key", saved.secret, JSON.stringify([email]));
      break;
    } catch (err) {
      if (/no longer matches/.test(err.message)) {
        await Keep.clear();
        throw new Error("the saved session expired. enter your password");
      }
      if (attempt >= 2) throw err;
      await new Promise((resolve) => setTimeout(resolve, 800));
    }
  }
}

function rememberDevice() {
  if (!Keep.enabled()) return;
  call("export_key")
    .then((key) => Keep.save(ui.email, key))
    .catch(() => {});
}

async function restoreSession(email) {
  const saved = await Keep.load();
  if (!saved || saved.email !== email) {
    setPasswordMode(true);
    return;
  }
  if (!Auth.isConnected(email)) {
    setPasswordMode(false);
    return;
  }
  setPasswordMode(false, true);
  const opened = await run(async () => {
    await openSaved(saved, email);
    await afterUnlock();
  }, "gate", "restoring your session");
  if (!opened) setPasswordMode(true);
}

function setCreating(creating) {
  ui.creating = creating;
  if (creating) setPasswordMode(true);
  $("repeat-box").hidden = !creating;
  if (creating) $("forgot").hidden = true;
  $("unlock-btn").textContent = creating ? "create vault" : "unlock";
  $("mode").textContent = creating ? "i already have a vault" : "create a new vault";
}

async function enterApp() {
  $("password").value = "";
  $("password2").value = "";
  $("gate-note").textContent = "";
  $("rec-input").value = "";
  if (!$("recover").hidden) showRecover(false);
  setCreating(false);
  $("boot").hidden = true;
  $("gate").hidden = true;
  $("app").hidden = false;
  ui.cwd = "/";
  ui.found = null;
  ui.opened.clear();
  ui.closed.clear();
  clearSelection();
  $("q").value = "";
  await refresh();
  clearInterval(ui.heartbeat);
  ui.heartbeat = setInterval(() => call("renew").catch((err) => notice(err.message, true)), 30000);
  rememberDevice();
}

async function loadQuota() {
  const ready = ui.state.accounts.filter((email) => Auth.isConnected(email));
  if (!ready.length) return;
  try {
    ui.quota = JSON.parse(await call("quota", JSON.stringify(ready)));
    renderAccounts();
    renderStatus();
  } catch (err) {
    ui.quota = {};
  }
}

async function refresh() {
  ui.state = JSON.parse(await call("state"));
  while (ui.cwd !== "/" && !(lookup(ui.cwd) && lookup(ui.cwd).type === "dir")) ui.cwd = parentOf(ui.cwd);
  renderAll();
  loadQuota();
}

function renderAll() {
  renderPath();
  renderTree();
  renderList();
  renderAccounts();
  renderSettings();
  renderUnfinished();
  renderStatus();
}

const PRESETS = { block_mb: [0.5, 1, 2, 4, 5], transfers: [1, 2, 4, 8, 16], kdf: [15, 16, 17] };
const SETTING_LABELS = { kdf: { 15: "2^15", 16: "2^16", 17: "2^17" } };

function renderSettings() {
  const { settings, limits } = ui.state;
  for (const key of Object.keys(limits)) {
    const box = $("set-" + key);
    box.replaceChildren();
    const [low, high] = limits[key];
    const save = (value) => run(async () => {
      await call("set_settings", JSON.stringify({ [key]: value }));
      await refresh();
    });
    for (const value of PRESETS[key]) {
      const label = (SETTING_LABELS[key] && SETTING_LABELS[key][value]) || String(value);
      const option = textButton(label, () => save(value));
      option.setAttribute("aria-pressed", String(settings[key] === value));
      box.append(option);
    }
    const custom = element("input", "custom");
    custom.type = "text";
    custom.inputMode = "decimal";
    custom.autocomplete = "off";
    custom.placeholder = `custom ${low}-${high}`;
    custom.title = "type a number and press enter";
    custom.setAttribute("aria-label", `custom value from ${low} to ${high}`);
    if (!PRESETS[key].includes(settings[key])) {
      custom.value = String(settings[key]);
      custom.setAttribute("aria-pressed", "true");
    }
    custom.onkeydown = (event) => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      const text = custom.value.trim();
      const value = Number(text);
      if (!text || !Number.isFinite(value) || value < low || value > high) {
        notice(`enter a number from ${low} to ${high}`, true);
        return;
      }
      save(value);
    };
    box.append(custom);
  }
  const stay = $("set-keep");
  stay.replaceChildren();
  for (const [label, value] of [["off", "off"], ["this tab", "tab"], ["1 day", "1"], ["7 days", "7"], ["30 days", "30"]]) {
    const option = textButton(label, async () => {
      await Keep.setMode(value);
      rememberDevice();
      renderSettings();
    });
    option.setAttribute("aria-pressed", String(Keep.mode() === value));
    stay.append(option);
  }
}

function renderUnfinished() {
  const box = $("unfinished");
  box.replaceChildren();
  box.hidden = !ui.state.unfinished.length;
  for (const item of ui.state.unfinished) {
    const row = element("div", "stalled");
    row.append(
      element("span", "name", item.path),
      element("span", "meta", `${item.done} of ${item.total} blocks saved`),
      textButton("continue", () => resume(item), "btn"),
      textButton("discard", () => run(async () => {
        await call("discard_upload", item.path);
        await refresh();
        notice(`discarded ${item.path}`);
      }), "btn quiet"),
    );
    box.append(row);
  }
}

function resume(item) {
  run(async () => {
    requireConnected();
    const [picked] = await pick(false);
    if (!picked) return;
    if (picked.file.size !== item.size || picked.file.lastModified !== item.stamp) {
      throw new Error("that is not the same file. choose the exact file you were uploading");
    }
    const drives = item.accounts && item.accounts.length ? item.accounts : ui.state.accounts;
    const bar = transfer(`uploading ${item.path}`, uploadOwner(drives));
    try {
      await tracked(bar, call("upload", picked.file, item.path, JSON.stringify({ accounts: item.accounts, encrypt: item.encrypt })));
      notice(`finished ${item.path}`);
    } finally {
      await refresh();
    }
  });
}

function renderStatus() {
  const { accounts, files, usage } = ui.state;
  const open = files.filter((file) => file.encrypted === false).length;
  $("top-email").textContent = ui.email;
  $("st-stored").textContent = formatBytes(files.reduce((sum, file) => sum + file.size, 0));
  $("st-warn").hidden = !open;
  $("st-warn").textContent = `${plural(open, "file")} not encrypted`;
  renderSpace(accounts);
  renderMap(accounts, usage);
}

function renderSpace(accounts) {
  const known = accounts.map((email) => ui.quota[email]).filter((space) => space && space.limit);
  $("space").hidden = !known.length;
  if (!known.length) return;
  const used = known.reduce((sum, space) => sum + space.used, 0);
  const limit = known.reduce((sum, space) => sum + space.limit, 0);
  $("space-bar").firstElementChild.style.width = Math.min(100, (used / limit) * 100) + "%";
  const scope = known.length < accounts.length ? `
${known.length} of ${accounts.length} drives counted` : "";
  $("space-text").textContent = `${formatBytes(used)} of ${formatBytes(limit)} used
${formatBytes(Math.max(0, limit - used))} free${scope}`;
}

function renderMap(accounts, usage) {
  const map = $("map");
  map.replaceChildren();
  accounts.forEach((email, index) => {
    if (!usage[email]) return;
    const part = element("span", shardClass(index));
    part.style.flexGrow = usage[email];
    map.append(part);
  });
}

function go(path) {
  clearSelection();
  ui.cwd = path;
  ui.found = null;
  $("q").value = "";
  $("search-note").textContent = "";
  $("search").classList.remove("on");
  renderAll();
}

function initGrip() {
  const grip = $("grip");
  const root = document.documentElement;
  const set = (width) => {
    const value = Math.max(200, Math.min(480, Math.round(width)));
    root.style.setProperty("--side", value + "px");
    return value;
  };
  const saved = Number(localStorage.getItem("drivenet.side"));
  if (saved) set(saved);
  const width = () => $("side").getBoundingClientRect().width;
  grip.onpointerdown = (event) => {
    grip.setPointerCapture(event.pointerId);
    grip.classList.add("drag");
    document.body.classList.add("resizing");
  };
  grip.onpointermove = (event) => {
    if (grip.hasPointerCapture(event.pointerId)) set(event.clientX - $("side").parentElement.getBoundingClientRect().left);
  };
  grip.onpointerup = (event) => {
    grip.releasePointerCapture(event.pointerId);
    grip.classList.remove("drag");
    document.body.classList.remove("resizing");
    localStorage.setItem("drivenet.side", String(Math.round(width())));
  };
  grip.onkeydown = (event) => {
    const step = { ArrowLeft: -16, ArrowRight: 16 }[event.key];
    if (!step) return;
    event.preventDefault();
    localStorage.setItem("drivenet.side", String(set(width() + step)));
  };
  grip.ondblclick = () => {
    root.style.removeProperty("--side");
    localStorage.removeItem("drivenet.side");
  };
}

function goUp() {
  go(ui.found ? ui.cwd : parentOf(ui.cwd));
}

function renderPath() {
  const nav = $("path");
  nav.replaceChildren();
  const parts = ui.cwd.split("/").filter(Boolean);
  const crumb = (label, path, current) => {
    const button = textButton(label, () => go(path));
    if (current) button.setAttribute("aria-current", "location");
    nav.append(button);
  };
  crumb("all files", "/", !parts.length);
  parts.forEach((part, index) => {
    nav.append(element("span", "", "›"));
    crumb(part, "/" + parts.slice(0, index + 1).join("/"), index === parts.length - 1);
  });
}

function renderTree() {
  const box = $("tree");
  box.replaceChildren();
  const walk = (node, path, name, depth) => {
    const folders = entries(node, path).filter((child) => child.type === "dir");
    const holdsCurrent = ui.cwd.startsWith(path === "/" ? "/" : path + "/");
    const open = !ui.closed.has(path) && (depth === 0 || holdsCurrent || ui.opened.has(path));
    const line = element("div", "branch");
    line.style.setProperty("--depth", depth);
    const toggle = textButton(folders.length ? (open ? "▾" : "▸") : "", () => {
      ui.opened[open ? "delete" : "add"](path);
      ui.closed[open ? "add" : "delete"](path);
      renderTree();
    }, "twist");
    toggle.disabled = !folders.length;
    toggle.setAttribute("aria-label", `${open ? "collapse" : "expand"} ${name}`);
    if (folders.length) toggle.setAttribute("aria-expanded", String(open));
    const label = textButton("", () => go(path), "folder");
    label.append(glyph(), element("span", "", name));
    if (path === ui.cwd) label.setAttribute("aria-current", "location");
    dropOnto(label, path);
    line.append(toggle, label);
    box.append(line);
    if (open) folders.forEach((child) => walk(lookup(child.path), child.path, child.name, depth + 1));
  };
  walk(ui.state.tree, "/", "all files", 0);
}

const SORTERS = {
  name: (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }),
  drives: (a, b) => new Set(a.shards).size - new Set(b.shards).size,
  size: (a, b) => a.size - b.size,
};

function sortRows(rows) {
  const { key, direction } = ui.sort;
  return rows.sort((a, b) => (b.type === "dir") - (a.type === "dir") || direction * (SORTERS[key](a, b) || SORTERS.name(a, b)));
}

const blockedFolder = (items, path) => items.some((item) => item.path === path || parentOf(item.path) === path || (item.type === "dir" && path.startsWith(item.path + "/")));

function dropOnto(node, path) {
  node.ondragover = (event) => {
    if (!ui.dragging || blockedFolder(ui.dragging, path)) return;
    event.preventDefault();
    node.classList.add("drop-on");
  };
  node.ondragleave = () => node.classList.remove("drop-on");
  node.ondrop = (event) => {
    event.preventDefault();
    event.stopPropagation();
    node.classList.remove("drop-on");
    const items = ui.dragging;
    ui.dragging = null;
    if (items && !blockedFolder(items, path)) sendToFolder(items, path);
  };
}

function makeRow(item, flat, index) {
  const dir = item.type === "dir";
  const row = element("div", "row" + (dir ? " is-dir" : ""));
  row.setAttribute("role", "option");
  row.dataset.index = index;
  const kind = element("span", "kind");
  if (dir) kind.append(glyph());
  const name = element("span", "name");
  name.append(element("span", "label", flat ? item.path : item.name));
  if (!dir && item.encrypted === false) name.append(element("span", "badge", "not encrypted"));
  const strip = shareBar(dir ? [] : item.shards);
  row.title = flat ? item.path : item.name;
  if (!flat) {
    row.draggable = true;
    row.ondragstart = (event) => {
      if (!ui.picked.has(item.path)) choose(index);
      ui.dragging = pickedItems();
      event.dataTransfer.setData("application/x-drivenet", "move");
      event.dataTransfer.effectAllowed = "move";
    };
    row.ondragend = () => { ui.dragging = null; };
    if (dir) dropOnto(row, item.path);
  }
  row.append(kind, name, strip, element("span", "size", formatBytes(item.size)));
  return row;
}

function renderList() {
  const list = $("list");
  list.replaceChildren();
  const flat = Boolean(ui.found);
  const rows = flat
    ? ui.found.map((hit) => {
      const node = lookup(hit.path);
      return { ...hit, size: node ? weight(node) : hit.size, shards: (node && node.shards) || [], encrypted: !node || node.encrypted !== false };
    })
    : entries(lookup(ui.cwd), ui.cwd);
  ui.rows = sortRows(rows);
  const present = new Set(ui.rows.map((item) => item.path));
  ui.picked = new Set([...ui.picked].filter((path) => present.has(path)));
  ui.asking = null;
  ui.cursor = Math.min(ui.cursor, ui.rows.length - 1);
  ui.rows.forEach((item, index) => list.append(makeRow(item, flat, index)));
  if (!ui.rows.length) {
    const none = flat ? "no matches." : ui.cwd === "/" ? "no files yet. drag files anywhere on this page, or press upload." : "this folder is empty. drag files here to add them.";
    list.append(element("div", "empty", none));
  }
  document.querySelectorAll(".cols button").forEach((button) => {
    const active = button.dataset.sort === ui.sort.key;
    button.dataset.arrow = active ? (ui.sort.direction > 0 ? "↑" : "↓") : "";
    button.setAttribute("aria-label", `sort by ${button.textContent}${active ? ", current" : ""}`);
  });
  paint();
}

const pickedItems = () => (ui.rows || []).filter((item) => ui.picked.has(item.path));

function paint() {
  const rows = [...document.querySelectorAll("#list .row:not(.creating)")];
  rows.forEach((row, index) => {
    const picked = ui.picked.has(ui.rows[index].path);
    row.classList.toggle("sel", picked);
    row.classList.toggle("cur", index === ui.cursor);
    row.setAttribute("aria-selected", String(picked));
    row.tabIndex = index === Math.max(0, ui.cursor) ? 0 : -1;
  });
  const items = pickedItems();
  $("cmd-download").hidden = !items.length;
  $("cmd-folder").hidden = !items.length;
  $("cmd-rename").hidden = items.length !== 1;
  $("cmd-move").hidden = !items.length;
  $("cmd-delete").hidden = !items.length;
  $("commands").hidden = Boolean(ui.asking);
  $("confirm").hidden = !ui.asking;
  if (ui.asking) $("confirm-text").textContent = `delete ${ui.asking.length === 1 ? ui.asking[0].path.split("/").pop() : plural(ui.asking.length, "item")}?`;
  const size = items.reduce((sum, item) => sum + item.size, 0);
  $("status-count").textContent = plural((ui.rows || []).length, "item") + (items.length ? ` · ${items.length} selected, ${formatBytes(size)}` : "");
}

function clearSelection() {
  ui.picked = new Set();
  ui.cursor = -1;
  ui.anchor = 0;
  ui.asking = null;
}

function choose(index, { toggle = false, range = false } = {}) {
  if (!ui.rows.length) return;
  const at = Math.max(0, Math.min(index, ui.rows.length - 1));
  if (range) {
    const [from, to] = [Math.min(ui.anchor, at), Math.max(ui.anchor, at)];
    ui.picked = new Set(ui.rows.slice(from, to + 1).map((item) => item.path));
  } else if (toggle) {
    const { path } = ui.rows[at];
    if (!ui.picked.delete(path)) ui.picked.add(path);
    ui.anchor = at;
  } else {
    ui.picked = new Set([ui.rows[at].path]);
    ui.anchor = at;
  }
  ui.cursor = at;
  ui.asking = null;
  paint();
  const row = $("list").children[at];
  row.focus({ preventScroll: true });
  row.scrollIntoView({ block: "nearest" });
}

function selectAll() {
  ui.picked = new Set(ui.rows.map((item) => item.path));
  ui.asking = null;
  paint();
}

function openItem(item) {
  if (!item) return;
  if (item.type === "dir") go(item.path);
  else downloadItems([item]);
}

function askDelete() {
  const items = pickedItems();
  if (!items.length) return;
  ui.asking = items;
  paint();
  $("confirm-no").focus();
}

function cancelDelete() {
  ui.asking = null;
  paint();
}

function confirmDelete() {
  const items = ui.asking;
  if (!items) return;
  cancelDelete();
  removeItems(items);
}

function closeMenu() {
  $("menu").hidden = true;
}

function openMenu(x, y, actions) {
  const menu = $("menu");
  menu.replaceChildren(...actions.map(([label, key, action]) => {
    const button = textButton("", () => {
      closeMenu();
      action();
    });
    button.setAttribute("role", "menuitem");
    button.append(element("span", "", label), element("span", "hint-key", key));
    return button;
  }));
  menu.hidden = false;
  menu.style.left = Math.max(8, Math.min(x, window.innerWidth - menu.offsetWidth - 8)) + "px";
  menu.style.top = Math.max(8, Math.min(y, window.innerHeight - menu.offsetHeight - 8)) + "px";
  menu.firstChild.focus();
}

function menuFor(items) {
  if (!items.length) {
    return [
      ["upload files", "u", () => $("up-files").click()],
      ["upload folder", "f", () => $("up-folder").click()],
      ["new folder", "n", newFolder],
      ["select all", "ctrl a", selectAll],
    ];
  }
  const [first] = items;
  const single = items.length === 1;
  const actions = [];
  if (single && first.type === "dir") actions.push(["open", "enter", () => openItem(first)]);
  actions.push(["download", "d", () => downloadItems(items)]);
  if (single && ui.found) actions.push(["show in folder", "", () => go(parentOf(first.path))]);
  if (single) actions.push(["rename", "r", () => renameItem(first)]);
  actions.push(["move to folder", "m", () => moveToFolder(items)]);
  actions.push(["change drives", "shift m", () => moveItems(items)]);
  actions.push(["delete", "x", askDelete]);
  return actions;
}

const rowIndex = (event) => {
  const row = event.target.closest(".row");
  return row ? Number(row.dataset.index) : -1;
};

$("list").addEventListener("click", (event) => {
  const index = rowIndex(event);
  if (index < 0) {
    clearSelection();
    return paint();
  }
  if (window.matchMedia("(pointer: coarse)").matches && ui.rows[index].type === "dir") return openItem(ui.rows[index]);
  choose(index, { toggle: event.ctrlKey || event.metaKey, range: event.shiftKey });
});

$("list").addEventListener("dblclick", (event) => {
  const index = rowIndex(event);
  if (index >= 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey) openItem(ui.rows[index]);
});

$("list").addEventListener("contextmenu", (event) => {
  event.preventDefault();
  const index = rowIndex(event);
  if (index < 0) {
    clearSelection();
    paint();
  } else if (!ui.picked.has(ui.rows[index].path)) {
    choose(index);
  }
  const box = event.target.getBoundingClientRect();
  openMenu(event.clientX || box.left, event.clientY || box.bottom, menuFor(pickedItems()));
});

document.addEventListener("pointerdown", (event) => {
  if (!$("menu").contains(event.target)) closeMenu();
});
window.addEventListener("resize", closeMenu);
window.addEventListener("blur", closeMenu);

document.querySelectorAll(".cols button").forEach((button) => {
  button.onclick = () => {
    const key = button.dataset.sort;
    ui.sort = { key, direction: ui.sort.key === key ? -ui.sort.direction : 1 };
    clearSelection();
    renderList();
  };
});

function setView(view) {
  $("explorer").dataset.view = view;
  document.querySelectorAll("[data-set-view]").forEach((button) => button.setAttribute("aria-pressed", String(button.dataset.setView === view)));
  try {
    localStorage.setItem("drivenet.view", view);
  } catch (err) {
    return;
  }
}

document.querySelectorAll("[data-set-view]").forEach((button) => {
  button.onclick = () => setView(button.dataset.setView);
});
$("cmd-download").onclick = () => downloadItems(pickedItems());
$("cmd-move").onclick = () => moveItems(pickedItems());
$("cmd-folder").onclick = () => moveToFolder(pickedItems());
$("cmd-rename").onclick = () => renameItem(pickedItems()[0]);
$("cmd-newfolder").onclick = newFolder;
$("cmd-delete").onclick = askDelete;
$("confirm-yes").onclick = confirmDelete;
$("confirm-no").onclick = cancelDelete;
setView((() => {
  try {
    return localStorage.getItem("drivenet.view") === "grid" ? "grid" : "list";
  } catch (err) {
    return "list";
  }
})());

function renderAccounts() {
  const list = $("accounts");
  list.replaceChildren();
  const { accounts, usage } = ui.state;
  accounts.forEach((email, index) => {
    const connected = Auth.isConnected(email);
    const held = usage[email] || 0;
    const item = element("li", "account " + shardClass(index));
    const tools = element("span", "acc-tools");
    const askToMove = () => {
      if (item.querySelector(".acc-move")) return;
      const panel = element("div", "acc-move");
      const buttons = element("div", "acc-move-buttons");
      const cancel = textButton("cancel", () => panel.remove(), "btn quiet");
      const confirmDrop = () => {
        const files = lostFiles(email);
        const names = files.slice(0, 4).join(", ") + (files.length > 4 ? ` and ${files.length - 4} more` : "");
        const yes = textButton("remove anyway", () => {
          panel.remove();
          dropAccount(email);
        }, "btn solid");
        const row = element("div", "acc-move-buttons");
        row.append(yes, cancel);
        panel.replaceChildren(
          element("p", "hint warning", files.length
            ? `${plural(files.length, "file")} use this drive and will be dropped from the vault: ${names}. their blocks cannot be read back.`
            : "the drive is removed from the vault. its vault copy is deleted too if the drive is connected."),
          row,
        );
      };
      let text = `${plural(held, "block")} on this drive must move to the other drives first.`;
      if (held && connected) {
        buttons.append(textButton("move and remove", () => {
          panel.remove();
          moveAndRemove(email, held);
        }, "btn solid"), textButton("remove without moving", confirmDrop, "btn quiet"), cancel);
      } else {
        text = held
          ? `${plural(held, "block")} live on this drive and it is not connected. connect it to move them, or remove it and drop the files that use it.`
          : "this drive is not connected, so its copy of the vault cannot be cleaned up.";
        buttons.append(textButton("remove anyway", confirmDrop, "btn quiet"), cancel);
      }
      panel.append(element("p", "", text), buttons);
      item.append(panel);
    };
    const idle = () => {
      tools.replaceChildren();
      if (!connected) {
        tools.append(textButton("connect", () => run(async () => {
          await Auth.connect(email);
          renderAccounts();
        }), "txt"));
      }
      tools.append(textButton("remove", () => {
        if (held || !connected) return askToMove();
        tools.replaceChildren(
          element("span", "ask", "remove?"),
          textButton("yes", () => run(async () => {
            await call("remove_account", email);
            await refresh();
            notice(`removed ${email}`);
          }), "txt"),
          textButton("no", idle, "txt"),
        );
      }, "txt danger"));
    };
    idle();
    const meta = element("div", "acc-meta");
    meta.append(plural(held, "block"));
    if (!connected) meta.append(" · ", element("span", "off", "not connected"));
    const space = ui.quota[email];
    if (space) meta.append(element("span", "space", ` · ${formatBytes(space.used)} of ${space.limit ? formatBytes(space.limit) : "unlimited"} used`));
    const top = element("div", "acc-top");
    top.append(element("span", "email", email));
    item.append(top, meta, tools);
    list.append(item);
  });
}

function editName(label, initial, commit, cancel, keepSame = false) {
  const input = element("input", "rename");
  input.type = "text";
  input.value = initial;
  input.maxLength = 255;
  input.spellcheck = false;
  input.setAttribute("aria-label", "name");
  label.replaceWith(input);
  input.focus();
  const dot = initial.lastIndexOf(".");
  input.setSelectionRange(0, dot > 0 ? dot : initial.length);
  let done = false;
  const end = (accept) => {
    if (done) return;
    done = true;
    const value = input.value.trim();
    if (accept && value && (keepSame || value !== initial)) commit(value);
    else cancel();
  };
  input.onkeydown = (event) => {
    event.stopPropagation();
    if (event.key === "Enter") end(true);
    else if (event.key === "Escape") end(false);
  };
  input.onblur = () => end(false);
  for (const type of ["click", "dblclick", "contextmenu", "pointerdown"]) input.addEventListener(type, (event) => event.stopPropagation());
}

function renameItem(item) {
  if (!item) return;
  const row = $("list").children[ui.rows.indexOf(item)];
  const label = row && row.querySelector(".label");
  if (!label) return;
  editName(label, item.path.split("/").pop(), async (name) => {
    const ok = await run(async () => {
      await call("rename", item.path, name);
      clearSelection();
      await refresh();
      if (ui.found) await runSearch();
    });
    if (!ok) renderList();
  }, renderList);
}

function newFolder() {
  if (ui.found) {
    notice("open a folder first.", true);
    return;
  }
  const list = $("list");
  const empty = list.querySelector(".empty");
  if (empty) empty.remove();
  const row = element("div", "row is-dir creating");
  const kind = element("span", "kind");
  kind.append(glyph());
  const name = element("span", "name");
  const slot = element("span", "label");
  name.append(slot);
  row.append(kind, name);
  for (const type of ["click", "dblclick", "contextmenu"]) row.addEventListener(type, (event) => event.stopPropagation());
  list.prepend(row);
  const base = ui.cwd === "/" ? "" : ui.cwd;
  editName(slot, "new folder", async (value) => {
    const ok = await run(async () => {
      await call("make_folder", `${base}/${value}`);
      await refresh();
    });
    if (!ok) renderList();
  }, renderList, true);
}

function sendToFolder(items, folder) {
  run(async () => {
    await call("move_items", JSON.stringify(items.map((item) => item.path)), folder);
    clearSelection();
    await refresh();
    if (ui.found) await runSearch();
    notice(`moved ${items.length === 1 ? items[0].path.split("/").pop() : plural(items.length, "item")} to ${folder === "/" ? "all files" : folder}`);
  });
}

function closeFolder() {
  $("folder-panel").hidden = true;
  $("scrim").hidden = true;
}

function moveToFolder(items) {
  if (!items.length) return;
  const folders = [];
  const walk = (node, path, name, depth) => {
    folders.push({ path, name, depth });
    Object.entries(node.children)
      .filter(([, child]) => child.type === "dir")
      .sort(([x], [y]) => x.localeCompare(y, undefined, { numeric: true }))
      .forEach(([childName, child]) => walk(child, (path === "/" ? "" : path) + "/" + childName, childName, depth + 1));
  };
  walk(ui.state.tree, "/", "all files", 0);
  let chosen = null;
  $("folder-summary").textContent = items.length === 1 ? items[0].path.split("/").pop() : plural(items.length, "item");
  const draw = () => {
    $("folder-list").replaceChildren(...folders.map(({ path, name, depth }) => {
      const option = element("button", "drive-pick", name);
      option.type = "button";
      option.style.marginLeft = depth * 16 + "px";
      option.style.width = `calc(100% - ${depth * 16}px)`;
      option.disabled = blockedFolder(items, path);
      option.setAttribute("aria-pressed", String(chosen === path));
      option.onclick = () => {
        chosen = path;
        draw();
      };
      return option;
    }));
    $("folder-go").disabled = chosen === null;
  };
  draw();
  $("folder-go").onclick = () => {
    const folder = chosen;
    closeFolder();
    sendToFolder(items, folder);
  };
  $("folder-panel").hidden = false;
  $("scrim").hidden = false;
}

function downloadItems(items) {
  if (!items.length) return;
  run(async () => {
    requireConnected();
    for (const item of items) {
      const dir = item.type === "dir";
      const name = item.path.split("/").pop();
      const bar = transfer(`downloading ${name}`, dir ? undefined : (idx) => accountIndex(item.shards[idx]));
      const blob = await tracked(bar, call(dir ? "download_folder" : "download", item.path));
      saveBlob(blob, dir ? name + ".zip" : name);
    }
  });
}

function removeItems(items) {
  run(async () => {
    requireConnected();
    try {
      for (const item of items) {
        const dir = item.type === "dir";
        const name = item.path.split("/").pop();
        const bar = transfer(`deleting ${name}`, dir ? undefined : (idx) => accountIndex(item.shards[idx]));
        await tracked(bar, call(dir ? "delete_folder" : "delete_file", item.path));
      }
    } finally {
      await refresh();
      if (ui.found) await runSearch();
    }
  });
}

function lostFiles(email) {
  const found = [];
  const walk = (node, base) => {
    for (const [name, child] of Object.entries(node.children)) {
      const path = (base === "/" ? "" : base) + "/" + name;
      if (child.type === "dir") walk(child, path);
      else if (child.shards.includes(email)) found.push(path);
    }
  };
  walk(ui.state.tree, "/");
  return found;
}

function dropAccount(email) {
  run(async () => {
    const lost = JSON.parse(await call("remove_account", email, false, true));
    await refresh();
    notice(lost.length ? `removed ${email} and dropped ${plural(lost.length, "file")}` : `removed ${email}`);
  });
}

function moveAndRemove(email, held) {
  run(async () => {
    requireConnected();
    const bar = transfer(`moving ${email}`);
    try {
      await tracked(bar, call("remove_account", email, true));
    } finally {
      await refresh();
    }
    notice(`moved ${plural(held, "block")} and removed ${email}`);
  });
}

function driveButton(email, index, on, onclick) {
  const option = element("button", "drive-pick");
  option.type = "button";
  option.append(element("span", shardClass(index), "■"), email);
  const space = ui.quota[email];
  if (space && space.limit) option.append(element("span", "space", `${formatBytes(Math.max(0, space.limit - space.used))} free`));
  option.setAttribute("aria-pressed", String(on));
  option.onclick = onclick;
  return option;
}

const shardsOf = (node) => (node.type === "file" ? node.shards : Object.values(node.children).flatMap(shardsOf));

function closeMove() {
  $("move-panel").hidden = true;
  $("scrim").hidden = true;
}

function moveItems(items) {
  if (!items.length) return;
  const all = ui.state.accounts;
  if (all.length < 2) {
    notice("add another drive first.", true);
    return;
  }
  try {
    requireConnected();
  } catch (err) {
    notice(err.message, true);
    return;
  }
  const label = items.length === 1 ? items[0].path.split("/").pop() : plural(items.length, "item");
  const picked = new Set(items.flatMap((item) => shardsOf(lookup(item.path))));
  $("move-summary").textContent = label;
  const draw = () => {
    const box = $("move-drives");
    box.replaceChildren(...all.map((email, index) => driveButton(email, index, picked.has(email), () => {
      picked[picked.has(email) ? "delete" : "add"](email);
      draw();
    })));
    $("move-go").disabled = !picked.size;
  };
  draw();
  $("move-go").onclick = () => {
    const targets = all.filter((email) => picked.has(email));
    closeMove();
    run(async () => {
      const bar = transfer(`moving ${label}`, uploadOwner(targets));
      let moved = 0;
      try {
        moved = await tracked(bar, call("relocate", JSON.stringify(items.map((item) => item.path)), JSON.stringify(targets)));
      } finally {
        await refresh();
        if (ui.found) await runSearch();
      }
      notice(moved ? `moved ${plural(moved, "block")} to ${plural(targets.length, "drive")}` : "already on those drives");
    });
  };
  $("move-panel").hidden = false;
  $("scrim").hidden = false;
}

let uploadResolve = null;

function finishUpload(options) {
  $("upload-panel").hidden = true;
  $("scrim").hidden = true;
  const resolve = uploadResolve;
  uploadResolve = null;
  if (resolve) resolve(options);
}

function chooseUpload(files) {
  return new Promise((resolve) => {
    let saved = {};
    try {
      saved = JSON.parse(localStorage.getItem("drivenet.uploadPrefs") || "{}");
    } catch (err) {
      saved = {};
    }
    const all = ui.state.accounts;
    const picked = new Set((saved.accounts || []).filter((email) => all.includes(email)));
    if (!picked.size) all.forEach((email) => picked.add(email));
    let encrypt = saved.encrypt !== false;
    $("upload-summary").textContent = `${plural(files.length, "file")}, ${formatBytes(files.reduce((sum, item) => sum + item.file.size, 0))} into ${ui.cwd}`;

    const draw = () => {
      const choice = $("up-encrypt");
      choice.replaceChildren();
      for (const [label, value] of [["encrypted", true], ["not encrypted", false]]) {
        const option = textButton(label, () => {
          encrypt = value;
          draw();
        });
        option.setAttribute("aria-pressed", String(encrypt === value));
        choice.append(option);
      }
      const note = $("up-encrypt-note");
      note.textContent = encrypt
        ? "aes-256-gcm. google only sees random bytes."
        : "stored as is. anyone with access to these google accounts can read it. blocks are still checked with sha-256.";
      note.classList.toggle("warning", !encrypt);

      const box = $("up-drives");
      box.replaceChildren();
      all.forEach((email, index) => {
        box.append(driveButton(email, index, picked.has(email), () => {
          if (!picked.has(email)) picked.add(email);
          else if (picked.size > 1) picked.delete(email);
          draw();
        }));
      });
      if (all.length > 1 && picked.size < all.length) {
        box.append(textButton("select all drives", () => {
          all.forEach((email) => picked.add(email));
          draw();
        }, "btn quiet"));
      }
    };
    draw();

    uploadResolve = resolve;
    $("upload-go").onclick = () => {
      const options = { encrypt, accounts: all.filter((email) => picked.has(email)) };
      try {
        localStorage.setItem("drivenet.uploadPrefs", JSON.stringify(options));
      } catch (err) {
        notice("could not remember these choices", true);
      }
      finishUpload(options);
    };
    $("upload-panel").hidden = false;
    $("scrim").hidden = false;
  });
}

async function startUpload(files) {
  if (!files.length) return;
  if (ui.busy) {
    notice("wait for the current job to finish.", true);
    return;
  }
  try {
    requireConnected();
    const options = await chooseUpload(files);
    if (options) await run(() => uploadAll(files, options));
  } catch (err) {
    notice(err.message, true);
  }
}

async function uploadAll(files, options) {
  const base = ui.cwd === "/" ? "" : ui.cwd;
  const total = files.reduce((sum, item) => sum + item.file.size, 0);
  try {
    for (const { file, rel } of files) {
      const bar = transfer(`uploading ${rel}`, uploadOwner(options.accounts));
      await tracked(bar, call("upload", file, `${base}/${rel}`, JSON.stringify(options)));
    }
  } finally {
    try { await refresh(); } catch (err) { notice(err.message, true); }
  }
  notice(`uploaded ${plural(files.length, "file")}, ${formatBytes(total)}`);
}

function pick(folder) {
  return new Promise((resolve) => {
    const input = $(folder ? "pick-folder" : "pick-files");
    input.onchange = () => {
      const files = [...input.files].map((file) => ({ file, rel: file.webkitRelativePath || file.name }));
      input.value = "";
      resolve(files);
    };
    input.oncancel = () => resolve([]);
    input.click();
  });
}

async function walkEntry(entry, prefix, files) {
  if (entry.isFile) {
    const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
    files.push({ file, rel: prefix + entry.name });
    return;
  }
  const reader = entry.createReader();
  for (;;) {
    const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
    if (!batch.length) return;
    for (const child of batch) await walkEntry(child, prefix + entry.name + "/", files);
  }
}

async function filesFromDrop(roots, plain) {
  const found = roots.filter(Boolean);
  if (!found.length) return plain.map((file) => ({ file, rel: file.name }));
  const files = [];
  for (const root of found) await walkEntry(root, "", files);
  return files;
}

async function runSearch() {
  const query = $("q").value.trim();
  const type = $("opt-type").dataset.value;
  $("search-note").textContent = "";
  $("search").classList.toggle("on", Boolean(query || type));
  clearSelection();
  if (!query && !type) {
    ui.found = null;
    return renderList();
  }
  try {
    ui.found = JSON.parse(await call("search", query, $("opt-exact").checked, $("opt-regex").checked, type));
  } catch (err) {
    $("search-note").textContent = err.message;
    return;
  }
  renderList();
}

function setCreatingFromNoVault() {
  setCreating(true);
  throw new Error("no vault under this account yet. repeat the password to create one.");
}

$("google").onclick = () => run(async () => {
  const email = await Auth.connect(ui.email || "");
  $("gate-note").textContent = "";
  showUnlock(email);
}, "gate", "waiting for google");

$("own-id-toggle").onclick = () => {
  const opening = $("own-id-form").hidden;
  $("own-id-form").hidden = !opening;
  $("own-id-toggle").textContent = toggleLabel(opening);
  if (opening) $("own-id-input").focus();
};

$("own-id-form").onsubmit = (event) => {
  event.preventDefault();
  const value = $("own-id-input").value.trim();
  if (!/^[\w.-]+\.apps\.googleusercontent\.com$/.test(value)) {
    $("gate-note").textContent = "that does not look like a google client id";
    return;
  }
  Auth.setClientId(value);
  location.reload();
};

$("own-id-reset").onclick = () => {
  Auth.setClientId("");
  location.reload();
};

$("switch").onclick = () => {
  Auth.forget();
  Keep.clear();
  $("unlock").hidden = true;
  $("connect-step").hidden = true;
  $("about").hidden = false;
  $("signin").hidden = !Auth.clientId;
  $("own-id").hidden = false;
  $("gate-note").textContent = "";
  ui.email = "";
};

$("mode").onclick = () => setCreating(!ui.creating);

$("unlock").onsubmit = (event) => {
  event.preventDefault();
  run(async () => {
    setNote("");
    const password = $("password").value;
    try {
      await Auth.ensure(ui.email);
    } catch (err) {
      $("signin").hidden = false;
      throw err;
    }
    if (!password) throw new Error("enter your password");
    if (ui.creating) {
      if (password.length < 10) throw new Error("use at least 10 characters");
      if (password !== $("password2").value) throw new Error("passwords do not match");
      await call("create", password, JSON.stringify([ui.email]));
      await Tabs.claim(ui.email);
      await enterApp();
    } else {
      try {
        await call("open_vault", password, JSON.stringify([ui.email]));
      } catch (err) {
        if (err.message.includes("no vault found")) setCreatingFromNoVault();
        throw err;
      }
      await afterUnlock();
    }
  }, "gate", ui.creating ? "creating your vault" : "checking your password");
};

const Tabs = {
  held: new Map(),
  async claim() {
    if (this.held.has("vault") || !navigator.locks) return true;
    for (let attempt = 0; attempt < 4; attempt++) {
      const got = await new Promise((resolve) => {
        navigator.locks.request("drivenet:vault", { ifAvailable: true }, (lock) => {
          if (!lock) {
            resolve(false);
            return null;
          }
          return new Promise((release) => {
            this.held.set("vault", release);
            resolve(true);
          });
        });
      });
      if (got) return true;
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    return false;
  },
  release() {
    const release = this.held.get("vault");
    if (release) release();
    this.held.delete("vault");
  },
};

async function beginSession() {
  setBusy("syncing vault copies");
  if (!(await Tabs.claim(ui.email))) {
    throw new Error("this vault is open in another tab of this browser. close that tab first");
  }
  try {
    await call("begin_session", Auth.browserId() + "-");
  } catch (err) {
    Tabs.release(ui.email);
    throw err;
  }
  await enterApp();
}

async function afterUnlock() {
  setBusy("reading your accounts");
  ui.state = JSON.parse(await call("state"));
  const missing = ui.state.accounts.filter((email) => !Auth.isConnected(email));
  if (!missing.length) return beginSession();
  setBusy("");
  $("unlock").hidden = true;
  $("recover").hidden = true;
  $("connect-step").hidden = false;
  const box = $("missing");
  box.replaceChildren();
  for (const email of missing) {
    const row = element("div", "miss");
    const status = element("span", "dim", "not connected");
    const button = textButton("connect", () => run(async () => {
      await Auth.connect(email);
      button.hidden = true;
      status.textContent = "connected";
      if (ui.state.accounts.every((account) => Auth.isConnected(account))) await beginSession();
    }, "gate", "waiting for google"), "btn");
    row.append(element("span", "email", email), status, button);
    box.append(row);
  }
}

function showRecover(on) {
  $("unlock").hidden = on;
  $("recover").hidden = !on;
  setNote("");
  $(on ? "rec-input" : "password").focus();
}

$("forgot").onclick = () => showRecover(true);
$("rec-back").onclick = () => showRecover(false);

$("recover").onsubmit = (event) => {
  event.preventDefault();
  run(async () => {
    const code = $("rec-input").value.replace(/\s+/g, "");
    if (!code) throw new Error("enter your recovery code");
    try {
      await call("open_with_key", code, JSON.stringify([ui.email]));
    } catch (err) {
      throw /damaged|no longer matches|Fernet|base64/i.test(err.message) ? new Error("that recovery code does not open this vault") : err;
    }
    await afterUnlock();
  }, "gate", "opening your vault");
};

$("use-password").onclick = () => {
  setPasswordMode(true);
  setNote("");
  $("password").focus();
};

$("resume").onclick = () => run(async () => {
  try {
    await Auth.ensure(ui.email);
  } catch (err) {
    $("signin").hidden = false;
    throw err;
  }
  const saved = await Keep.load();
  if (!saved || saved.email !== ui.email) throw new Error("no saved session. enter your password");
  await openSaved(saved, ui.email);
  await afterUnlock();
}, "gate", "signing in with google");

$("connect-skip").onclick = () => run(beginSession, "gate", "opening your vault");

$("connect-cancel").onclick = () => {
  call("abandon");
  $("connect-step").hidden = true;
  $("unlock").hidden = false;
  $("gate-note").textContent = "";
  $("password").value = "";
  $("password").focus();
};

$("notice-close").onclick = () => notice("");
initGrip();

$("lock").onclick = () => run(async () => {
  clearInterval(ui.heartbeat);
  try {
    await call("release");
  } finally {
    await Keep.clear();
    Tabs.release(ui.email);
    ui.state = null;
    $("app").hidden = true;
    $("gate").hidden = false;
    notice("");
    $("transfers").replaceChildren();
    syncDock();
    $("password").focus();
  }
});

function hideRecovery() {
  $("rec-out").hidden = true;
  $("rec-out").textContent = "";
  $("rec-save").hidden = true;
  $("rec-show").textContent = "show";
}

function openSettings(open) {
  if (!open) hideRecovery();
  $("settings-panel").hidden = !open;
  $("scrim").hidden = !open;
}

$("settings-toggle").onclick = () => openSettings($("settings-panel").hidden);
$("settings-close").onclick = () => openSettings(false);
function closeOverlays() {
  if (!$("upload-panel").hidden) finishUpload(null);
  closeMove();
  closeFolder();
  openSettings(false);
}

$("scrim").onclick = closeOverlays;
$("upload-close").onclick = () => finishUpload(null);
$("upload-cancel").onclick = () => finishUpload(null);
$("move-close").onclick = closeMove;
$("folder-close").onclick = closeFolder;
$("folder-cancel").onclick = closeFolder;
$("move-cancel").onclick = closeMove;

const spaced = (key) => key.match(/.{1,4}/g).join(" ");

$("rec-show").onclick = () => {
  if (!$("rec-out").hidden) return hideRecovery();
  run(async () => {
    $("rec-out").textContent = spaced(await call("export_key"));
    $("rec-out").hidden = false;
    $("rec-save").hidden = false;
    $("rec-show").textContent = "hide";
  });
};

$("rec-save").onclick = () => run(async () => {
  const text = `drivenet recovery code\naccount: ${ui.email}\n\n${spaced(await call("export_key"))}\n`;
  saveBlob(new Blob([text], { type: "text/plain" }), "drivenet-recovery.txt");
});

const blockList = (numbers) => `block${numbers.length > 1 ? "s" : ""} ${numbers.slice(0, 8).join(", ")}${numbers.length > 8 ? " ..." : ""}`;

function renderVerify(report) {
  const out = $("verify-out");
  out.replaceChildren();
  const scope = report.deep ? "full check" : "quick check";
  if (!report.problems.length) out.append(element("li", "ok", `${scope}: ${plural(report.checked, "block")} verified, no problems`));
  for (const item of report.problems) {
    const parts = [];
    if (item.missing.length) parts.push(`missing ${blockList(item.missing)}`);
    if (item.damaged.length) parts.push(`damaged ${blockList(item.damaged)}`);
    out.append(element("li", "bad", `${item.path}: ${parts.join(", ")}`));
  }
  if (report.unreachable.length) out.append(element("li", "dim", `not checked, not connected: ${report.unreachable.join(", ")}`));
}

const verify = (deep) => run(async () => {
  requireConnected();
  const bar = transfer(deep ? "checking every block" : "checking drives");
  renderVerify(JSON.parse(await tracked(bar, call("verify", deep))));
});

$("verify-quick").onclick = () => verify(false);
$("verify-deep").onclick = () => verify(true);

$("clean").onclick = () => run(async () => {
  requireConnected();
  const removed = await call("clean_orphans");
  await refresh();
  notice(removed ? `removed ${plural(removed, "unused block")}` : "nothing to clean up");
});

$("up-files").onclick = async () => startUpload(await pick(false));
$("up-folder").onclick = async () => startUpload(await pick(true));

const scheduleSearch = () => {
  clearTimeout(ui.searchTimer);
  ui.searchTimer = setTimeout(runSearch, 180);
};
$("search").onsubmit = (event) => event.preventDefault();
for (const id of ["q", "opt-exact", "opt-regex"]) $(id).addEventListener("input", scheduleSearch);
makeSelect($("opt-type"), scheduleSearch);

$("add-account").onclick = () => run(async () => {
  const email = await Auth.connect("");
  await call("add_account", email);
  await refresh();
  notice(`added ${email}`);
});

function columnCount() {
  const rows = [...document.querySelectorAll("#list .row:not(.creating)")];
  if ($("explorer").dataset.view !== "grid" || !rows.length) return 1;
  return rows.filter((row) => row.offsetTop === rows[0].offsetTop).length;
}

function menuKeys(event) {
  const buttons = [...$("menu").children];
  const at = buttons.indexOf(document.activeElement);
  const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
  if (step) {
    event.preventDefault();
    buttons[(at + step + buttons.length) % buttons.length].focus();
  } else if (event.key === "Escape" || event.key === "Tab") {
    event.preventDefault();
    closeMenu();
  }
}

document.addEventListener("keydown", (event) => {
  if ($("app").hidden || event.altKey) return;
  if (!$("menu").hidden) return menuKeys(event);
  const typing = ["INPUT", "SELECT", "TEXTAREA"].includes(event.target.tagName);
  const overlay = $("keys").open || !$("settings-panel").hidden || !$("upload-panel").hidden || !$("move-panel").hidden || !$("folder-panel").hidden;
  if (event.ctrlKey || event.metaKey) {
    if (event.key.toLowerCase() === "a" && !typing && !overlay) {
      event.preventDefault();
      selectAll();
    }
    return;
  }
  if ($("keys").open) {
    if (event.key === "?") $("keys").close();
    return;
  }
  if (overlay) {
    if (event.key === "Escape" || (event.key === "s" && !typing)) closeOverlays();
    return;
  }
  if (typing) {
    if (event.key === "Escape" && event.target === $("q")) {
      $("q").value = "";
      $("q").blur();
      runSearch();
    }
    return;
  }
  if (event.target.closest(".select")) return;
  const onList = event.target === document.body || Boolean(event.target.closest("#list"));
  if (!onList && ["Enter", " ", "ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"].includes(event.key)) return;
  const grid = $("explorer").dataset.view === "grid";
  const move = (step) => choose(ui.cursor < 0 ? 0 : ui.cursor + step, { range: event.shiftKey });
  const keys = {
    "/": () => $("q").focus(),
    ArrowDown: () => move(columnCount()),
    j: () => move(columnCount()),
    ArrowUp: () => move(-columnCount()),
    k: () => move(-columnCount()),
    ArrowRight: () => (grid ? move(1) : ui.rows[ui.cursor]?.type === "dir" && openItem(ui.rows[ui.cursor])),
    ArrowLeft: () => (grid ? move(-1) : goUp()),
    Backspace: goUp,
    Enter: () => openItem(ui.rows[ui.cursor]),
    " ": () => ui.cursor >= 0 && choose(ui.cursor, { toggle: true }),
    d: () => !ui.asking && downloadItems(pickedItems()),
    m: () => moveToFolder(pickedItems()),
    M: () => moveItems(pickedItems()),
    r: () => renameItem(pickedItems()[0]),
    F2: () => renameItem(pickedItems()[0]),
    x: askDelete,
    Delete: askDelete,
    y: confirmDelete,
    n: () => (ui.asking ? cancelDelete() : newFolder()),
    u: () => $("up-files").click(),
    f: () => $("up-folder").click(),
    a: () => $("add-account").click(),
    s: () => $("settings-toggle").click(),
    L: () => $("lock").click(),
    "?": () => $("keys").showModal(),
    Escape: () => {
      if (ui.asking) return cancelDelete();
      clearSelection();
      paint();
    },
  };
  const action = keys[event.key];
  if (!action) return;
  event.preventDefault();
  action();
});

let dragDepth = 0;
const canDrop = () => ui.state && !$("app").hidden;
document.addEventListener("dragenter", (event) => {
  event.preventDefault();
  if (!canDrop() || !event.dataTransfer.types.includes("Files")) return;
  dragDepth++;
  $("drop-to").textContent = `into ${ui.cwd}`;
  $("drop").hidden = false;
});
document.addEventListener("dragover", (event) => event.preventDefault());
document.addEventListener("dragleave", () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) $("drop").hidden = true;
});
document.addEventListener("drop", (event) => {
  event.preventDefault();
  dragDepth = 0;
  $("drop").hidden = true;
  if (!canDrop() || !event.dataTransfer.types.includes("Files")) return;
  const transfer = event.dataTransfer;
  const roots = [...transfer.items].map((item) => item.webkitGetAsEntry && item.webkitGetAsEntry());
  const plain = [...transfer.files];
  filesFromDrop(roots, plain).then(startUpload);
});

$("keys-open").onclick = () => $("keys").showModal();
$("keys-close").onclick = () => $("keys").close();

startDemo();

if (document.fonts) document.fonts.load("1em mask", "•");

let refreshing = false;
let lastRefreshWarning = 0;
async function keepFresh() {
  if (refreshing || !ui.state || $("app").hidden) return;
  const account = ui.state.accounts.find((email) => Auth.knows(email) && Auth.expiresIn(email) < 10 * 60 * 1000);
  if (!account) return;
  refreshing = true;
  try {
    await Auth.ensure(account, 10 * 60 * 1000);
  } catch (err) {
    if (Date.now() - lastRefreshWarning > 120000) {
      lastRefreshWarning = Date.now();
      notice(`google sign-in for ${account} could not refresh (${err.message})`, true);
    }
  } finally {
    refreshing = false;
  }
}
document.addEventListener("pointerdown", keepFresh, true);
document.addEventListener("keydown", keepFresh, true);
