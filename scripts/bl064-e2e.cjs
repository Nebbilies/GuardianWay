"use strict";

// Real HTTP and browser E2E against disposable services. Requires the repository's
// installed dependencies and the existing local Chromium/FFmpeg browser cache.
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const assert = require("node:assert/strict");
const { spawn, spawnSync, execFileSync } = require("node:child_process");
const { pipeline } = require("node:stream/promises");
const { randomBytes } = require("node:crypto");
const { PostgreSqlContainer } = require("@testcontainers/postgresql");
const { GenericContainer } = require("testcontainers");
const { PrismaClient } = require("@prisma/client");
const { PrismaPg } = require("@prisma/adapter-pg");
const bcrypt = require("bcrypt");

const root = path.resolve(__dirname, "..");
// Share the disposable services, CDP browser and live screen recorder with BL-091.
const bl091 = process.argv.includes("--bl091");
const bl017 = process.argv.includes("--bl017");
const bl010 = process.argv.includes("--bl010");
const smokeOnly = process.argv.includes("--smoke-only");
const scenario = bl010 ? "bl010" : bl017 ? "bl017" : bl091 ? "bl091" : "bl064";
const output = path.join(
  root,
  "artifacts",
  scenario,
  ...(smokeOnly ? ["smoke"] : []),
);
const apiOrigin = "http://localhost:8100";
const webOrigin = "http://localhost:3100";
const browserCache = path.join(process.env.LOCALAPPDATA, "ms-playwright");
const day = "2026-12-15";
const password = "E2e!" + randomBytes(18).toString("base64url");
const report = {
  startedAt: new Date().toISOString(),
  smoke: [],
  e2e: [],
  cleanup: false,
};
const children = [];
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let postgres, redis, db, browser, profile;
fs.mkdirSync(output, { recursive: true });

function passed(group, name) {
  report[group].push({
    name,
    status: "passed",
    at: new Date().toISOString(),
  });
  console.log("PASS " + group + ": " + name);
}
async function api(url, { method = "GET", body, token, status = 200 } = {}) {
  const response = await fetch(apiOrigin + url, {
    method,
    headers: {
      ...(body ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: "Bearer " + token } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(30000),
  });
  const value = await response.json();
  assert.equal(
    response.status,
    status,
    `${method} ${url}: ${response.status} (${value.code || "success"})`,
  );
  return value;
}
async function ready(url) {
  for (let attempt = 0; attempt < 180; attempt++) {
    try {
      if ((await fetch(url, { signal: AbortSignal.timeout(3000) })).ok) return;
    } catch {}
    await delay(500);
  }
  throw new Error("Service failed readiness: " + url);
}
function service(name, args, cwd, env) {
  const fd = fs.openSync(path.join(output, name + ".log"), "w");
  const child = spawn(process.execPath, args, {
    cwd,
    env,
    windowsHide: true,
    stdio: ["ignore", fd, fd],
  });
  fs.closeSync(fd);
  children.push(child);
  return child;
}
async function account(schoolId, role, label) {
  return db.userAccount.create({
    data: {
      schoolId,
      role,
      email: `bl064-${label}@example.invalid`,
      displayName: `BL064 ${label}`,
      passwordHash: await bcrypt.hash(password, 10),
      status: "ACTIVE",
      activatedAt: new Date(),
    },
  });
}
async function login(user) {
  return (
    await api("/api/auth/token/login", {
      method: "POST",
      body: { email: user.email, password },
    })
  ).session.accessToken;
}
function cachedExecutable(directoryPattern, executablePaths, name) {
  const directories = fs
    .readdirSync(browserCache)
    .filter((item) => directoryPattern.test(item))
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  for (const directory of directories) {
    for (const executablePath of executablePaths) {
      const candidate = path.join(browserCache, directory, executablePath);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  throw new Error(
    `A local ${name} installation is required in ${browserCache}`,
  );
}

async function connectBrowser() {
  const chromium = cachedExecutable(
    /^chromium-\d+$/,
    ["chrome-win64/chrome.exe", "chrome-win/chrome.exe"],
    "Chromium",
  );
  profile = fs.mkdtempSync(path.join(os.tmpdir(), "gw-bl064-browser-"));
  const processHandle = spawn(
    chromium,
    [
      "--headless",
      "--disable-gpu",
      "--window-size=1440,1100",
      "--force-device-scale-factor=1",
      "--no-first-run",
      "--no-default-browser-check",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      "about:blank",
    ],
    { windowsHide: true, stdio: "ignore" },
  );
  children.push(processHandle);
  await new Promise((resolve, reject) => {
    processHandle.once("spawn", resolve);
    processHandle.once("error", reject);
  });
  const portFile = path.join(profile, "DevToolsActivePort");
  for (let attempt = 0; !fs.existsSync(portFile) && attempt < 100; attempt++)
    await delay(100);
  assert(fs.existsSync(portFile), "Chromium did not expose its debugger");
  const port = fs.readFileSync(portFile, "utf8").split(/\r?\n/)[0];
  const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  const socket = new WebSocket(
    targets.find((item) => item.type === "page").webSocketDebuggerUrl,
  );
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  const pending = new Map(),
    requests = new Map(),
    responses = [],
    finished = new Set(),
    errors = [];
  let sequence = 0;
  socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(data);
    if (message.method === "Page.screencastFrame") {
      send("Page.screencastFrameAck", {
        sessionId: message.params.sessionId,
      }).catch(() => {});
      recordFrame(message.params.data);
    }
    if (message.method === "Network.requestWillBeSent")
      requests.set(message.params.requestId, message.params.request);
    if (message.method === "Network.responseReceived")
      responses.push({
        ...message.params.response,
        requestId: message.params.requestId,
        method: requests.get(message.params.requestId)?.method,
      });
    if (message.method === "Network.loadingFinished")
      finished.add(message.params.requestId);
    if (message.method === "Runtime.exceptionThrown")
      errors.push(message.params.exceptionDetails.text);
    if (message.id && pending.has(message.id)) {
      const task = pending.get(message.id);
      pending.delete(message.id);
      clearTimeout(task.timer);
      message.error
        ? task.reject(new Error(message.error.message))
        : task.resolve(message.result);
    }
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++sequence,
        timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error("Browser command timeout: " + method));
        }, 60000);
      pending.set(id, { resolve, reject, timer });
      socket.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression) => {
    const result = await send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    assert(
      !result.exceptionDetails,
      "Browser evaluation failed: " +
        (result.exceptionDetails?.exception?.description ||
          result.exceptionDetails?.text),
    );
    return result.result?.value;
  };
  const wait = async (expression) => {
    for (let attempt = 0; attempt < 300; attempt++) {
      if (await evaluate(expression)) return;
      await delay(200);
    }
    throw new Error(
      "Browser did not reach expected state: " + expression.slice(0, 160),
    );
  };
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Network.enable");
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1440,
    height: 1000,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await send("Emulation.setVisibleSize", { width: 1440, height: 1000 });
  return { send, evaluate, wait, responses, finished, errors, socket };
}

