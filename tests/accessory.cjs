const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const path = require("node:path");
const { buildSync } = require("esbuild");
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

module.exports = async function installAccessory(page) {
  const html = await page.content();
  const fixture = simulateCredentials();
  await page.addScriptTag({content: codec});
  await page.evaluate(simulate, fixture);
  // Trust the simulator only inside this isolated test page.
  return async function trustSimulator() {
    const markup = html.replace(/MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE[A-Za-z0-9+/]+==/, fixture.issuer);
    assert(markup.includes(fixture.issuer));
    await page.setContent(markup);
  };
};
