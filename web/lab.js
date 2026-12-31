import { LabError, readAccessoryAddress } from "./printer/accessory-address";
import { BLUETOOTH, USB } from "./printer/config";
import { encodeJsonCommand, findJsonReply, PrinterClient } from "./printer/protocol";
import { assertSafeFrame } from "./printer/guard";
import { WebSerialTransport, requestBluetoothPort } from "./printer/webserial";
import { legacyWireFormat } from "./printer/bluetooth";

const $ = (id) => document.getElementById(id);
const mask = (address) => "••:••:••:••:" + address.slice(-5);
let candidate = null;
let busy = false;

function result(id, text, kind = "") {
  const output = $(id + "Result");
  output.textContent = text;
  output.dataset.kind = kind;
}

function normalize(value) {
  const clean = typeof value === "string" ? value.trim().toUpperCase().replace(/[:. -]/g, "") : "";
  if (!/^[A-F0-9]{12}$/.test(clean) || /^(0{12}|F{12})$/.test(clean)) return null;
  return clean.match(/../g).join(":");
}

function reset() {
  candidate = null;
  $("verification").hidden = true;
  $("chosen").textContent = "";
  $("copyField").hidden = true;
  $("copyField").value = "";
  $("copy").textContent = "复制完整地址";
  result("verify", "");
  for (const id of ["service", "ble", "usb"]) {
    if ($(id + "Result").dataset.kind === "candidate") result(id, "");
  }
}

function showAddress(id, address) {
  candidate = address;
  const source = { service: "蓝牙配件", ble: "低功耗蓝牙", usb: "USB 设备信息" }[id];
  const message = id === "usb" ? "已读取地址。请拔下数据线后验证。" :
    id === "ble" ? "系统标识可能与打印地址不同，请验证。" : "已读取配件地址。配件通道已关闭。";
  result(id, message, "candidate");
  $("chosen").textContent = source + "　" + mask(address);
  $("verification").hidden = false;
  $(id + "Result").after($("verification"));
  if (!$("verify").dataset.unsupported) {
    result("verify", "核对末四位后，点击下方按钮再次选择同一台打印机。只读状态，不会出纸。");
  } else {
    result("verify", "当前浏览器无法验证蓝牙串口。", "warn");
  }
  $("verification").scrollIntoView({ block: "nearest" });
}

async function readBle() {
  const prefixes = ["米家口袋", "小米口袋", "Mi Portable Photo", "Mi Photo Printer",
    "Xiaomi Portable Photo", "Xiaomi Photo Printer", "hannto.printer.mint"];
  const device = await navigator.bluetooth.requestDevice({
    filters: prefixes.map((namePrefix) => ({ namePrefix })),
    optionalServices: [0x180a],
  });
  if (!device.gatt) throw new LabError("设备未提供低功耗蓝牙服务。");
  if (device.gatt.connected) throw new LabError("设备正在连接中，请先断开其他页面。");
  let stage = "连接低功耗蓝牙";
  result("ble", "正在读取标准设备信息…");
  try {
    const server = await device.gatt.connect();
    stage = "获取设备信息服务";
    const service = await server.getPrimaryService(0x180a);
    stage = "查找系统标识";
    const id = await service.getCharacteristic(0x2a23);
    if (!id.properties.read) throw new LabError("设备的系统标识不可读。");
    stage = "读取系统标识";
    const data = await id.readValue();
    const bytes = Array.from(new Uint8Array(data.buffer, data.byteOffset, data.byteLength)).reverse();
    if (bytes.length !== 8 || bytes[3] !== 255 || ![254, 255].includes(bytes[4])) {
      throw new LabError("系统标识不符合可识别的地址格式。");
    }
    const addr = bytes.slice(0, 3).concat(bytes.slice(5)).map((v) => v.toString(16).padStart(2, "0")).join("");
    const suffix = device.name?.trim().match(/([A-F0-9]{4})$/i)?.[1];
    if (suffix && !addr.toUpperCase().endsWith(suffix.toUpperCase())) {
      throw new LabError("标识和打印机名称末四位不同，未采用该地址。");
    }
    return addr;
  } catch (error) {
    if (error instanceof LabError) throw error;
    throw new LabError(stage + "失败。该服务可能不存在或未授权。");
  } finally {
    device.gatt.disconnect();
  }
}