let recordingActive = false;
const frames = [];
function recordFrame(data) {
  if (
    !recordingActive ||
    (frames.length && Date.now() - frames.at(-1).at < 200)
  )
    return;
  const name = String(frames.length).padStart(6, "0") + ".jpg";
  const folder = path.join(output, "frames-jpeg");
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, name), Buffer.from(data, "base64"));
  frames.push({ name, at: Date.now() });
}
async function capture() {
  // Chromium streams the screen throughout the run; let each visible result
  // remain on screen before continuing, without overlapping screenshot RPCs.
  await delay(150);
}
async function finishRecording() {
  if (!recordingActive) return;
  await browser.send("Page.stopScreencast");
  recordingActive = false;
  assert(frames.length > 1, "No browser screen frames were recorded");
  const endedAt = Date.now();
  fs.writeFileSync(
    path.join(output, "recorded-frames.json"),
    JSON.stringify({ frames, endedAt }),
  );
  const ffmpeg = cachedExecutable(
    /^ffmpeg-\d+$/,
    ["ffmpeg-win64.exe"],
    "FFmpeg",
  );
  const video = path.join(
    output,
    bl010
      ? "BL-010_E2E_Recording.webm"
      : bl017
        ? "BL-017_E2E_Recording.webm"
        : bl091
          ? "BL-091_E2E_Recording.webm"
          : "BL-064_E2E_Recording.webm",
  );
  const encoder = spawn(
    ffmpeg,
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-f",
      "image2pipe",
      "-c:v",
      "mjpeg",
      "-r",
      "4",
      "-i",
      "pipe:0",
      "-an",
      "-c:v",
      "libvpx",
      "-deadline",
      "realtime",
      "-b:v",
      "1200k",
      video,
    ],
    { windowsHide: true, stdio: ["pipe", "ignore", "pipe"] },
  );
  children.push(encoder);
  let encoderErrors = "";
  encoder.stderr.on("data", (chunk) => {
    encoderErrors += chunk.toString();
  });
  const completed = new Promise((resolve, reject) => {
    encoder.once("error", reject);
    encoder.once("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error("Recording encoding failed: " + encoderErrors));
    });
  }).catch((error) => {
    encoder.stdin.destroy(error);
    throw error;
  });
  await Promise.all([
    completed,
    pipeline(
      (async function* () {
        let index = 0;
        // Resample actual live frames at 4 fps, holding the last captured
        // screen between updates to preserve the elapsed test time.
        for (let instant = frames[0].at; instant <= endedAt; instant += 250) {
          while (index + 1 < frames.length && frames[index + 1].at <= instant)
            index++;
          yield fs.readFileSync(
            path.join(output, "frames-jpeg", frames[index].name),
          );
        }
      })(),
      encoder.stdin,
    ),
  ]);
  assert(
    fs.statSync(video).size > 10000,
    "Recorded video is unexpectedly small",
  );
  report.recording = {
    file: path.relative(root, video),
    frames: frames.length,
    durationSeconds: (endedAt - frames[0].at) / 1000,
    bytes: fs.statSync(video).size,
  };
}
async function navigate(url, expected) {
  await browser.send("Page.navigate", { url });
  await browser.wait(expected || "document.readyState === 'complete'");
}

async function verifyPassengerDialog(manifest, filename) {
  const { trip, passengers } = manifest;
  const direction = trip.direction === "PICKUP" ? "Đón" : "Trả";
  const rowLabel = JSON.stringify(`${trip.serviceDate} / ${direction}`);
  const row = `Array.from(document.querySelectorAll('tbody tr')).find(row => row.cells[0]?.textContent.trim() === ${rowLabel})`;
  const dialog = `document.querySelector('[role="dialog"][data-state="open"]')`;
  const list = `${dialog}?.querySelector('section[aria-labelledby="trip-passenger-list-title"]')`;
  await browser.wait(`!!(${row})`);
  await browser.evaluate(`(${row}).querySelector('button').click()`);
  await browser.wait(
    `!!${dialog}?.querySelector('time[datetime=${JSON.stringify(trip.serviceDate)}]') && !!${list}`,
  );
  assert.equal(
    await browser.evaluate(
      `${dialog}.innerText.includes(String.fromCodePoint(0xb7)) || /phiên bản/i.test(${dialog}.innerText)`,
    ),
    false,
    "Trip details should display related fields without middle-dot separators or version metadata",
  );
  if (passengers.length) {
    const statusLabels = {
      EXPECTED: null,
      ABSENT_APPROVED: "Nghỉ",
      FUTURE_STATUS: "Chưa rõ trạng thái",
    };
    const expectedRows = passengers.map(
      ({ student, stop, sequenceNo, disposition }) => ({
        student: student.name,
        status: statusLabels[disposition],
        stop: `${sequenceNo}. ${stop.name}`,
      }),
    );
    await browser.wait(
      `${list}?.querySelectorAll('li').length === ${expectedRows.length}`,
    );
    const shownRows = await browser.evaluate(
      `Array.from(${list}.querySelectorAll('li'), row => ({
                student: row.firstElementChild.textContent.trim(),
                status: row.querySelector('[data-slot="badge"]')?.textContent.trim() ?? null,
                stop: row.parentElement.previousElementSibling.textContent.trim(),
            }))`,
    );
    assert.deepEqual(shownRows, expectedRows);
  } else {
    assert(trip.passengerManifestPrepared);
    await browser.wait(
      `${list}?.innerText.includes('Không có học sinh dự kiến cho chuyến này.')`,
    );
    assert.equal(
      await browser.evaluate(`${list}.querySelectorAll('li').length`),
      0,
    );
  }
  if (trip.cancellationReason) {
    assert(
      await browser.evaluate(
        `${dialog}.innerText.includes(${JSON.stringify(trip.cancellationReason)})`,
      ),
    );
  }
  passed(
    "e2e",
    `BL-066 ${trip.serviceDate} ${trip.direction} ${trip.status}: ${passengers.length} passengers match the API`,
  );
  await savePassengerScreenshot(filename);
}

