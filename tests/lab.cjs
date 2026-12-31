const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { chromium } = require("playwright-core");
const { buildSync } = require("esbuild");
const file = path.resolve(__dirname, "../docs/lab/index.html");
fs.mkdirSync(path.resolve(__dirname, "../dist/test"), { recursive: true });
const target = pathToFileURL(file).href;
const codec = buildSync({
  entryPoints: [path.resolve(__dirname, "../web/printer/iap2.ts")],
  bundle: true, format: "iife", globalName: "codec", write: false,
}).outputFiles[0].text;

// Use ephemeral keys for an isolated printer simulator. No test key in the shipped HTML.
function simulateCredentials() {
  const keyPair = () => crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const spki = (pair) => pair.publicKey.export({ format: "der", type: "spki" });
  const issuer = keyPair(), device = keyPair();
  function der(tag, ...parts) {
    const data = Buffer.concat(parts);
    const n = data.length;
    const length = n < 128 ? [n] : n < 256 ? [129, n] : [130, n >> 8, n & 255];
    return Buffer.concat([Buffer.from([tag, ...length]), data]);
  }
  const hex = (s) => Buffer.from(s, "hex");
  const seq = (...parts) => der(48, ...parts);
  const alg = hex("300a06082a8648ce3d040302");
  function signedCertificate(until) {
    const validity = seq(der(23, Buffer.from("230101000000Z")), der(23, Buffer.from(until)));
    const tbs = seq(hex("a003020102020101"), alg, seq(), validity, seq(), spki(device));
    const signature = crypto.sign("sha256", tbs, issuer.privateKey);
    return seq(tbs, alg, der(3, Buffer.from([0]), signature));
  }
  const cert = signedCertificate("440101000000Z");
  function envelope(optional = Buffer.alloc(0), certificates = cert) {
    const data = seq(hex("0201013100300b06092a864886f70d010701"), der(160, certificates), optional, der(49));
    return [...seq(hex("06092a864886f70d010702"), der(160, data))];
  }
  const nonce = crypto.randomBytes(32);
  const response = crypto.sign("sha256", nonce, {key: device.privateKey, dsaEncoding: "ieee-p1363"});
  return {
    issuer: spki(issuer).toString("base64"), nonce: [...nonce],
    certificates: {
      standard: envelope(),
      emptyCrl: envelope(der(0xa1)),
      nonemptyCrl: envelope(der(0xa1, seq())),
      extraField: envelope(der(0xa2)),
      multiple: envelope(der(0xa1), Buffer.concat([cert, cert])),
      truncated: envelope(der(0xa1)).slice(0, -1),
      expired: envelope(der(0xa1), signedCertificate("230201000000Z")),
      invalidDate: envelope(der(0xa1), signedCertificate("410230000000Z")),
    },
    digest: [...crypto.createHash("sha256").update(nonce).digest()], response: [...response],
  };
}

function simulate({ certificates, nonce, digest, response }) {
  const { IAP2_DETECT, encodeLinkPacket, parseLinkPacket, encodeControlMessage, parseControlMessage, encodeParams } = codec;
  const printPort = navigator.serial.requestPort.bind(navigator.serial);
  const uuid = "00000000-deca-fade-deca-deafdecacaff";
  const raw = (bytes) => Uint8Array.from(bytes);
  window.sim = { mode: "ok", sent: [], opened: 0, closed: 0, mistakes: [] };
  window.crypto.getRandomValues = (array) => { array.set(nonce); return array; };
  const port = {
    getInfo: () => ({ bluetoothServiceClassId: sim.mode === "other" ? "other" : uuid }),
    async open() {
      sim.opened++;
      let psn = 0, stream;
      this.readable = new ReadableStream({ start(c) { stream = c; } });
      if (sim.mode === "disconnect") stream.close();
      else if (sim.mode !== "silent") stream.enqueue(IAP2_DETECT);
      function send(packet) {
        const data = encodeLinkPacket(packet);
        stream.enqueue(data.slice(0, 2));
        stream.enqueue(data.slice(2));
      }
      this.writable = new WritableStream({write(bytes) {
        if (sim.mode === "silent") return;
        if (bytes[1] === 0x55) {
          stream.enqueue(raw([255,90,0,26,128,0,0,10,3,1,4,3,192,234,96,3,232,30,3,10,0,1,12,2,1,200]));
          return;
        }
        const packet = parseLinkPacket(bytes);
        const pan = packet.psn;
        const ack = () => send({ control: 64, psn, pan, session: 0 });
        if (packet.control === 192) return ack();
        if (!packet.payload.length) return;
        if (packet.session !== 10) sim.mistakes.push("unexpected session");
        const { id, params } = parseControlMessage(packet.payload);
        sim.sent.push(id);
        function reply(message, values) {
          const data = encodeControlMessage(message, values);
          for (const payload of [data.slice(0, 5), data.slice(5)]) {
            send({ control: 64, psn: ++psn, pan, session: 10, payload });
          }
        }
        switch (id) {
          case 0xaa00: {
            const cert = raw(certificates[sim.mode] ?? certificates.emptyCrl);
            if (sim.mode === "badCert") cert[cert.length - 6] ^= 1;
            return reply(0xaa01, [[0, cert]]);
          }
          case 0xaa02: {
            if (String(params[0][1]) !== String(digest)) sim.mistakes.push("unexpected digest");
            const sig = raw(response);
            if (sim.mode === "badProof") sig[0] ^= 1;
            return reply(0xaa03, [[0, sig]]);
          }
          case 0xaa05:
          case 0x1d02: return ack();
          case 0x1d00: {
            const name = sim.mode === "otherDevice" ? "other" : "com.hannto.mint";
            const protocol = encodeParams([[0, raw([5])], [1, new TextEncoder().encode(name)]]);
            const mac = sim.mode === "noAddress" ? new Uint8Array(6) : raw([2, 0, 0, 0, 18, 52]);
            return reply(0x1d01, [[10, protocol], [17, encodeParams([[2, raw([])], [3, mac]])]]);
          }
          default: sim.mistakes.push(id);
        }
      }});
    },
    async close() {
      if (this.readable.locked || this.writable.locked) sim.mistakes.push("locked port");
      sim.closed++;
    },
  };
  navigator.serial.requestPort = async (options) => {
    if (options.filters[0].bluetoothServiceClassId !== uuid) return printPort(options);
    if (options.allowedBluetoothServiceClassIds[0] !== uuid) sim.mistakes.push("wrong filter");
    if (sim.mode === "cancel") throw new DOMException("Cancelled", "NotFoundError");
    return port;
  };
}

(async () => {
  const browser = await chromium.launch({ channel: process.env.BROWSER || "chrome", headless: true });
  const errors = [];
  try {
    const page = await browser.newPage({viewport: {width: 1300, height: 770}});
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("request", (r) => { if (/^https?:/.test(r.url())) errors.push(r.url()); });
    await page.goto(target);
    await page.addScriptTag({content: codec});
    await page.addScriptTag({path: path.join(__dirname, "serial.js")});
    const fixture = simulateCredentials();
    await page.evaluate(simulate, fixture);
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
    // Switch only the in-memory test copy to the simulator's public issuer.
    const markup = fs.readFileSync(file, "utf8").replace(/MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE[A-Za-z0-9+/]+==/, fixture.issuer);
    assert(markup.includes(fixture.issuer));
    await page.setContent(markup);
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
