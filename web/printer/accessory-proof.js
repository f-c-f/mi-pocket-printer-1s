// P-256 public keys from _root_AACA2 and _v3ca in Apple's iAP evaluation data:
// https://github.com/apple-oss-distributions/Security/blob/db15acbe6a7f257a859ad9a3bb86097bfe0679d9/tests/TrustTests/EvaluationTests/iAPTests_data.h
const issuers = [
  ["MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEDpuIyXKckQujCP5sa3AN9kkxh2DkuQ6K2LFBLe4JnnrSDOv9lyMzj81ECmy9XqXAG54EitQoF1LoKDWE7X2+Kg==", "2045-11-18T21:25:32Z"],
  ["MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE86kZC/r1qyqZwGoIfmwhiIg83OCxgBEANfUDa4KBrXOLdufVa35q5PYQejAyyb51KLp89wIZHBhouy/s7AZm+Q==", "2046-02-24T00:19:33Z"],
];
const ecdsa = { name: "ECDSA", hash: "SHA-256" };
const importKey = (spki) => crypto.subtle.importKey(
  "spki", spki, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"],
);

function check(ok) {
  if (!ok) throw Error("Unsupported accessory certificate");
}

// Read one level of a definite-length DER container, keeping the exact signed bytes.
function fields(bytes, tags) {
  let offset = 0;
  const result = [];
  while (offset < bytes.length) {
    const start = offset;
    const tag = bytes[offset++];
    let size = bytes[offset++];
    if (size >= 128) {
      const count = size - 128;
      check(count >= 1 && count <= 2 && bytes[offset] > 0);
      size = 0;
      for (let i = 0; i < count; i++) size = size * 256 + bytes[offset++];
      check(size >= 128);
    }
    check(result.length < 16 && offset + size <= bytes.length);
    result.push({ tag, data: bytes.subarray(offset, offset + size), raw: bytes.subarray(start, offset + size) });
    offset += size;
  }
  check(!tags || (tags.length === result.length && tags.every((tag, i) => result[i].tag === tag)));
  return result;
}

const sequence = (bytes) => fields(bytes, [0x30])[0].data;
const hex = (bytes) => Array.from(bytes, (v) => v.toString(16).padStart(2, "0")).join("");

function leafCertificate(bytes) {
  check(bytes.length > 0 && bytes.length <= 8192);
  const outer = sequence(bytes);
  if (outer[0] === 0x30) return outer;
  // PKCS#7 SignedData containing exactly one device certificate.
  const [oid, body] = fields(outer, [6, 0xa0]);
  check(hex(oid.data) === "2a864886f70d010702");
  const parts = fields(sequence(body.data), [2, 0x31, 0x30, 0xa0, 0x31]);
  return sequence(parts[3].data);
}

function time({ tag, data }) {
  const text = new TextDecoder().decode(data);
  check(tag === 23 ? /^\d{12}Z$/.test(text) : tag === 24 && /^\d{14}Z$/.test(text));
  const long = tag === 23 ? (Number(text.slice(0, 2)) < 50 ? "20" : "19") + text : text;
  return Date.parse(long.replace(/^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)Z$/, "$1-$2-$3T$4:$5:$6Z"));
}

function certificateSignature(data) {
  check(data[0] === 0);
  const raw = new Uint8Array(64);
  fields(sequence(data.subarray(1)), [2, 2]).forEach(({ data: value }, i) => {
    // Some accessory ICs omit the leading sign octet. Web Crypto takes fixed-width magnitudes.
    if (value.length === 33 && value[0] === 0) value = value.subarray(1);
    check(value.length > 0 && value.length <= 32);
    raw.set(value, (i + 1) * 32 - value.length);
  });
  return raw;
}

export async function accessoryKey(certificate) {
  const [tbs, alg, bits] = fields(leafCertificate(certificate), [0x30, 0x30, 3]);
  const body = fields(tbs.data);
  check(body[0].tag === 0xa0 && body[4].tag === 0x30 && body[6].tag === 0x30);
  check(hex(alg.raw) === "300a06082a8648ce3d040302" && hex(body[2].raw) === hex(alg.raw));
  const validity = fields(body[4].data);
  const now = Date.now();
  check(validity.length === 2 && time(validity[0]) <= now && now <= time(validity[1]));
  const signature = certificateSignature(bits.data);
  for (const [spki, expires] of issuers) {
    if (now > Date.parse(expires)) continue;
    const issuer = await importKey(Uint8Array.from(atob(spki), (c) => c.charCodeAt(0)));
    if (await crypto.subtle.verify(ecdsa, issuer, signature, tbs.raw)) return importKey(body[6].raw);
  }
  throw Error("Unrecognized accessory issuer");
}

export async function verifyAccessory(key, requestSignature) {
  // The v3 accessory signs the supplied digest. Web Crypto hashes the original nonce for verification.
  const nonce = crypto.getRandomValues(new Uint8Array(32));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", nonce));
  const signature = await requestSignature(digest);
  return signature.length === 64 && crypto.subtle.verify(ecdsa, key, signature, nonce);
}