async function savePassengerScreenshot(filename) {
  await browser.evaluate("document.fonts.ready.then(() => true)");
  const screenshot = await browser.send("Page.captureScreenshot", {
    format: "png",
  });
  const directory = path.join(output, "bl066");
  fs.mkdirSync(directory, { recursive: true });
  const destination = path.join(directory, filename);
  fs.writeFileSync(destination, Buffer.from(screenshot.data, "base64"));
  (report.screenshots ??= []).push(path.relative(root, destination));
}

function fillExpression(selector, value) {
  return `(() => { const element = document.querySelector(${JSON.stringify(selector)}); if (!element) throw new Error('Input missing');
        const proto = element.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(element, ${JSON.stringify(value)});
        element.dispatchEvent(new Event('input', {bubbles:true})); element.dispatchEvent(new Event('change', {bubbles:true})); })()`;
}
async function browserLogin(user) {
  const status = await browser.evaluate(
    `fetch(${JSON.stringify(apiOrigin + "/api/auth/login")}, {method:'POST',credentials:'include',headers:{'content-type':'application/json'},body:JSON.stringify(${JSON.stringify({ email: user.email, password })})}).then(response=>response.status)`,
  );
  assert.equal(status, 200, "Browser session login failed");
}
async function swagger(
  method,
  template,
  { params = {}, body, status = 200 } = {},
) {
  const block = `Array.from(document.querySelectorAll('.opblock')).find(node => node.querySelector('.opblock-summary-path')?.getAttribute('data-path') === ${JSON.stringify(template)} && node.classList.contains('opblock-${method.toLowerCase()}'))`;
  await browser.wait(`!!(${block})`);
  await browser.evaluate(
    `(() => {const block=${block}; if(!block.classList.contains('is-open')) block.querySelector('.opblock-summary-control').click(); block.scrollIntoView({block:'start'}); })()`,
  );
  await browser.wait(`!!(${block})?.querySelector('.try-out__btn')`);
  await browser.evaluate(
    `(() => {const button=(${block}).querySelector('.try-out__btn'); if(button.textContent.includes('Try it out')) button.click();})()`,
  );
  await delay(250);
  for (const [key, value] of Object.entries(params)) {
    const selector = `.opblock.is-open.opblock-${method.toLowerCase()} tr[data-param-name="${key}"] input`;
    await browser.evaluate(
      `(() => {document.querySelectorAll('.opblock.is-open').forEach(node=>{if(node!==(${block})) node.querySelector('.opblock-summary-control').click()});})()`,
    );
    await browser.evaluate(fillExpression(selector, value));
  }
  if (body !== undefined) {
    await browser.evaluate(
      `(() => {document.querySelectorAll('.opblock.is-open').forEach(node=>{if(node!==(${block})) node.querySelector('.opblock-summary-control').click()});})()`,
    );
    await browser.wait(
      `!!(${block}).querySelector('textarea.body-param__text')`,
    );
    await browser.evaluate(
      fillExpression(
        `.opblock.is-open.opblock-${method.toLowerCase()} textarea.body-param__text`,
        JSON.stringify(body, null, 2),
      ),
    );
  }
  await delay(400);
  await capture();
  const after = browser.responses.length;
  await browser.evaluate(`(${block}).querySelector('button.execute').click()`);
  const actual = template.replace(/\{(\w+)\}/g, (_, key) =>
    encodeURIComponent(params[key]),
  );
  let response;
  for (let attempt = 0; attempt < 200; attempt++) {
    response = browser.responses
      .slice(after)
      .find(
        (item) =>
          new URL(item.url).pathname === actual &&
          item.method === method.toUpperCase() &&
          browser.finished.has(item.requestId),
      );
    if (response) break;
    await delay(200);
  }
  assert(response, "Swagger did not execute " + method + " " + template);
  const result = await browser.send("Network.getResponseBody", {
    requestId: response.requestId,
  });
  const value = JSON.parse(
    result.base64Encoded
      ? Buffer.from(result.body, "base64").toString("utf8")
      : result.body,
  );
  assert.equal(
    response.status,
    status,
    `${method} ${template}: ${response.status} (${value.code || "success"})`,
  );
  await browser.evaluate(
    `(() => { const node = ${block}; (node.querySelector('.live-responses-table') || node.querySelector('.responses-wrapper')).scrollIntoView({block:'start'}); })()`,
  );
  await delay(1100);
  await capture();
  return value;
}