async function readUsb() {
  const { vendorId, productId, configuration, interfaceNumber, endpointIn, endpointOut, readLength } = USB;
  const device = await navigator.usb.requestDevice({ filters: [{ vendorId, productId }] });
  if (device.vendorId !== vendorId || device.productId !== productId) throw new LabError("USB 型号不符。");
  result("usb", "正在打开打印机的 USB 接口…");
  let timer, expired = false;
  async function query() {
    const request = encodeJsonCommand("get_prop", ["device_info"], 1);
    assertSafeFrame(request);
    const tx = await device.transferOut(endpointOut, request);
    if (tx.status !== "ok" || tx.bytesWritten !== request.length) throw new LabError("设备信息查询发送失败。");
    const decoder = new TextDecoder();
    let buffer = "";
    for (let n = 0; n < 16 && !expired; n++) {
      const rx = await device.transferIn(endpointIn, readLength);
      if (rx.status !== "ok" || !rx.data?.byteLength) throw new LabError("设备未返回可用的 USB 数据。");
      buffer += decoder.decode(rx.data, { stream: true });
      const reply = findJsonReply(buffer, 1)?.reply;
      if (!reply) continue;
      if (reply.error != null) throw new LabError("打印机没有接受设备信息查询。");
      const data = reply.result;
      const info = Array.isArray(data) ? (data.length === 1 ? data[0] : null) : data;
      return info?.mac;
    }
    throw new LabError("USB 回复与查询不匹配。");
  }
  try {
    await device.open();
    if (!device.configuration) await device.selectConfiguration(configuration);
    if (device.configuration?.configurationValue !== configuration) throw new LabError("USB 配置不匹配。");
    const iface = device.configuration.interfaces.find((i) => i.interfaceNumber === interfaceNumber);
    const matches = (direction, num) => iface?.alternate?.endpoints?.some(
      (ep) => ep.direction === direction && ep.endpointNumber === num && ep.type === "bulk",
    );
    if (!matches("out", endpointOut) || !matches("in", endpointIn)) throw new LabError("USB 接口与 1S 不匹配。");
    await device.claimInterface(interfaceNumber);
    result("usb", "正在读取打印机的设备信息…");
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        expired = true;
        reject(new LabError("设备信息查询超时。"));
      }, 9000);
    });
    return await Promise.race([query(), timeout]);
  } catch (error) {
    if (error instanceof LabError) throw error;
    throw new LabError("无法访问 USB 接口。请检查线缆和程序占用，Windows 驱动也可能限制访问。");
  } finally {
    clearTimeout(timer);
    if (device.opened) await device.close().catch(() => {});
  }
}

async function verify() {
  if (!candidate) throw new LabError("请先读取地址。");
  const port = await requestBluetoothPort();
  const uuid = port.getInfo().bluetoothServiceClassId;
  if (uuid !== 0x1101 && String(uuid).toLowerCase() !== BLUETOOTH.sppServiceClassId) {
    throw new LabError("请选择打印机的蓝牙打印串口。");
  }
  result("verify", "正在用读取到的地址查询打印机状态…");
  const transport = await WebSerialTransport.reopen(port, candidate);
  try {
    const client = new PrinterClient(transport, {
      wire: legacyWireFormat(candidate), firstId: 1, settings: [], timing: { rpcMs: 10000 },
    });
    const status = await client.getStatus();
    if (typeof status?.category !== "string" || !status.category.trim() || !Number.isInteger(status.error)) {
      throw new LabError("没有收到完整的设备状态，地址待确认。");
    }
    const pct = status.battery_pct ?? status["battery-level"];
    const battery = Number.isFinite(pct) && pct >= 0 && pct <= 100 ? "，电量 " + Math.round(pct) + "%" : "";
    result("verify", "验证成功。已读到状态，错误码 " + status.error + battery + "。", "ok");
  } finally {
    await transport.close().catch(() => {});
  }
}

function describe(error) {
  if (error instanceof LabError) return error.message;
  if (error.name === "NotFoundError") return "未选中设备。如果列表为空，浏览器暂未列出匹配的设备。";
  if (error.code === "timeout") return "打印机没有及时回复，地址尚未验证。";
  if (["SecurityError", "NotAllowedError"].includes(error.name)) return "浏览器未允许访问。";
  return "操作未完成，请确认打印机已开启，且未被其他程序占用。";
}

async function run(id, fn) {
  if (busy) return;
  busy = true;
  if (id !== "verify") reset();
  for (const button of document.querySelectorAll("button")) button.disabled = true;
  result(id, "请在浏览器里选择自己的米家口袋打印机。");
  try {
    const value = await fn();
    if (id !== "verify") {
      const address = normalize(value);
      if (!address) throw new LabError("回复中没有唯一有效的蓝牙地址。");
      showAddress(id, address);
    }
  } catch (error) {
    result(id, describe(error), "warn");
  } finally {
    busy = false;
    for (const button of document.querySelectorAll("button")) button.disabled = !!button.dataset.unsupported;
  }
}

function bind(id, supported, fn, warning) {
  if (!supported) {
    $(id).dataset.unsupported = "yes";
    $(id).disabled = true;
    result(id, warning, "warn");
  } else {
    $(id).onclick = () => run(id, fn);
  }
}

const serial = navigator.serial?.requestPort;
bind("service", serial, () => readAccessoryAddress((text) => result("service", text)),
  "浏览器未提供 Web Serial，请用 Windows 桌面版 Chrome 或 Edge。");
bind("ble", navigator.bluetooth?.requestDevice, readBle, "浏览器未提供 Web Bluetooth。");
bind("usb", navigator.usb?.requestDevice, readUsb, "浏览器未提供 WebUSB。");
bind("verify", serial, verify, "当前浏览器无法验证蓝牙串口。");
$("copy").onclick = async () => {
  const selected = candidate;
  if (!selected) return;
  try {
    await navigator.clipboard.writeText(selected);
    if (candidate === selected) $("copy").textContent = "已复制地址";
  } catch {
    if (candidate !== selected) return;
    $("copyField").hidden = false;
    $("copyField").value = selected;
    $("copyField").select();
    $("copy").textContent = "按 Ctrl+C 复制";
  }
};
$("clear").onclick = () => {
  reset();
  for (const id of ["service", "ble", "usb"]) if (!$(id).dataset.unsupported) result(id, "");
};
window.addEventListener("pagehide", reset);
