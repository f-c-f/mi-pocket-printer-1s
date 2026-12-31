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

export class CertificateError extends Error {}

function check(ok, reason = "C01 · 证书编码或长度异常。") {
  if (!ok) throw new CertificateError(reason);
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
  const parts = fields(sequence(body.data));
  // RFC 5652 §5.1 allows an optional [1] revocation set. Only an empty set is supported.
  if (parts[4]?.tag === 0xa1) {
    check(parts[4].data.length === 0, "C02 · 暂不支持带撤销记录的证书包。");
    parts.splice(4, 1);
  }
  check(parts.length === 5 && [2, 0x31, 0x30, 0xa0, 0x31].every((tag, i) => parts[i].tag === tag),
    "C02 · 无法识别证书包的字段布局。");
  check(hex(parts[0].data) === "01" && !parts[1].data.length && !parts[4].data.length &&
    hex(parts[2].data) === "06092a864886f70d010701", "C02 · 证书包版本或内容不受支持。");
  const leaves = fields(parts[3].data);
  check(leaves.length === 1 && leaves[0].tag === 0x30, "C02 · 证书包中没有唯一的设备证书。");
  return leaves[0].data;
}

function time({ tag, data }) {
  const text = new TextDecoder().decode(data);
  check(tag === 23 ? /^\d{12}Z$/.test(text) : tag === 24 && /^\d{14}Z$/.test(text),
    "C04 · 无法识别证书日期。");
  const long = tag === 23 ? (Number(text.slice(0, 2)) < 50 ? "20" : "19") + text : text;
  const iso = long.replace(/^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)Z$/, "$1-$2-$3T$4:$5:$6.000Z");
  const timestamp = Date.parse(iso);
  check(Number.isFinite(timestamp) && new Date(timestamp).toISOString() === iso, "C04 · 证书日期无效。");
  return timestamp;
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
  check(body.length >= 7 && body[0].tag === 0xa0 && body[3].tag === 0x30 && body[4].tag === 0x30 && body[6].tag === 0x30,
    "C03 · 设备证书字段不完整。");
  check(hex(alg.raw) === "300a06082a8648ce3d040302" && hex(body[2].raw) === hex(alg.raw),
    "C03 · 不支持此证书的签名算法。");
  const validity = fields(body[4].data);
  const now = Date.now();
  check(validity.length === 2, "C04 · 缺少证书日期。");
  check(time(validity[0]) <= now, "C04 · 证书尚未生效，请核对电脑日期。");
  check(now <= time(validity[1]), "C04 · 证书已过期，请核对电脑日期。");
  let signature;
  try {
    signature = certificateSignature(bits.data);
  } catch {
    throw new CertificateError("C05 · 无法识别证书签名格式。");
  }
  check(globalThis.crypto?.subtle, "C06 · 浏览器未提供 Web Crypto。");
  for (const [spki, expires] of issuers) {
    if (now > Date.parse(expires)) continue;
    const issuer = await importKey(Uint8Array.from(atob(spki), (c) => c.charCodeAt(0)));
    if (await crypto.subtle.verify(ecdsa, issuer, signature, tbs.raw)) {
      return importKey(body[6].raw).catch(() => {
        throw new CertificateError("C08 · 无法读取配件公钥。");
      });
    }
  }
  // Only show a known public authority label, never the certificate subject or serial.
  const issuerName = new TextDecoder().decode(body[3].data);
  const id = issuerName.match(/Apple Accessories Certification Authority - (0000000[0-9])$/)?.[1];
  const label = id ? "（AACA " + id + "）" : "";
  throw new CertificateError("C07 · 已知签发机构的公钥未能验证证书签名" + label + "。");
}

export async function verifyAccessory(key, requestSignature) {
  // The v3 accessory signs the supplied digest. Web Crypto hashes the original nonce for verification.
  const nonce = crypto.getRandomValues(new Uint8Array(32));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", nonce));
  const signature = await requestSignature(digest);
  return signature.length === 64 && crypto.subtle.verify(ecdsa, key, signature, nonce);
}