async function run() {
  postgres = await new PostgreSqlContainer("timescale/timescaledb-ha:pg17")
    .withDatabase("guardianway_test")
    .withUsername("gw")
    .withPassword("gw_pw")
    .withStartupTimeout(180000)
    .start();
  redis = await new GenericContainer("redis:7-alpine")
    .withExposedPorts(6379)
    .start();
  const url = postgres.getConnectionUri();
  const env = {
    ...process.env,
    DATABASE_URL: url,
    DIRECT_URL: url,
    SCHEMA_DATABASE_URL: url,
    SCHEMA_SHADOW_DATABASE_URL: "",
    REDIS_URL: `redis://${redis.getHost()}:${redis.getMappedPort(6379)}`,
    REDIS_ENABLED: "true",
    JWT_ACCESS_SECRET: randomBytes(32).toString("hex"),
    JWT_REFRESH_SECRET: randomBytes(32).toString("hex"),
    NODE_ENV: "development",
    ABSENCE_SUBMISSIONS_ENABLED: "true",
    GUARDIANWAY_ENV_LOADED: "1",
    WEB_BASE_URL: webOrigin,
    PORT: "8100",
    LOG_LEVEL: "error",
    TRUST_PROXY_HOPS: "0",
    NEXT_PUBLIC_API_URL: apiOrigin + "/api",
  };
  const migrationLog = fs.openSync(path.join(output, "e2e-migration.log"), "w");
  try {
    execFileSync(
      process.execPath,
      [
        require.resolve("prisma/build/index.js"),
        "migrate",
        "deploy",
        "--config",
        "prisma.config.ts",
      ],
      {
        cwd: path.join(root, "backend"),
        env,
        stdio: ["ignore", migrationLog, migrationLog],
        windowsHide: true,
      },
    );
  } finally {
    fs.closeSync(migrationLog);
  }
  db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  const school = await db.school.create({
    data: {
      code: bl017 ? "BL017E2E" : "BL064E2E",
      name: bl017 ? "BL-017 Verification School" : "BL-064 Verification School",
      address: "Synthetic E2E data",
      timezone: "Asia/Ho_Chi_Minh",
      status: "ACTIVE",
    },
  });
  const foreign = await db.school.create({
    data: {
      code: "BL064FOREIGN",
      name: "Foreign verification school",
      address: "Synthetic E2E data",
      timezone: "Asia/Ho_Chi_Minh",
      status: "ACTIVE",
    },
  });
  const adminUser = await account(school.id, "SCHOOL_ADMIN", "admin"),
    parentUser = await account(school.id, "PARENT", "parent");
  const driverUser = await account(school.id, "DRIVER", "driver"),
    foreignUser = await account(foreign.id, "SCHOOL_ADMIN", "foreign");
  const driver = await db.driverProfile.create({
    data: {
      schoolId: school.id,
      accountId: driverUser.id,
      code: "DRV001",
      fullName: "E2E Driver",
      phone: "0900000000",
      status: "AVAILABLE",
    },
  });
  service("e2e-api", [path.join(root, "backend/dist/index.js")], root, env);
  if (!smokeOnly)
    service(
      "e2e-web",
      [
        require.resolve("next/dist/bin/next"),
        "dev",
        ...(bl091 || bl017 || bl010 ? ["--webpack"] : []),
        "--port",
        "3100",
      ],
      path.join(root, "frontend"),
      env,
    );
  await ready(apiOrigin + "/readyz");
  const token = await login(adminUser),
    parentToken = await login(parentUser),
    driverToken = await login(driverUser),
    foreignToken = await login(foreignUser);
  const post = (url, body, status = 201) =>
    api(url, { method: "POST", body, token, status });
  assert.equal((await api("/healthz")).status, "ok");
  passed("smoke", "Live API and PostgreSQL/Redis readiness");
  if (bl091 || bl017) {
    return require(
      bl017 ? "./bl017-e2e-scenario.cjs" : "./bl091-e2e-scenario.cjs",
    )({
      api,
      post,
      token,
      db,
      school,
      adminUser,
      driver,
      driverUser,
      driverToken,
      parentUser,
      smokeOnly,
      account,
      login,
      parentToken,
      foreignToken,
      day,
      passed,
      ready,
      navigate,
      swagger,
      apiOrigin,
      webOrigin,
      fillExpression,
      capture,
      delay,
      output,
      startBrowser: async () => {
        await ready(webOrigin + "/login");
        browser = await connectBrowser();
        recordingActive = true;
        await browser.send("Page.startScreencast", {
          format: "jpeg",
          quality: 80,
          maxWidth: 1440,
          maxHeight: 1000,
          everyNthFrame: 1,
        });
        return browser;
      },
      browserLogin,
    });
  }
  const spec = await api("/api/openapi.json");
  assert(spec.paths["/api/bus-trips/{id}/passengers"].get);
  assert(spec.paths["/api/bus-trips/{id}/passengers/regenerate"].post);
  passed("smoke", "Published live manifest and regeneration contracts");
  const policy = await post("/api/school-policies", {
    effectiveFrom: "2026-01-01T00:00:00Z",
    pickupArrivalTime: "08:00",
    dropoffDepartureTime: "15:00",
    approvalBasis: "BL-064 disposable verification",
  });
  const point = await post("/api/bus-stops", {
    code: "POINT",
    name: "E2E Service Point",
    address: "Synthetic address",
    latitude: 10.77,
    longitude: 106.69,
    kind: "SERVICE_POINT",
    allowsPickup: true,
    allowsDropoff: true,
    status: "ACTIVE",
  });
  const terminal = await post("/api/bus-stops", {
    code: "SCHOOL",
    name: "E2E School Terminal",
    address: "Synthetic address",
    latitude: 10.8,
    longitude: 106.7,
    kind: "SCHOOL",
    allowsPickup: true,
    allowsDropoff: true,
    status: "ACTIVE",
  });
  const rosterSize = 8;
  const vehicle = await post("/api/buses", {
    code: "BUS001",
    plateNumber: "BL064E2E",
    studentCapacity: rosterSize,
    status: "AVAILABLE",
  });
  const small = await post("/api/buses", {
    code: "SMALL",
    plateNumber: "BL064SMALL",
    studentCapacity: 1,
    status: "AVAILABLE",
  });
  const students = [];
  for (let index = 0; index <= rosterSize; index++) {
    const student = await post("/api/students", {
      studentCode: "E2E00" + (index + 1),
      fullName: "Manifest Student " + (index + 1),
      status: "ACTIVE",
    });
    await post(`/api/students/${student.id}/guardians`, {
      guardianAccountId: parentUser.id,
      relationshipLabel: "Parent",
      canTrack: true,
      canRequest: true,
    });
    students.push(student);
  }
  function planBody(direction) {
    return {
      referenceDate: day,
      direction,
      policyVersionId: policy.id,
      effectiveFrom: "2026-12-01",
      effectiveTo: "2026-12-31",
      routes: [
        {
          routeCode: direction,
          label: "BL-064 " + direction,
          vehicleId: vehicle.id,
          distanceMetres: 10000,
          durationSeconds: 3600,
          stops:
            direction === "PICKUP"
              ? [
                  { stopId: point.id, plannedTime: "07:00" },
                  { stopId: terminal.id, plannedTime: "07:30" },
                ]
              : [
                  { stopId: terminal.id, plannedTime: "15:00" },
                  { stopId: point.id, plannedTime: "15:30" },
                ],
        },
      ],
    };
  }
  function scheduleBody(plan, direction) {
    return {
      routeId: plan.routes[0].id,
      effectiveFrom: "2026-12-01",
      effectiveTo: "2026-12-31",
      weekdays: [1, 2, 3, 4, 5, 6, 7],
      plannedStartTime: direction === "PICKUP" ? "06:45" : "15:00",
      defaultVehicleId: vehicle.id,
      defaultDriverId: driver.id,
    };
  }
  const demands = [];
  for (const student of students.slice(0, rosterSize)) {
    const registration = await api("/api/service-registrations", {
      method: "POST",
      token: parentToken,
      status: 201,
      body: {
        studentId: student.id,
        days: ["PICKUP", "DROPOFF"].map((direction) => ({
          serviceDate: "2026-12-14",
          direction,
          requestedStopId: point.id,
        })),
      },
    });
    await post(
      `/api/service-registrations/${registration.id}/approve`,
      {
        assignments: registration.days.map((item) => ({
          registrationDayId: item.id,
          approvedStopId: point.id,
        })),
      },
      200,
    );
    demands.push(...registration.days);
  }
  let pickupTrip, emptyDropoffManifest;
  const manifests = {};
  for (const direction of ["PICKUP", "DROPOFF"]) {
    const draft = await post("/api/route-plans", planBody(direction));
    const plan = await post(
      `/api/route-plans/${draft.id}/approve`,
      { approvalToken: draft.approvalToken },
      200,
    );
    const stop = plan.routes[0].stops.find((item) => item.stopId === point.id);
    for (const demand of demands.filter((item) => item.direction === direction))
      await api(
        `/api/route-plans/${plan.id}/passenger-assignments/${demand.id}`,
        {
          method: "PUT",
          token,
          body: {
            expectedAssignmentId: null,
            target: {
              routeId: plan.routes[0].id,
              plannedStopId: stop.id,
            },
          },
        },
      );
    const schedule = await post(
      "/api/recurring-schedules",
      scheduleBody(plan, direction),
    );
    await post(`/api/recurring-schedules/${schedule.id}/activate`, {}, 200);
    await post(
      "/api/bus-trips",
      {
        scheduleId: schedule.id,
        serviceDate: "2026-12-14",
        vehicleId: small.id,
      },
      409,
    );
    const trip = await post("/api/bus-trips", {
      scheduleId: schedule.id,
      serviceDate: "2026-12-14",
    });
    const manifest = await api(`/api/bus-trips/${trip.id}/passengers`, {
      token,
    });
    manifests[direction] = manifest;
    assert.equal(manifest.passengers.length, rosterSize);
    assert.equal(manifest.trip.dataVersion, 1);
    assert(manifest.trip.passengerManifestPrepared);
    assert(
      manifest.passengers.every(
        (item) =>
          item.stop.id === point.id &&
          item.plannedPassengerId &&
          item.registrationDayId,
      ),
    );
    passed(
      "smoke",
      direction +
        " approval-to-assignment-to-trip source chain and selected-vehicle capacity",
    );
    if (direction === "PICKUP") pickupTrip = trip;
    const emptyTrip = await post("/api/bus-trips", {
      scheduleId: schedule.id,
      serviceDate: "2026-12-16",
    });
    const empty = await api(`/api/bus-trips/${emptyTrip.id}/passengers`, {
      token,
    });
    if (direction === "DROPOFF") emptyDropoffManifest = empty;
    assert.equal(empty.passengers.length, 0);
    assert(empty.trip.passengerManifestPrepared);
    passed(
      "smoke",
      direction + " exact-day isolation and prepared empty manifest",
    );
  }
  const pathToManifest = `/api/bus-trips/${pickupTrip.id}/passengers`;
  await api(pathToManifest, { status: 401 });
  await api(pathToManifest, { token: parentToken, status: 403 });
  await api(pathToManifest, { token: foreignToken, status: 404 });
  await api(pathToManifest, { token: driverToken });
  const driverDetail = await api(`/api/bus-trips/${pickupTrip.id}`, {
    token: driverToken,
    status: 200,
  });
  assert.equal(driverDetail.id, pickupTrip.id);
  passed(
    "smoke",
    "Anonymous, parent, assigned-driver and foreign-school access controls",
  );
  const before = await api(pathToManifest, { token });
  assert.deepEqual(
    await api(pathToManifest + "/regenerate", {
      method: "POST",
      token,
      body: { expectedDataVersion: 1 },
    }),
    before,
  );
  await api(pathToManifest + "/regenerate", {
    method: "POST",
    token,
    body: { expectedDataVersion: 99 },
    status: 409,
  });
  passed("smoke", "No-op stability and stale version rejection");
  if (bl010 && smokeOnly) {
    const absence = await api("/api/absence-requests", {
      method: "POST",
      token: parentToken,
      status: 201,
      body: {
        studentId: students[0].id,
        serviceDate: "2026-12-14",
        direction: "PICKUP",
      },
    });
    assert.equal(absence.status, "APPLIED");
    const updated = await api(pathToManifest, { token: driverToken });
    assert.equal(
      updated.passengers.find((p) => p.student.id === students[0].id)
        .disposition,
      "ABSENT_APPROVED",
    );
    passed("smoke", "Parent absence updates the assigned driver's manifest");
    const inbox = await api("/api/notifications", { token: parentToken });
    assert(
      inbox.data.some(
        (n) => n.requestId === absence.id && n.eventKind === "ABSENCE_APPLIED",
      ),
    );
    const openTrip = manifests.DROPOFF.trip.id;
    await api("/api/absence-requests", {
      method: "POST",
      token: parentToken,
      status: 201,
      body: {
        studentId: students[1].id,
        serviceDate: "2026-12-14",
        direction: "DROPOFF",
      },
    });
    await api(`/api/bus-trips/${openTrip}`, {
      method: "PATCH",
      token,
      body: { expectedDataVersion: 2, plannedStartTime: "15:05" },
    });
    const reconciled = await api(
      `/api/bus-trips/${openTrip}/passengers/regenerate`,
      {
        method: "POST",
        token,
        body: { expectedDataVersion: 3, preserveAppliedAbsences: true },
      },
    );
    assert.equal(
      reconciled.passengers.find((p) => p.student.id === students[1].id)
        .disposition,
      "ABSENT_APPROVED",
    );
    passed(
      "smoke",
      "Dispatch retiming and explicit reconciliation preserve applied absences",
    );
    await api(`/api/bus-trips/${openTrip}/start`, {
      method: "POST",
      token: driverToken,
      body: { expectedDataVersion: 3, sourceDeviceKey: "bl010-smoke" },
    });
    const late = await api("/api/absence-requests", {
      method: "POST",
      token: parentToken,
      status: 201,
      body: {
        studentId: students[0].id,
        serviceDate: "2026-12-14",
        direction: "DROPOFF",
      },
    });
    assert.equal(late.status, "PENDING_COORDINATOR");
    assert.equal(late.appliedAt, null);
    const queue = await api("/api/absence-requests/pending", { token });
    assert(queue.data.some((r) => r.id === late.id));
    const lateManifest = await api(`/api/bus-trips/${openTrip}/passengers`, {
      token: driverToken,
    });
    assert.equal(
      lateManifest.passengers.find((p) => p.student.id === students[0].id)
        .disposition,
      "EXPECTED",
    );
    const notices = await api("/api/notifications", { token });
    assert(
      notices.data.some(
        (n) =>
          n.requestId === late.id &&
          n.eventKind === "ABSENCE_PENDING_COORDINATOR",
      ),
    );
    passed(
      "smoke",
      "Late absence reaches coordinator queue and inbox without changing the passenger",
    );
    return;
  }
  await ready(webOrigin + "/login");
  browser = await connectBrowser();
  await navigate(webOrigin + "/login", "!!document.querySelector('#email')");
  // Wait for the server-rendered form to respond to a client interaction.
  await browser.wait(`(() => {
        const field = document.querySelector('#password');
        if (field?.type === 'text') return true;
        document.querySelector('button[aria-label="Hiện mật khẩu"]')?.click();
        return field?.type === 'text';
    })()`);
  await browser.evaluate(
    `document.querySelector('button[aria-label="Ẩn mật khẩu"]').click()`,
  );
  await browser.wait(
    "document.querySelector('#password')?.type === 'password'",
  );
  recordingActive = true;
  await browser.send("Page.startScreencast", {
    format: "jpeg",
    quality: 80,
    maxWidth: 1440,
    maxHeight: 1000,
    everyNthFrame: 1,
  });
  await capture();
  await browser.evaluate(fillExpression("#email", adminUser.email));
  await browser.evaluate(fillExpression("#password", password));
  await browser.evaluate(
    "document.querySelector('button[type=submit]').click()",
  );
  await browser.wait(
    "location.pathname === '/admin/users' && document.readyState === 'complete'",
  );
  passed("e2e", "Real web administrator sign-in and school shell");
  await navigate(
    apiOrigin + "/api/docs/",
    "!!document.querySelector('.opblock')",
  );
  await browserLogin(parentUser);
  const registration = await swagger("POST", "/api/service-registrations", {
    status: 201,
    body: {
      studentId: students[rosterSize].id,
      days: [
        {
          serviceDate: day,
          direction: "PICKUP",
          requestedStopId: point.id,
        },
      ],
    },
  });
  passed(
    "e2e",
    "Parent submits an exact-day transport registration through Swagger",
  );
  await browserLogin(adminUser);
  await swagger("POST", "/api/service-registrations/{id}/approve", {
    params: { id: registration.id },
    body: {
      assignments: [
        {
          registrationDayId: registration.days[0].id,
          approvedStopId: point.id,
        },
      ],
    },
  });
  const draft = await swagger("POST", "/api/route-plans", {
    body: planBody("PICKUP"),
    status: 201,
  });
  const plan = await swagger("POST", "/api/route-plans/{id}/approve", {
    params: { id: draft.id },
    body: { approvalToken: draft.approvalToken },
  });
  passed(
    "e2e",
    "Coordinator approves the source demand and a manual route plan",
  );
  const params = { id: plan.id, registrationDayId: registration.days[0].id };
  const target = {
    routeId: plan.routes[0].id,
    plannedStopId: plan.routes[0].stops.find((item) => item.stopId === point.id)
      .id,
  };
  const assigned = await swagger(
    "PUT",
    "/api/route-plans/{id}/passenger-assignments/{registrationDayId}",
    { params, body: { expectedAssignmentId: null, target } },
  );
  const schedule = await swagger("POST", "/api/recurring-schedules", {
    body: scheduleBody(plan, "PICKUP"),
    status: 201,
  });
  await swagger("POST", "/api/recurring-schedules/{id}/activate", {
    params: { id: schedule.id },
  });
  const trip = await swagger("POST", "/api/bus-trips", {
    body: { scheduleId: schedule.id, serviceDate: day },
    status: 201,
  });
  assert.equal(trip.dataVersion, 1);
  assert(trip.passengerManifestPrepared);
  passed(
    "e2e",
    "Daily allocation and active schedule generate the initial manifest atomically",
  );
  const manifestParams = { id: trip.id };
  const manifest = await swagger("GET", "/api/bus-trips/{id}/passengers", {
    params: manifestParams,
  });
  assert.equal(manifest.passengers.length, 1);
  assert.equal(
    manifest.passengers[0].plannedPassengerId,
    assigned.assignment.id,
  );
  assert.equal(
    manifest.passengers[0].registrationDayId,
    registration.days[0].id,
  );
  assert.equal(manifest.passengers[0].stop.id, point.id);
  const noop = await swagger(
    "POST",
    "/api/bus-trips/{id}/passengers/regenerate",
    { params: manifestParams, body: { expectedDataVersion: 1 } },
  );
  assert.deepEqual(noop, manifest);
  passed(
    "e2e",
    "Saved passenger source/stop IDs and unchanged regeneration remain stable",
  );
  await swagger(
    "PUT",
    "/api/route-plans/{id}/passenger-assignments/{registrationDayId}",
    {
      params,
      body: {
        expectedAssignmentId: assigned.assignment.id,
        target: null,
        reason: "E2E release",
      },
    },
  );
  assert.equal(
    (
      await swagger("GET", "/api/bus-trips/{id}/passengers", {
        params: manifestParams,
      })
    ).passengers.length,
    1,
  );
  const removed = await swagger(
    "POST",
    "/api/bus-trips/{id}/passengers/regenerate",
    {
      params: manifestParams,
      body: {
        expectedDataVersion: 1,
        reason: "E2E refresh after release",
      },
    },
  );
  assert.equal(removed.passengers.length, 0);
  assert.equal(removed.trip.dataVersion, 2);
  passed(
    "e2e",
    "GET retains the snapshot until explicit regeneration produces a prepared empty list",
  );
  await swagger(
    "PUT",
    "/api/route-plans/{id}/passenger-assignments/{registrationDayId}",
    { params, body: { expectedAssignmentId: null, target } },
  );
  const returned = await swagger(
    "POST",
    "/api/bus-trips/{id}/passengers/regenerate",
    { params: manifestParams, body: { expectedDataVersion: 2 } },
  );
  assert.equal(returned.passengers[0].versionNo, 2);
  assert.equal(returned.trip.dataVersion, 3);
  await swagger("PATCH", "/api/bus-trips/{id}", {
    params: manifestParams,
    body: { expectedDataVersion: 3, plannedStartTime: "06:50" },
  });
  const shifted = await swagger("GET", "/api/bus-trips/{id}/passengers", {
    params: manifestParams,
  });
  assert.equal(shifted.passengers[0].versionNo, 3);
  assert.equal(shifted.trip.dataVersion, 4);
  assert.notEqual(
    shifted.passengers[0].tripStopId,
    returned.passengers[0].tripStopId,
  );
  passed(
    "e2e",
    "Returning students continue their history and time edits rebind stop versions",
  );
  const stale = await swagger(
    "POST",
    "/api/bus-trips/{id}/passengers/regenerate",
    {
      params: manifestParams,
      body: { expectedDataVersion: 3 },
      status: 409,
    },
  );
  assert.equal(stale.code, "TRIP_VERSION_CONFLICT");
  await browserLogin(parentUser);
  const forbidden = await swagger("GET", "/api/bus-trips/{id}/passengers", {
    params: manifestParams,
    status: 403,
  });
  await browserLogin(adminUser);
  passed(
    "e2e",
    "Live browser requests reject stale versions and parent manifest access",
  );
  await swagger("POST", "/api/bus-trips/{id}/cancel", {
    params: manifestParams,
    body: { expectedDataVersion: 4, reason: "E2E school closure" },
  });
  const cancelled = await swagger(
    "POST",
    "/api/bus-trips/{id}/passengers/regenerate",
    {
      params: manifestParams,
      body: { expectedDataVersion: 5 },
      status: 409,
    },
  );
  assert.equal(cancelled.code, "TRIP_NOT_PLANNED");
  fs.writeFileSync(
    path.join(output, "manifest-http-examples.json"),
    JSON.stringify(
      {
        populated: { status: 200, body: manifest },
        unchanged: { status: 200, body: noop },
        emptyAfterRegeneration: { status: 200, body: removed },
        changed: { status: 200, body: returned },
        shiftedStops: { status: 200, body: shifted },
        staleVersion: { status: 409, body: stale },
        forbidden: { status: 403, body: forbidden },
        terminalTrip: { status: 409, body: cancelled },
      },
      null,
      2,
    ),
  );
  const history = await db.tripPassenger.findMany({
    where: { tripId: trip.id },
    orderBy: { versionNo: "asc" },
  });
  assert.equal(history.length, 3);
  assert.equal(history[1].previousPassengerId, history[0].id);
  assert.equal(history[2].previousPassengerId, history[1].id);
  passed(
    "e2e",
    "Cancellation is final and all passenger versions remain saved",
  );
  await navigate(
    webOrigin + "/admin/trips",
    "document.body?.innerText.includes('Chuẩn bị chuyến') && !!document.querySelector('tbody tr')",
  );
  await delay(1500);
  assert(
    !(await browser.evaluate(
      "document.body.innerText.includes('The server response is invalid')",
    )),
  );
  const cancelledManifest = await api(`/api/bus-trips/${trip.id}/passengers`, {
    token,
  });
  assert.equal(cancelledManifest.trip.dataVersion, 5);
  assert.equal(cancelledManifest.passengers.length, 1);
  const pickup = manifests.PICKUP;
  await db.$transaction([
    db.tripPassenger.update({
      where: { id: pickup.passengers[1].id },
      data: { disposition: "ABSENT_APPROVED" },
    }),
    db.tripPassenger.update({
      where: { id: pickup.passengers[2].id },
      data: { disposition: "FUTURE_STATUS" },
    }),
  ]);
  const pickupWithExceptions = await api(
    `/api/bus-trips/${pickup.trip.id}/passengers`,
    { token },
  );
  const screenshots = [
    [pickupWithExceptions, "01-chuyen-don.png"],
    [manifests.DROPOFF, "02-chuyen-tra.png"],
    [emptyDropoffManifest, "03-danh-sach-rong.png"],
    [cancelledManifest, "04-chuyen-da-huy.png"],
  ];
  for (const [index, [manifest, filename]] of screenshots.entries()) {
    if (index > 0) {
      await browser.evaluate(
        "document.querySelector('[role=dialog] [aria-label=\"Đóng\"]').click()",
      );
      await browser.wait(
        "!document.querySelector('[role=dialog][data-state=open]')",
      );
    }
    await verifyPassengerDialog(manifest, filename);
    if (index === 0) {
      const results = `document.querySelector('[aria-label="Kết quả danh sách học sinh"]')`;
      assert(
        await browser.evaluate(
          `${results}.scrollHeight > ${results}.clientHeight`,
        ),
      );
      await browser.evaluate(`${results}.scrollTop = ${results}.scrollHeight`);
      assert(await browser.evaluate(`${results}.scrollTop > 0`));
      const search = '[role="dialog"] input[type="search"]';
      const student = manifest.passengers.at(-1).student;
      await browser.evaluate(
        fillExpression(search, student.code.toLowerCase()),
      );
      await browser.wait(
        `${results}.querySelectorAll('li').length === 1 && ${results}.innerText.includes(${JSON.stringify(student.name)})`,
      );
      assert.equal(await browser.evaluate(`${results}.scrollTop`), 0);
      await savePassengerScreenshot("05-tim-hoc-sinh.png");
      passed(
        "e2e",
        "BL-066 scrolls the roster independently and filters by student code",
      );
    }
  }
  if (bl010) {
    await navigate(
      apiOrigin + "/api/docs/",
      "!!document.querySelector('.opblock')",
    );
    await browserLogin(parentUser);
    const result = await swagger("POST", "/api/absence-requests", {
      status: 201,
      body: {
        studentId: students[0].id,
        serviceDate: "2026-12-14",
        direction: "PICKUP",
      },
    });
    assert.equal(result.status, "APPLIED");
    await browserLogin(driverUser);
    const updated = await swagger("GET", "/api/bus-trips/{id}/passengers", {
      params: { id: pickupTrip.id },
    });
    assert.equal(
      updated.passengers.find((p) => p.student.id === students[0].id)
        .disposition,
      "ABSENT_APPROVED",
    );
    passed("e2e", "Parent reports absence and driver reads updated manifest");
    await browserLogin(parentUser);
    const inbox = await swagger("GET", "/api/notifications");
    assert(
      inbox.data.some(
        (n) => n.requestId === result.id && n.eventKind === "ABSENCE_APPLIED",
      ),
    );
    const openTrip = manifests.DROPOFF.trip.id;
    await swagger("POST", "/api/absence-requests", {
      status: 201,
      body: {
        studentId: students[1].id,
        serviceDate: "2026-12-14",
        direction: "DROPOFF",
      },
    });
    await browserLogin(adminUser);
    await swagger("PATCH", "/api/bus-trips/{id}", {
      params: { id: openTrip },
      body: { expectedDataVersion: 2, plannedStartTime: "15:05" },
    });
    const reconciled = await swagger(
      "POST",
      "/api/bus-trips/{id}/passengers/regenerate",
      {
        params: { id: openTrip },
        body: { expectedDataVersion: 3, preserveAppliedAbsences: true },
      },
    );
    assert.equal(
      reconciled.passengers.find((p) => p.student.id === students[1].id)
        .disposition,
      "ABSENT_APPROVED",
    );
    passed(
      "e2e",
      "Dispatch retimes and explicitly reconciles a planned trip while preserving an applied absence",
    );
    await browserLogin(driverUser);
    await swagger("POST", "/api/bus-trips/{id}/start", {
      params: { id: openTrip },
      body: { expectedDataVersion: 3, sourceDeviceKey: "bl010-recording" },
    });
    await browserLogin(parentUser);
    const late = await swagger("POST", "/api/absence-requests", {
      status: 201,
      body: {
        studentId: students[0].id,
        serviceDate: "2026-12-14",
        direction: "DROPOFF",
      },
    });
    assert.equal(late.status, "PENDING_COORDINATOR");
    assert.equal(late.appliedAt, null);
    await browserLogin(adminUser);
    const queue = await swagger("GET", "/api/absence-requests/pending");
    assert(queue.data.some((r) => r.id === late.id));
    const notices = await swagger("GET", "/api/notifications");
    const notice = notices.data.find((n) => n.requestId === late.id);
    assert.equal(notice.eventKind, "ABSENCE_PENDING_COORDINATOR");
    await swagger("POST", "/api/notifications/{id}/read", {
      params: { id: notice.id },
    });
    const stillPending = await swagger("GET", "/api/absence-requests/{id}", {
      params: { id: late.id },
    });
    assert.equal(stillPending.status, "PENDING_COORDINATOR");
    passed(
      "e2e",
      "Late absence is handed to coordinator with an inbox notification; reading does not process it",
    );
  }
  await delay(1000);
  await capture();
  assert.equal(
    browser.errors.length,
    0,
    "Unexpected browser runtime exception",
  );
  passed(
    "e2e",
    "Production trip decoder renders prepared manifests and saved trip details",
  );
  const screenshot = await browser.send("Page.captureScreenshot", {
    format: "png",
  });
  fs.writeFileSync(
    path.join(output, "e2e-final.png"),
    Buffer.from(screenshot.data, "base64"),
  );
  report.tripId = trip.id;
}

(async () => {
  try {
    await run();
    report.status = "passed";
  } catch (error) {
    report.status = "failed";
    report.error = error.stack;
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    try {
      await finishRecording();
    } catch (error) {
      report.recordingError = error.message;
      process.exitCode = 1;
      report.status = "failed";
    }
    browser?.socket.close();
    for (const child of children.reverse()) {
      if (child.pid && child.exitCode === null)
        spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
          windowsHide: true,
          stdio: "ignore",
        });
    }
    await db?.$disconnect();
    await redis?.stop();
    await postgres?.stop();
    if (
      profile &&
      path.dirname(path.resolve(profile)) === path.resolve(os.tmpdir()) &&
      path.basename(profile).startsWith("gw-bl064-browser-")
    )
      fs.rmSync(profile, { recursive: true, force: true });
    report.cleanup = true;
    report.finishedAt = new Date().toISOString();
    fs.writeFileSync(
      path.join(output, "smoke-e2e-report.json"),
      JSON.stringify(report, null, 2),
    );
    console.log("Report: " + path.join(output, "smoke-e2e-report.json"));
    if (report.recording) console.log("Recording: " + report.recording.file);
  }
})();
