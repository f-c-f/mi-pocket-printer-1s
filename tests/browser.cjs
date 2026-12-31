const { chromium } = require("playwright-core");
const installAccessory = require("./accessory.cjs");
const { pathToFileURL } = require("node:url");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const target =
  process.env.PRINTER_URL ||
  pathToFileURL(process.env.PRINTER_HTML || path.join(__dirname, "../web/Mi1S-Direct-v6.html")).href;
const hosted = new URL(target).protocol === "https:";
const artifacts = path.join(__dirname, "../dist/test");
fs.mkdirSync(artifacts, { recursive: true });
(async () => {
  const b = await chromium.launch({ channel: process.env.BROWSER || "chrome", headless: true });
  const page = await b.newPage({ viewport: { width: 1366, height: 768 } });
  const fail = [];
  page.on("console", (m) => {
    if (m.type() === "error") {
      fail.push(m.text());
      console.log(m.text().slice(0, 250));
    }
  });
  page.on("pageerror", (e) => {
    fail.push(e.message);
    console.log("err", e.message);
  });
  page.on("request", (r) => {
    if (hosted && r.isNavigationRequest() && r.url().split("#")[0] === target) return;
    if (/^https?:/.test(r.url())) fail.push(r.url());
  });
  const snap = (n) => page.screenshot({ path: path.join(artifacts, n + ".png"), fullPage: true });
  page.setDefaultTimeout(5500);
  try {
    const response = await page.goto(target, { timeout: 30000 });
    if (hosted) assert.equal(response.status(), 200);
    const native = await page.evaluate(() => ({
      secure: window.isSecureContext,
      serial: !!navigator.serial,
      allowed: document.featurePolicy?.allowsFeature("serial") ?? true,
      link: document.querySelector("#check").innerText,
      network: performance.getEntriesByType("resource").length,
    }));
    console.log(hosted ? "HTTPS" : "file", native);
    assert(native.secure && native.serial && native.allowed);
    assert.equal(native.network, 0);
    await snap("empty");
    await page.click("#howCard");
    await snap("card");
    await page.click("#cards [data-close]");
    await page.click("#config");
    await snap("setup");
    await page.fill("#address", "1234");
    await page.click("#pairGo");
    assert.match(await page.textContent("#pairHint"), /12/);
    await page.click("#pair [data-close]");
    for (const [width, height] of [
      [390, 844],
      [320, 620],
      [1280, 760],
    ]) {
      await page.setViewportSize({ width, height });
      assert(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
      if (width === 390) await snap("phone");
    }
    await page.addInitScript({ path: path.join(__dirname, "serial.js") });
    await page.reload();
    const wait = (id, str) =>
      page.waitForFunction(([id, s]) => document.querySelector(id)?.textContent.includes(s), [id, str]);
    const tx = () => page.evaluate(() => transmissions.length);
    const sample = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 800;
      canvas.height = 1200;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#89baa1";
      ctx.fillRect(0, 0, 800, 1200);
      ctx.fillStyle = "#fb6242";
      ctx.fillRect(0, 670, 800, 530);
      ctx.fillStyle = "#fff6d8";
      ctx.beginPath();
      ctx.arc(515, 660, 185, 0, Math.PI * 2);
      ctx.fill();
      return canvas.toDataURL("image/png").split(",")[1];
    });
    const upload = () =>
      page.locator("#file").setInputFiles({
        name: "sample.png",
        mimeType: "image/png",
        buffer: Buffer.from(sample, "base64"),
      });
    const print = async () => {
      await page.click("#print");
      await page.waitForSelector("#proof[open]");
      await page.click("#confirm");
    };
    const memory = () => page.evaluate(() => localStorage.getItem("Mi1S.Direct.v6.address"));
    const fresh = async (mode) => {
      await page.evaluate(() => localStorage.clear());
      await page.reload();
      await page.evaluate((v) => (window.mode = v), mode);
    };
    const statusQuery = { method: "mixed_status", params: {}, id: 1 };
    const trustSimulator = await installAccessory(page);
    await page.click("#check");
    await wait("#linkHint", "C07");
    assert.equal(await memory(), null);
    assert.equal(await tx(), 0);
    await trustSimulator();
    const read = async (selector) => {
      await page.click(selector);
      await page.waitForSelector("#finishPair[open]");
      assert.equal(await page.textContent("#suffix"), "1234");
      assert(!(await page.innerText("body")).includes("02:00:00:00"));
      assert(await page.evaluate(() => sim.opened > 0 && sim.closed === sim.opened && !sim.mistakes.length));
    };
    await read("#check");
    await snap("accessory");
    await page.keyboard.press("Escape");
    await page.waitForSelector("#finishPair[open]", { state: "hidden" });
    assert.equal(await memory(), null);
    assert.equal(await tx(), 0);
    await upload();
    await page.waitForSelector("#canvas:visible");
    await read("#print");
    await page.evaluate(() => (mode = "cancel"));
    await page.click("#finishGo");
    await wait("#finishHint", "未选择");
    assert.equal(await memory(), null);
    assert.equal(await tx(), 0);
    await page.evaluate(() => (mode = "invalidStatus"));
    await page.click("#finishGo");
    await wait("#finishHint", "有效状态");
    assert.equal(await memory(), null);
    assert.equal(await tx(), 1);
    await page.evaluate(() => (mode = "ok"));
    await page.click("#finishGo");
    await wait("#charge", "87%");
    assert.equal(await memory(), "02:00:00:00:12:34");
    assert.equal(await tx(), 2);
    assert.equal(await page.isVisible("#proof"), false);
    assert.equal(await page.isVisible("#finishPair"), false);
    assert.deepEqual(await page.evaluate(() => queries), []);
    await page.click("#print");
    await page.waitForSelector("#proof[open]");
    await page.click("#proof [data-close]");
    assert.equal(await tx(), 2);
    await print();
    await wait("#notice", "任务 #68 已完成");
    assert(await page.evaluate(() => transmissions.some((s) => atob(s).charCodeAt(3) === 2)));
    const selections = await page.evaluate(() => [sim.opened, chooser]);
    await page.click("#leave");
    await wait("#light", "未连接");
    await page.click("#check");
    await wait("#charge", "87%");
    assert.deepEqual(await page.evaluate(() => [sim.opened, chooser]), selections);
    await page.click("#leave");
    await page.click("#config");
    await page.evaluate(() => (sim.mode = "badProof"));
    await page.click("#autoRead");
    await wait("#linkHint", "签名");
    assert.equal(await memory(), "02:00:00:00:12:34");
    await page.evaluate(() => (sim.mode = "ok"));
    await page.click("#config");
    await read("#autoRead");
    await page.setViewportSize({ width: 320, height: 620 });
    assert(await page.locator("#finishPair").evaluate((d) => d.scrollWidth <= d.clientWidth));
    await snap("accessory-small");
    await page.setViewportSize({ width: 1280, height: 760 });
    await page.uncheck("#finishRemember");
    await page.click("#finishGo");
    await wait("#charge", "87%");
    assert.equal(await memory(), null);
    await page.reload();
    assert.equal(await page.isChecked("#remember"), false);
    console.log("PASS: accessory read, cancellation, retry, verified address, confirmed print, reconnect and no storage.");
    const fallback = async () => {
      await page.click("#check");
      await page.click("#fallback");
    };
    await fresh("ok");
    await fallback();
    await wait("#charge", "87%");
    assert.deepEqual(await page.evaluate(() => [chooser, opens, closes, queries]), [
      1,
      1,
      0,
      [statusQuery],
    ]);
    assert.equal(await tx(), 1);
    assert.equal(await memory(), null);
    assert.match(await page.textContent("#when"), /免地址直连/);
    await snap("direct");
    await page.evaluate(() => (window.mode = "batch-direct"));
    await upload();
    await page.click("#more");
    await page.click("#print");
    await page.waitForSelector("#proof[open]");
    assert.equal(await tx(), 1);
    await page.click("#confirm");
    await wait("#notice", "已完成 2/2 张");
    assert(await page.evaluate(() => transmissions.some((s) => atob(s).charCodeAt(3) === 2)));
    await page.click("#check");
    await page.waitForSelector("#check:enabled");
    assert.deepEqual(await page.evaluate(() => queries.map((q) => q.method)), [
      "mixed_status",
      "mixed_status",
      "print_job",
      "job_info",
      "mixed_status",
      "mixed_status",
      "print_job",
      "job_info",
      "mixed_status",
      "mixed_status",
    ]);
    assert.deepEqual(await page.evaluate(() => [opens, closes]), [1, 0]);
    assert.equal(await memory(), null);
    await page.click("#leave");
    await wait("#light", "未连接");
    assert.equal(await page.evaluate(() => closes), 1);
    await fresh("missing");
    await fallback();
    await wait("#linkHint", "校准卡");
    assert.deepEqual(await page.evaluate(() => [opens, closes, queries]), [1, 0, [statusQuery]]);
    assert.match(await page.textContent("#when"), /免地址直连/);
    assert.equal(await memory(), null);
    console.log(
      "PASS: one direct link for status, two confirmed photos and refresh, no address lookup or storage.",
    );

    await fresh("fallback");
    await fallback();
    await wait("#charge", "87%");
    assert.equal(await tx(), 3);
    assert.equal(await memory(), "02:00:00:00:12:34");
    assert.deepEqual(await page.evaluate(() => [chooser, opens, closes, queries]), [
      1,
      2,
      1,
      [statusQuery, { method: "get_prop", params: ["device_info"], id: 2 }],
    ]);
    assert.match(await page.textContent("#when"), /地址连接/);
    await snap("auto-ok");
    await page.click("#leave");
    // This printer will supply an address if asked. The explicit trial must stop at status.
    await page.click("#config");
    await page.click("#tryDirect");
    await wait("#linkHint", "未收到有效");
    assert.deepEqual(await page.evaluate(() => [opens, closes, queries.length, queries.at(-1)]), [
      3,
      3,
      3,
      statusQuery,
    ]);
    assert.equal(await memory(), "02:00:00:00:12:34");
    await page.reload();
    await page.click("#config");
    await page.click("#tryDirect");
    await wait("#charge", "87%");
    assert.match(await page.textContent("#when"), /免地址直连/);
    assert.deepEqual(await page.evaluate(() => [chooser, opens, closes, queries]), [
      1,
      1,
      0,
      [statusQuery],
    ]);
    assert.equal(await memory(), "02:00:00:00:12:34");
    await page.click("#leave");
    await page.reload();
    await page.click("#check");
    await wait("#charge", "87%");
    assert.equal(await tx(), 1);
    assert.deepEqual(await page.evaluate(() => queries), []);
    await upload();
    await page.waitForSelector("#canvas:visible");
    await page.click("[data-fit=frame]");
    await page.click('[data-tone="1"]');
    await page.click("#print");
    await page.waitForSelector("#proof[open]");
    await page.click("#proof [data-close]");
    assert.equal(await tx(), 1);
    await print();
    await wait("#notice", "正在识别");
    await snap("calibrating");
    await wait("#notice", "任务 #68 已完成");
    console.log(await page.textContent("#notice"));
    const transcript = () =>
      page.evaluate(async () => {
        const a = new Uint8Array(await photos.at(-1).arrayBuffer());
        let v = "";
        for (let i = 0; i < a.length; i += 24000) v += toBase(a.subarray(i, i + 24000));
        return { written: transmissions, jpeg: v };
      });
    fs.writeFileSync(path.join(artifacts, "transcript.json"), JSON.stringify(await transcript()));
    await page.click("#history");
    await page.click("#query");
    await wait("#result", "已完成");
    await page.click("#tasks [data-close]");
    await page.click("#leave");
    await wait("#light", "未连接");
    await page.reload();
    await page.evaluate(() => (mode = "missing"));
    await page.click("#check");
    await wait("#linkHint", "校准卡");
    await upload();
    await print();
    await wait("#notice", "校准卡");
    assert.equal(await tx(), 2);
    await page.reload();
    await page.evaluate(() => (mode = "mismatch"));
    await page.click("#check");
    await wait("#charge", "87%");
    await page.click("#history");
    await page.fill("#number", "68");
    await page.click("#query");
    await wait("#result", "没有与该编号匹配");
    await page.click("#tasks [data-close]");
    await page.reload();
    await page.evaluate(() => (mode = "other"));
    await page.click("#check");
    await wait("#charge", "54%");
    await page.reload();
    await page.evaluate(() => (mode = "lost"));
    await page.click("#check");
    await wait("#charge", "87%");
    await upload();
    await print();
    await wait("#notice", "勿重复");
    assert.equal(await tx(), 4);
    await page.click("#config");
    await page.click("#forget");
    await page.click("#pair [data-close]");
    await page.reload();
    await page.click("#config");
    await page.waitForSelector("#pair[open]");
    assert.equal(await page.inputValue("#address"), "");
    await page.fill("#address", "02:00:00:00:AB:CD");
    await page.uncheck("#remember");
    await page.click("#pairGo");
    await wait("#charge", "87%");
    assert.equal(await tx(), 1);
    await page.reload();
    await page.click("#config");
    await page.waitForSelector("#pair[open]");
    assert.equal(await page.inputValue("#address"), "");
    assert.equal(await page.isChecked("#remember"), false);
    await page.click("#pairGo");
    await page.click("#fallback");
    await wait("#charge", "87%");
    assert.equal(await memory(), null);
    for (const mode of ["object", "silentStatus"]) {
      await fresh(mode);
      await fallback();
      await page.waitForSelector("#leave:visible", { timeout: 9000 });
      assert.equal(await memory(), "02:00:00:00:12:34");
      assert.deepEqual(await page.evaluate(() => [opens, closes, queries.length]), [2, 1, 2]);
    }
    for (const mode of [
      "invalid",
      "absent",
      "invalidStatus",
      "cancel",
      "refused",
      "dropConnect",
      "multiple",
      "noReply",
    ]) {
      await fresh(mode);
      await fallback();
      await page.waitForSelector("#linkHint:visible", { timeout: 14000 });
      if (mode === "invalid") await snap("auto-failed");
      const canEnterAddress = ["invalid", "absent", "refused", "multiple", "noReply"].includes(mode);
      assert.equal(await page.isVisible("#enterAddress"), canEnterAddress);
      const sessions = mode === "cancel" ? 0 : mode === "invalidStatus" ? 2 : 1;
      const sent = mode === "cancel" ? 0 : ["dropConnect", "refused"].includes(mode) ? 1 : sessions + 1;
      assert.equal(await tx(), sent);
      assert.equal(await memory(), null);
      assert.deepEqual(await page.evaluate(() => [opens, closes]), [sessions, sessions]);
      if (mode === "noReply") assert.match(await page.textContent("#linkHint"), /未回复/);
      if (mode === "refused") {
        assert.match(await page.textContent("#linkHint"), /-8201/);
        await snap("refused");
        await page.click("#enterAddress");
        assert.equal(await page.isVisible("#where[open] #command"), true);
        await page.fill("#address", "020000001234");
        await page.evaluate(() => (window.mode = "ok"));
        await page.click("#pairGo");
        await wait("#charge", "87%");
        assert.equal(await tx(), 2);
        assert.equal(await memory(), "02:00:00:00:12:34");
      }
    }
    const winUrl = target + "#mi1s=020000001234";
    console.log(
      "PASS: object, single and ambiguous device_info, refusal, no response and release of port after failure.",
    );
    await page.goto("about:blank");
    await page.goto(winUrl);
    assert.equal(await tx(), 0);
    assert.equal(await memory(), null);
    if (hosted) {
      // A link to the public site must never supply the printer's address.
      assert.equal(await page.inputValue("#address"), "");
      assert.equal(await page.textContent("#when"), "自动读取地址");
    } else {
      assert.equal(new URL(page.url()).hash, "");
      assert.equal(await page.textContent("#when"), "Windows 已识别");
      await snap("win-ready");
    }
    if (hosted) await fallback();
    else await page.click("#check");
    await wait("#charge", "87%");
    assert.equal(await tx(), 1);
    assert.deepEqual(
      await page.evaluate(() => [opens, chooser, queries.length]),
      hosted ? [1, 1, 1] : [1, 1, 0],
    );
    assert.equal(await memory(), hosted ? null : "02:00:00:00:12:34");
    await page.click("#leave");
    await page.reload();
    if (hosted) await fallback();
    else await page.click("#check");
    await wait("#charge", "87%");
    assert.equal(await tx(), 1);
    console.log(
      "PASS: read-only address query, manual fallback, local-only launcher, remember, no-cache, cancellation and incomplete replies.",
    );
    const prepareCopies = async (mode) => {
      await fresh(mode);
      await page.click("#config");
      await page.fill("#address", "020000001234");
      await page.click("#pairGo");
      await wait("#charge", "87%");
      await upload();
      await page.click("#more");
      await page.click("#more");
      assert.equal(await page.textContent("#print"), "打印 3 张");
    };
    const commands = () =>
      page.evaluate(() => transmissions.filter((s) => atob(s).charCodeAt(3) === 1).length);
    await prepareCopies("batch");
    await page.click("#less");
    assert.equal(await page.textContent("#copies"), "2 份");
    for (let i = 2; i < 10; i++) await page.click("#more");
    assert(await page.isDisabled("#more"));
    await page.setViewportSize({ width: 320, height: 620 });
    assert(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
    await page.click("#print");
    await wait("#paperCount", "10 张相纸");
    assert.equal(await page.textContent("#confirm"), "确认打印 10 张");
    await snap("copies-small");
    await page.click("#proof [data-close]");
    assert.equal(await tx(), 1);
    await page.setViewportSize({ width: 1280, height: 760 });
    await upload();
    await wait("#copies", "1 份");
    assert(await page.isDisabled("#less"));
    await page.click("#more");
    await page.click("#more");
    await snap("copies");
    await page.click("#print");
    await wait("#paperCount", "3 张相纸");
    await snap("copies-confirm");
    await page.click("#confirm");
    await wait("#notice", "已完成 3/3 张");
    assert.equal(await page.textContent("#copies"), "1 份");
    assert.equal(await commands(), 13);
    fs.writeFileSync(path.join(artifacts, "copies.json"), JSON.stringify(await transcript()));

    await prepareCopies("batch-busy");
    await print();
    await wait("#notice", "正在等待打印机空闲");
    assert.equal(await commands(), 5);
    await wait("#notice", "已完成 3/3 张");
    assert.equal(await commands(), 14);

    for (const mode of ["batch-stop", "batch-before"]) {
      await prepareCopies(mode);
      await print();
      await page.waitForFunction(() => !!window.releaseReply);
      assert(await page.isDisabled("#print"));
      assert(await page.isDisabled("#change"));
      assert(await page.locator(".adjust").evaluate((element) => element.inert));
      if (mode === "batch-stop") await snap("copies-printing");
      await page.click("#stopRemaining");
      assert(await page.isDisabled("#stopRemaining"));
      await page.evaluate(() => window.releaseReply());
      await wait("#notice", "剩余 2 张未提交");
      assert(await page.isEnabled("#change"));
      assert(!(await page.locator(".adjust").evaluate((element) => element.inert)));
      assert.equal(await commands(), mode === "batch-stop" ? 5 : 6);
      assert.equal(await page.textContent("#copies"), "1 份");
    }
    for (const [mode, message, count] of [
      ["batch-paper", "没有相纸", 6],
      ["batch-after", "打印头过热", 5],
      ["batch-lost", "勿重复提交", 7],
      ["batch-wrong", "打印份数未确认", 5],
    ]) {
      await prepareCopies(mode);
      await print();
      await wait("#notice", message);
      assert.match(
        await page.textContent("#notice"),
        mode === "batch-wrong" ? /已完成 0\/3 张/ : /已完成 1\/3 张/,
      );
      assert.equal(await commands(), count);
      assert.equal(await page.textContent("#copies"), "1 份");
    }
    console.log(
      "PASS: copy limits, confirmation, sequential jobs, stopping, paper, disconnect and uncertain count.",
    );
    assert.deepEqual(fail, []);
    console.log(
      "PASS: no external requests. Mocked Web Serial: 0x01 and 0x64 replies, confirmation, card status, 7109, query matching, disconnect mid-upload, no resubmit, clear & reconnect, distinct name suffix, optional storage.",
    );
  } catch (e) {
    console.log(
      (
        await page
          .locator("body")
          .innerText()
          .catch(() => "")
      ).slice(0, 520),
    );
    await snap("error");
    throw e;
  } finally {
    await b.close();
  }
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
