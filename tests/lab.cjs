const assert = require("node:assert/strict");
const installAccessory = require("./accessory.cjs");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { chromium } = require("playwright-core");
const file = path.resolve(__dirname, "../docs/lab/index.html");
fs.mkdirSync(path.resolve(__dirname, "../dist/test"), { recursive: true });
const target = pathToFileURL(file).href;
(async () => {
  const browser = await chromium.launch({ channel: process.env.BROWSER || "chrome", headless: true });
  const errors = [];
  try {
    const page = await browser.newPage({viewport: {width: 1300, height: 770}});
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("request", (r) => { if (/^https?:/.test(r.url())) errors.push(r.url()); });
    await page.addInitScript({path: path.join(__dirname, "serial.js")});
    await page.goto(target);
    const trustSimulator = await installAccessory(page);
    const identified = [0xaa00,0xaa02,0xaa05,0x1d00,0x1d02];
    const run = async (mode, expected, sequence) => {
      await page.evaluate((mode) => { sim.mode = mode; sim.sent = []; }, mode);
      await page.click("#service");
      await page.waitForSelector("#service:enabled", {timeout: 15000});
      const result = await page.innerText("#serviceResult");
      console.log(mode, result);
      assert.match(result, expected);
      const { sent, mistakes, opened, closed } = await page.evaluate(() => sim);
      assert.deepEqual(mistakes, []);
      assert.deepEqual(sent, sequence);
      assert.equal(opened, closed);
      assert.equal(await page.isVisible("#verification"), sequence.includes(0x1d02));
    };
    await run("untrusted", /检查配件证书失败.*C07/, [0xaa00]);
    await trustSimulator();
    await run("standard", /已读取配件地址/, identified);
    await run("emptyCrl", /已读取配件地址/, identified);
    assert.match(await page.innerText("#chosen"), /••:••:••:••:12:34/);
    assert(!(await page.innerText("body")).includes("02:00:00:00"));
    await page.click("#verify");
    await page.waitForSelector('#verifyResult[data-kind="ok"]', {timeout: 3000});
    assert.match(await page.innerText("#verifyResult"), /87%/);
    const packets = await page.evaluate(() => transmissions);
    assert.equal(packets.length, 1);
    assert.equal(Buffer.from(packets[0], "base64").length, 66);
    await page.screenshot({path: "dist/test/lab-" + (process.env.BROWSER || "chrome") + ".png", fullPage: true});
    await page.setViewportSize({width: 360, height: 720});
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.click("#clear");
    assert(!(await page.isVisible("#verification")));
    await run("cancel", /未选中/, []);
    await run("other", /不属于配件服务/, []);
    await run("badCert", /C07/, [0xaa00]);
    await run("nonemptyCrl", /C02.*撤销记录/, [0xaa00]);
    await run("extraField", /C02.*字段布局/, [0xaa00]);
    await run("multiple", /C02.*唯一/, [0xaa00]);
    await run("truncated", /C01/, [0xaa00]);
    await run("expired", /C04.*已过期/, [0xaa00]);
    await run("invalidDate", /C04.*日期无效/, [0xaa00]);
    await run("badProof", /验证配件签名失败/, [0xaa00,0xaa02]);
    await run("otherDevice", /未声明/, [0xaa00,0xaa02,0xaa05,0x1d00]);
    await run("noAddress", /没有可用/, [0xaa00,0xaa02,0xaa05,0x1d00]);
    await run("disconnect", /已断开/, []);
    await run("silent", /超时.*0 字节/, []);
    await page.evaluate(() => {
      Object.defineProperty(navigator, "bluetooth", { value: {
        requestDevice: async () => ({ gatt: {
          connect: async () => ({ getPrimaryService() { throw new DOMException("Unavailable", "NotFoundError"); } }),
          disconnect() { sim.bleClosed = true; },
        } }),
      }});
      const endpoints = ["in", "out"].map((direction) => ({ direction, type: "bulk", endpointNumber: 6 }));
      const parts = ['{"id":1,"result":[{', '"mac":"020000001234"}]}'];
      Object.defineProperty(navigator, "usb", { value: {
        requestDevice: async () => ({
          vendorId: 0x302c, productId: 0x4012,
          configuration: { configurationValue: 1, interfaces: [{interfaceNumber: 2, alternate: {endpoints}}] },
          async open() { this.opened = true; },
          async claimInterface() {},
          async transferOut(_, data) {
            sim.usbCommand = new TextDecoder().decode(data);
            return {status: "ok", bytesWritten: data.length};
          },
          async transferIn() { return {status: "ok", data: new TextEncoder().encode(parts.shift())}; },
          async close() { sim.usbClosed = true; },
        }),
      }});
    });
    await page.click("#usb");
    await page.waitForSelector("#verification");
    assert.match(await page.innerText("#chosen"), /USB .*12:34/);
    const usb = await page.evaluate(() => sim);
    assert(usb.usbClosed);
    assert.equal(usb.usbCommand, 'cmd json\n{"method":"get_prop","params":["device_info"],"id":1}');
    await page.click("#ble");
    await page.waitForSelector('#bleResult[data-kind="warn"]');
    assert(await page.evaluate(() => sim.bleClosed));
    assert.match(await page.innerText("#bleResult"), /获取设备信息服务失败/);
    assert(!(await page.isVisible("#verification")));
    assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
    assert.deepEqual(errors, []);
    console.log("Address lab OK", browser.version());
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
