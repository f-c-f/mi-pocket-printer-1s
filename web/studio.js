import { PrinterClient, assertReadyToPrint } from "./printer/protocol";
import { WebSerialTransport, requestBluetoothPort, isWebSerialSupported } from "./printer/webserial";
import { legacyWireFormat, plainWireFormat } from "./printer/bluetooth";
import { BLUETOOTH } from "./printer/config";
import { LabError, readAccessoryAddress } from "./printer/accessory-address";

const $ = (id) => document.getElementById(id);
const canvas = $("canvas");
const ctx = canvas.getContext("2d", { willReadFrequently: true });
const controls = ["zoom", "sun", "drop", "warm"];
const maxCopies = 10;
const stopped = Symbol("stopped");
const defaults = () => ({ fit: "fit", tone: 0, zoom: 100, sun: 0, drop: 0, warm: 0, rot: 0, x: 0, y: 0 });
let edit = defaults(),
  photo = null,
  name = "",
  sequence = 0,
  drag = null,
  frame = 0;
let state = { busy: "", message: "", error: "", number: null, device: null };
let preparing = false,
  proof = null,
  toast,
  loading = false,
  client = null,
  rememberedPort = null,
  currentAddress = "";
let queryResult = "",
  linkHint = "",
  copies = 1,
  batch = null,
  sawCard = false,
  lastJob = null,
  calibration = false;

function say(text) {
  clearTimeout(toast);
  $("toast").textContent = text;
  $("toast").hidden = false;
  toast = setTimeout(() => ($("toast").hidden = true), 4400);
}

function sync() {
  for (const key of controls) {
    const input = $(key),
      value = edit[key];
    input.value = value;
    $(key + "Out").textContent = key === "zoom" ? value + "%" : (value > 0 ? "+" : "") + value;
    input.style.setProperty("--pos", ((value - input.min) / (input.max - input.min)) * 100 + "%");
  }
  for (const key of ["fit", "tone"]) {
    for (const btn of $(key).children)
      btn.setAttribute("aria-pressed", String(edit[key]) === btn.dataset[key] ? "true" : "false");
  }
  $("empty").hidden = !!photo;
  canvas.hidden = !photo;
  $("guide").hidden = !photo || !$("safe").checked;
  $("change").lastElementChild.textContent = photo ? "更换照片" : "选择照片";
  $("save").disabled = $("rotate").disabled = !photo || loading;
  renderState();
  schedule();
}
function reset() {
  edit = defaults();
  if (photo && photo.width > photo.height) edit.rot = 1;
  sync();
}
function getLayout(w, h) {
  const [iw, ih] = edit.rot % 2 ? [photo.height, photo.width] : [photo.width, photo.height];
  const edge = edit.fit === "frame" ? w * 0.055 : 0;
  const W = w - 2 * edge,
    H = h - 2 * edge;
  const scale = ((edit.fit === "fit" ? Math.min : Math.max)(W / iw, H / ih) * edit.zoom) / 100;
  const dx = Math.abs(iw * scale - W) / 2,
    dy = Math.abs(ih * scale - H) / 2;
  return { zoom: scale, edge, dx, dy };
}
function adjust(c, w, h) {
  if (!edit.tone && !edit.sun && !edit.drop && !edit.warm) return;
  const pixels = c.getImageData(0, 0, w, h),
    a = pixels.data;
  const sat = 1 + edit.drop / 100,
    bright = edit.sun * 1.45,
    temp = edit.warm * 0.82,
    tone = edit.tone;
  const curve = new Float32Array(256);
  for (let i = 0; i < 256; i++) curve[i] = tone * 18 * Math.sqrt(i / 255) * (1 - i / 255) ** 2 * 2.2;
  for (let i = 0; i < a.length; i += 4) {
    if (!a[i + 3]) continue;
    const r = a[i],
      g = a[i + 1],
      b = a[i + 2],
      y = (54 * r + 183 * g + 19 * b) >> 8;
    const light = y + bright + curve[y];
    a[i] = light + (r - y) * sat + temp + tone * 0.05 * Math.max(0, r - g);
    a[i + 1] = light + (g - y) * sat + temp * 0.09;
    a[i + 2] = light + (b - y) * sat - temp;
  }
  c.putImageData(pixels, 0, 0);
}
function draw(c) {
  if (!photo) return;
  const w = c.canvas.width,
    h = c.canvas.height;
  const { zoom, edge, dx, dy } = getLayout(w, h);
  c.clearRect(0, 0, w, h);
  c.save();
  c.beginPath();
  c.rect(edge, edge, w - 2 * edge, h - 2 * edge);
  c.clip();
  c.translate(w / 2 + dx * edit.x, h / 2 + dy * edit.y);
  c.rotate((edit.rot * Math.PI) / 2);
  c.imageSmoothingQuality = "high";
  c.drawImage(
    photo,
    (-photo.width * zoom) / 2,
    (-photo.height * zoom) / 2,
    photo.width * zoom,
    photo.height * zoom,
  );
  c.restore();
  adjust(c, w, h);
  c.save();
  c.globalCompositeOperation = "destination-over";
  c.fillStyle = "#fff";
  c.fillRect(0, 0, w, h);
  c.restore();
}
canvas.width = 520;
canvas.height = 780;
function schedule() {
  if (frame || !photo) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    draw(ctx);
  });
}
function sourceBlob() {
  const result = document.createElement("canvas");
  result.width = 1040;
  result.height = 1560;
  draw(result.getContext("2d", { willReadFrequently: true }));
  return new Promise((ok, fail) =>
    result.toBlob((b) => (b ? ok(b) : fail(Error("照片处理失败"))), "image/png"),
  );
}

async function openPhoto(file) {
  if (!file || preparing || document.querySelector("dialog[open]") || state.busy === "print") return;
  if (file.size > 64 * 1024 * 1024) return say("请选用 64 MB 以内的照片。");
  const active = ++sequence;
  loading = true;
  renderState();
  let img;
  try {
    img = await createImageBitmap(file, { imageOrientation: "from-image" });
    if (active !== sequence) {
      img.close();
      return;
    }
    if (!img.width || !img.height || img.width * img.height > 100000000) throw Error();
    if (photo) photo.close();
    photo = img;
    copies = 1;
    if (!state.busy) {
      state.error = "";
      state.message = "";
      sawCard = false;
      calibration = false;
    }
    name = (file.name || "照片").replace(/\.[^.]+$/, "");
    $("sheet").title = "拖动画面调整位置 · 滚轮缩放";
    reset();
  } catch {
    if (img && img !== photo) img.close();
    say("无法打开照片，请选择有效的 JPG、PNG 或 WebP 文件。");
  } finally {
    if (active === sequence) {
      loading = false;
      sync();
    }
  }
}
$("empty").onclick = $("change").onclick = () => $("file").click();
$("file").onchange = (e) => {
  openPhoto(e.target.files[0]);
  e.target.value = "";
};
window.ondragover = (e) => {
  e.preventDefault();
  if (e.dataTransfer.types.includes("Files")) $("stage").classList.add("dragging");
};
window.ondragleave = (e) => {
  if (!e.relatedTarget) $("stage").classList.remove("dragging");
};
window.ondrop = (e) => {
  e.preventDefault();
  $("stage").classList.remove("dragging");
  openPhoto(e.dataTransfer.files[0]);
};
window.onpaste = (e) => {
  if (e.clipboardData.files.length) openPhoto(e.clipboardData.files[0]);
};
for (const key of controls)
  $(key).oninput = (e) => {
    edit[key] = +e.target.value;
    sync();
  };
for (const key of ["fit", "tone"])
  $(key).onclick = (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (key === "tone") edit.tone = +b.dataset.tone;
    else {
      edit.fit = b.dataset.fit;
      edit.x = edit.y = 0;
      edit.zoom = 100;
    }
    sync();
  };
$("rotate").onclick = () => {
  edit.rot = (edit.rot + 1) % 4;
  edit.x = edit.y = 0;
  sync();
};
$("reset").onclick = reset;
$("safe").onchange = sync;
const clamp = (v) => Math.min(1, Math.max(-1, v));
canvas.onpointerdown = (e) => {
  if (!photo || e.button !== 0) return;
  canvas.setPointerCapture(e.pointerId);
  drag = { x: edit.x, y: edit.y, ox: e.clientX, oy: e.clientY, id: e.pointerId };
};
canvas.onpointermove = (e) => {
  if (!drag || drag.id !== e.pointerId) return;
  const { dx, dy } = getLayout(canvas.clientWidth, canvas.clientHeight);
  edit.x = dx > 0.5 ? clamp(drag.x + (e.clientX - drag.ox) / dx) : 0;
  edit.y = dy > 0.5 ? clamp(drag.y + (e.clientY - drag.oy) / dy) : 0;
  schedule();
};
canvas.onlostpointercapture = () => (drag = null);
canvas.onwheel = (e) => {
  if (!photo) return;
  e.preventDefault();
  edit.zoom = Math.min(300, Math.max(100, edit.zoom - Math.sign(e.deltaY) * 5));
  sync();
};
canvas.onkeydown = (e) => {
  const pos = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
  if (!pos) return;
  e.preventDefault();
  edit.x = clamp(edit.x + pos[0] * 0.06);
  edit.y = clamp(edit.y + pos[1] * 0.06);
  schedule();
};
$("save").onclick = async () => {
  try {
    const blob = await sourceBlob(),
      link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = name + "-1S.png";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 15000);
  } catch (e) {
    say(e.message);
  }
};

const key = "Mi1S.Direct.v6.";
function stored(k) {
  try {
    return localStorage.getItem(key + k) || "";
  } catch {
    return "";
  }
}
function storeLocal(k, v) {
  try {
    if (v) localStorage.setItem(key + k, String(v));
    else localStorage.removeItem(key + k);
    return true;
  } catch {
    return false;
  }
}
function address(raw) {
  if (typeof raw !== "string") return "";
  const flat = raw
    .trim()
    .toUpperCase()
    .replace(/[\s:.-]/g, "");
  return /^[0-9A-F]{12}$/.test(flat) && !/^(0{12}|F{12})$/.test(flat) ? flat.match(/../g).join(":") : "";
}
function fromWindows() {
  if (location.protocol !== "file:" || !location.hash.startsWith("#mi1s=")) return "";
  const raw = location.hash.slice(6);
  history.replaceState(null, "", location.href.split("#")[0]);
  return /^[0-9a-f]{12}$/i.test(raw) ? address(raw) : "";
}
$("remember").checked = stored("remember") !== "off";
currentAddress = fromWindows();
let addressSource = currentAddress ? "Windows 已识别" : "";
if (!currentAddress && $("remember").checked) {
  currentAddress = address(stored("address"));
  if (currentAddress) addressSource = "已记住地址";
}
let connectionStep = "";
let offerAddress = false;
let offerFallback = false;
state.number = Number(stored("job")) || null;
const supported = isWebSerialSupported() && window.isSecureContext;
const cardNotice = "正在识别橙色校准卡，退卡后会继续打印。请勿拉卡。";
const errors = {
  5002: "设备不接受当前打印参数。",
  6003: "设备无法解码照片。",
  7001: "请关好打印机上盖。",
  7002: "打印头过热，请等待冷却。",
  7101: "没有相纸，请检查纸仓。",
  7102: "请使用配套的 2 × 3 英寸相纸。",
  7103: "进纸失败，请检查装纸方向。",
  7104: "打印机报告卡纸。",
  7109: "设备提示缺少校准卡。请将配套橙色卡放在相纸最底部，条码朝下。",
  7308: "请等待打印机冷却。",
  7310: "电量过低，请充电。",
  7311: "请给打印机充电。",
  8001: "设备找不到该任务。",
  8002: "打印队列已满。",
  8004: "照片文件太大。",
  8006: "电量不足，请充电。",
  8201: "请核对打印机的完整蓝牙地址，断开后重新连接。",
};
const states = {
  idle: "空闲",
  processing: "正在处理",
  pending: "等待相纸",
  printing: "正在打印",
  downloading: "接收照片",
  smart_sheet: "正在校准",
  calibrating: "正在校准",
  pre_heat: "正在预热",
  load_paper: "正在进纸",
  decoding: "解析照片",
  canceled: "已取消",
  cancelled: "已取消",
  aborted: "已中止",
  finished: "已完成",
  error: "出错",
};
function printerCode(e) {
  const detail = e?.detail;
  return detail?.error?.code ?? detail?.error ?? detail?.params?.code ?? detail?.code;
}
function explain(e) {
  const err = printerCode(e);
  if (typeof err === "number" && err)
    return (errors[Math.abs(err)] || "打印机报告错误。") + "（" + err + "）";
  if (e instanceof UserIssue || e instanceof LabError) return e.message;
  if (e?.name === "NotFoundError") return "未选择设备。请在 Windows 中确认已配对，选择打印机的蓝牙串口。";
  if (e?.name === "SecurityError" || e?.name === "NotAllowedError")
    return "浏览器未允许串口访问，请在桌面版 Chrome 或 Edge 中打开本页并允许连接。";
  return (
    {
      timeout:
        "打印机没有回复。请断开手机和其他打印程序，确认蓝灯闪烁，再核对完整蓝牙地址并选择对应的打印机。",
      closed: "蓝牙连接中断。",
      "not-ready": "打印机尚未空闲，暂未提交照片。",
      "job-failed": "打印机没有确认任务完成。",
      "unexpected-reply": "回复格式不匹配，请核对设备和蓝牙地址。",
      transport: "无法打开蓝牙串口。请关闭占用打印机的其他程序并检查配对。",
      busy: "已有任务进行中。",
      "bad-image": "无法生成可打印的 JPEG。",
    }[e?.code] || "未能完成操作，请检查蓝牙连接和设备状态。"
  );
}
class UserIssue extends Error {}
class AddressIssue extends UserIssue {}
const connected = () => !!client && !client.closed;
function isCard(row) {
  return [row?.job_state, row?.category, row?.sub_category, row?.stage].some(
    (v) => typeof v === "string" && /^(smart[_ -]?sheet|calibrating|calibration)$/.test(v.toLowerCase()),
  );
}
function deviceStatus(s) {
  if (!s || typeof s.category !== "string" || !s.category.trim() || !Number.isInteger(s.error))
    throw new UserIssue("未取得有效状态，请核对打印机。");
  const power = s.battery_pct ?? s["battery-level"];
  const battery = Number.isFinite(power) && power >= 0 && power <= 100 ? power : null;
  state.device = {
    battery,
    status: s.category,
    error: s.error,
    card: isCard(s),
    time: new Date().toLocaleTimeString("zh-CN", { hour12: false }),
  };
  renderState();
}

// The 1S may report smart_sheet as the device sub-category instead of a job state.
class PocketPrinter extends PrinterClient {
  nextStatus = 0;
  constructor(transport, mac) {
    super(transport, {
      wire: mac ? legacyWireFormat(mac) : plainWireFormat(),
      firstId: 1,
      settings: [],
      timing: { rpcMs: mac ? 10000 : 5200, jobInfoMs: 5000, maxPendingMs: 120000, jobTimeoutMs: 220000 },
    });
    this.direct = !mac;
  }
  async getJobInfo(jobId) {
    const row = await super.getJobInfo(jobId);
    if (!this.printing || !row) return row;
    lastJob = row;
    calibration = isCard(row);
    if (
      !calibration &&
      ["downloading", "processing", "printing", "pending"].includes(row.job_state) &&
      Date.now() >= this.nextStatus
    ) {
      this.nextStatus = Date.now() + 3500;
      try {
        const report = await this.getStatus();
        if (report.job_id == null || report.job_id === jobId) {
          deviceStatus(report);
          calibration = isCard(report);
          if (report.error)
            throw new UserIssue(
              (errors[Math.abs(report.error)] || "设备报错。") + "（" + report.error + "）",
            );
        }
      } catch (e) {
        if (e?.code !== "timeout" || this.closed) throw e;
      }
    }
    if (calibration) sawCard = true;
    return row;
  }
}
function renderState() {
  const busy = state.busy,
    ok = connected(),
    d = state.device,
    locked = !!busy || preparing;
  const blocked = ok && d && (d.error !== 0 || d.status !== "idle");
  const cfg = !!currentAddress;
  $("light").textContent =
    busy === "connect"
      ? "连接中"
      : busy === "print"
        ? "任务进行中"
        : busy === "disconnect"
          ? "断开中"
          : !supported
            ? "不支持串口"
            : ok
              ? blocked
                ? "请检查设备"
                : "已连接"
              : "未连接";
  $("dot").dataset.kind = busy ? "wait" : blocked || !supported || linkHint ? "error" : ok ? "ok" : "";
  $("charge").textContent = d?.battery != null ? d.battery + "%" : "— %";
  $("level").style.width = (d?.battery || 0) + "%";
  $("state").textContent = d
    ? d.error
      ? "错误码 " + d.error
      : d.card
        ? "正在校准"
        : "状态 · " + (states[d.status] || d.status)
    : "蓝牙 · 1S 国行";
  $("when").textContent = d
    ? (client?.direct ? "免地址直连" : "地址连接") + " · " + d.time
    : cfg
      ? addressSource
      : rememberedPort ? "免地址直连" : "自动读取地址";
  $("check").lastElementChild.textContent =
    busy === "connect"
      ? connectionStep || "正在连接…"
      : busy === "check"
        ? "读取中…"
        : ok
          ? "刷新状态"
          : "连接打印机";
  $("check").disabled = locked || !supported;
  $("config").disabled = locked || !supported;
  $("config").hidden = ok;
  $("leave").hidden = !ok;
  $("leave").disabled = locked;
  $("linkHint").textContent = !supported
    ? "请用 Windows 桌面版 Chrome 或 Edge 打开，当前浏览器不支持蓝牙串口。"
    : linkHint || (d?.error && errors[Math.abs(d.error)]) || "";
  $("linkHint").hidden = !$("linkHint").textContent;
  $("enterAddress").hidden = !offerAddress || locked || ok;
  $("fallback").hidden = !offerFallback || locked || ok;
  if ($("finishPair").open) {
    $("finishGo").disabled = $("finishCancel").disabled = $("finishRemember").disabled = locked;
    $("finishGo").textContent = busy === "connect" ? "正在连接…" : "继续连接";
  }
  const multiple = batch?.total > 1;
  $("copyPicker").hidden = !!batch;
  if (!batch) $("copies").value = copies + " 份";
  $("less").disabled = locked || loading || !photo || copies <= 1;
  $("more").disabled = locked || loading || !photo || copies >= maxCopies;
  $("stopRemaining").hidden = !multiple || (batch.submitted && batch.done + 1 === batch.total);
  $("stopRemaining").disabled = !multiple || batch.stop;
  $("stopRemaining").textContent = batch?.stop ? "已请求停止" : "停止后续";
  $("print").disabled = locked || loading || !photo || !supported;
  $("print").lastElementChild.textContent = multiple
    ? (batch.submitted ? "正在打印 " : "准备打印 ") + (batch.done + 1) + "/" + batch.total + " 张"
    : batch
      ? "正在打印…"
      : preparing
        ? "生成预览…"
        : photo && !ok
          ? "连接后打印"
          : "打印 " + copies + " 张";
  $("change").disabled = $("empty").disabled = busy === "print" || loading || preparing;
  $("query").disabled = locked || !ok;
  $("confirm").disabled = locked || !ok || !proof;
  $("notice").classList.toggle("error", !!state.error);
  $("notice").dataset.card = String(calibration);
  $("notice").textContent =
    state.error ||
    state.message ||
    (photo
      ? ok
        ? "确认前可查看最终效果 · 打印前自动检查设备"
        : "请连接打印机，再确认打印"
      : "选择照片后即可预览并确认打印");
  $("meter").parentElement.hidden = busy !== "print" || !state.percent;
  $("meter").style.width = (state.percent || 0) + "%";
  $("recent").textContent = state.number
    ? "最近的任务号为 " + state.number + "。"
    : "可输入设备返回的任务号。";
  $("result").textContent =
    busy === "job"
      ? "正在查询…"
      : !ok
        ? "请先连接打印机。"
        : queryResult || "仅查询已有任务，不会重复打印。";
}
function begin(operation) {
  state.busy = operation;
  linkHint = "";
  offerAddress = false;
  offerFallback = false;
  renderState();
}
function syncAddressActions() {
  const filled = !!$("address").value.trim();
  $("pairGo").textContent = filled ? "用此地址连接" : "自动读取并连接";
  $("autoRead").hidden = !filled;
}
$("address").oninput = syncAddressActions;
function openSetup() {
  if (state.busy || connected()) return;
  $("address").value = currentAddress;
  syncAddressActions();
  $("pairHint").textContent = "";
  $("where").open = offerAddress;
  $("pair").showModal();
  $($("where").open ? "address" : "pairGo").focus();
}
$("copy").onclick = async () => {
  const code = $("command");
  try {
    await navigator.clipboard.writeText(code.textContent);
    $("copy").textContent = "已复制，粘贴到 PowerShell";
  } catch {
    const range = document.createRange();
    range.selectNodeContents(code);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    $("copy").textContent = "请按 Ctrl+C 复制选中的命令";
  }
};
$("forget").onclick = () => {
  currentAddress = "";
  addressSource = "";
  storeLocal("address", "");
  storeLocal("job", "");
  state.number = null;
  queryResult = "";
  linkHint = "";
  offerAddress = false;
  offerFallback = false;
  $("address").value = "";
  syncAddressActions();
  $("pairHint").textContent = "已清除网页记住的地址和任务号。";
  const port = rememberedPort;
  rememberedPort = null;
  if (port?.forget) port.forget().catch(() => {});
  renderState();
};
function setRemember(remember) {
  $("remember").checked = remember;
  storeLocal("remember", remember ? "" : "off");
  if (!remember) storeLocal("address", "");
}
$("remember").onchange = () => setRemember($("remember").checked);
$("pairForm").onsubmit = (e) => {
  e.preventDefault();
  const raw = $("address").value.trim(),
    mac = address(raw);
  if (raw && !mac) {
    $("pairHint").textContent = "留空可自动读取地址，或填写完整的 12 位十六进制地址。";
    $("address").focus();
    return;
  }
  $("pair").close();
  if (mac) connect(mac, { choose: true });
  else autoConnect();
};
$("autoRead").onclick = () => {
  $("pair").close();
  autoConnect();
};
$("tryDirect").onclick = () => {
  $("pair").close();
  connect("", { choose: true, directOnly: true });
};
function onDisconnect(old) {
  if (client !== old) return;
  client = null;
  state.device = null;
  if ($("proof").open) $("proof").close();
  if (state.busy !== "disconnect") linkHint = "蓝牙已断开，请检查打印机。";
  renderState();
}
async function disconnect() {
  if (state.busy) return;
  begin("disconnect");
  const previous = client;
  try {
    await previous?.close();
  } finally {
    onDisconnect(previous);
    state.busy = "";
    renderState();
  }
}
function checkDirectError(printer, error) {
  if (printer.closed) throw new UserIssue("蓝牙连接已断开，请重新连接。");
  if (printerCode(error) === -8201)
    throw new AddressIssue(
      "打印机拒绝了免地址直连（-8201）。可在米家 App 添加打印机后断开手机蓝牙再试，或填写蓝牙地址。",
    );
  if (!(error instanceof UserIssue) && !["timeout", "unexpected-reply"].includes(error?.code))
    throw error;
}

async function readBackupAddress(printer, cause) {
  connectionStep = "正在查询备用地址…";
  renderState();
  const reason = cause.code === "timeout" ? "免地址直连超时" : "未收到有效的打印机状态";
  try {
    const info = await printer.getDeviceInfo();
    const mac = address(info.mac);
    if (mac) return mac;
  } catch (e) {
    checkDirectError(printer, e);
    if (e.code === "timeout")
      throw new AddressIssue(reason + "，打印机也未回复地址查询。请断开手机蓝牙后重试，或填写蓝牙地址。");
  }
  throw new AddressIssue(reason + "，也没读到有效的蓝牙地址。请手动填写完整地址。");
}

async function autoConnect() {
  if (state.busy || !supported || connected()) return;
  connectionStep = "请选择打印机…";
  begin("connect");
  try {
    const mac = address(
      await readAccessoryAddress((step) => {
        connectionStep = step;
        renderState();
      }),
    );
    if (!mac) throw new UserIssue("配件未返回有效的蓝牙地址。");
    const dialog = $("finishPair");
    $("suffix").textContent = mac.replaceAll(":", "").slice(-4);
    $("finishHint").textContent = "";
    $("finishRemember").checked = $("remember").checked;
    // The second chooser needs a fresh click. Only the user can match the two Bluetooth services.
    $("finishGo").onclick = async () => {
      $("finishHint").textContent = "";
      await connect(mac, { choose: true, viaAccessory: true });
      if (connected()) dialog.close();
      else {
        $("finishHint").textContent = linkHint;
        linkHint = "";
        renderState();
        $("finishGo").focus();
      }
    };
    dialog.showModal();
  } catch (e) {
    linkHint = e.name === "NotFoundError"
      ? "未选择配件。若列表里没有打印机，可尝试免地址直连或手动填写地址。"
      : explain(e);
    offerAddress = offerFallback = true;
  } finally {
    state.busy = "";
    connectionStep = "";
    renderState();
    if ($("finishPair").open) $("finishGo").focus();
  }
}
$("finishPair").oncancel = (event) => {
  if (state.busy) event.preventDefault();
};
$("finishPair").onclose = () => {
  $("finishGo").onclick = null;
  $("suffix").textContent = "";
  $("finishHint").textContent = "";
};
$("fallback").onclick = () => connect("", { choose: true });

async function connect(mac, { choose = false, directOnly = false, viaAccessory = false } = {}) {
  if (state.busy || !supported || connected()) return;
  connectionStep = mac ? "正在用地址连接…" : "正在尝试免地址直连…";
  begin("connect");
  let candidate = null;
  try {
    const port = choose || !rememberedPort ? await requestBluetoothPort() : rememberedPort;
    const id = port.getInfo().bluetoothServiceClassId;
    if (id !== 0x1101 && String(id).toLowerCase() !== BLUETOOTH.sppServiceClassId)
      throw new UserIssue("请选择打印机的蓝牙串口，不能使用普通 USB 串口。");

    let discovered = viaAccessory;
    if (!mac) {
      candidate = new PocketPrinter(await WebSerialTransport.open(port, null), null);
      try {
        deviceStatus(await candidate.getStatus());
      } catch (e) {
        checkDirectError(candidate, e);
        if (directOnly)
          throw new AddressIssue(
            e.code === "timeout"
              ? "打印机未回复免地址状态查询。可改用地址连接。"
              : "未收到有效的打印机状态。可改用地址连接。",
          );
        mac = await readBackupAddress(candidate, e);
        discovered = true;
        // Only switching to the address-based mode requires a fresh RFCOMM connection.
        await candidate.close();
      }
    }
    if (mac) {
      connectionStep = discovered ? "正在验证地址…" : "正在用地址连接…";
      renderState();
      const transport = discovered
        ? await WebSerialTransport.reopen(port, mac)
        : await WebSerialTransport.open(port, mac);
      candidate = new PocketPrinter(transport, mac);
      deviceStatus(await candidate.getStatus());
    }
    if (candidate.closed) throw new UserIssue("蓝牙连接已断开。");
    client = candidate;
    // A temporary direct connection may belong to a different printer than the saved address.
    rememberedPort = !mac && currentAddress ? null : port;
    candidate.onClose = () => onDisconnect(candidate);
    if (mac) {
      if (viaAccessory) setRemember($("finishRemember").checked);
      if (discovered) addressSource = "打印机已识别";
      else if (currentAddress !== mac) addressSource = "已验证地址";
      currentAddress = mac;
      if ($("remember").checked && !storeLocal("address", mac)) say("连接成功，浏览器未允许记住地址。");
      else if (discovered || addressSource === "Windows 已识别")
        say("已自动获取蓝牙地址，打印机连接成功。");
    }
    if (!state.number || !state.error) {
      state.error = "";
      state.message = "";
    }
    queryResult = "";
  } catch (e) {
    if (candidate) await candidate.close().catch(() => {});
    state.device = null;
    client = null;
    rememberedPort = null;
    linkHint = viaAccessory && (e.code === "timeout" || printerCode(e) === -8201)
      ? "地址验证未通过。请断开手机蓝牙，重新选择尾号 " + $("suffix").textContent + " 的打印机。"
      : explain(e);
    offerAddress = e instanceof AddressIssue;
  } finally {
    connectionStep = "";
    state.busy = "";
    renderState();
  }
}
async function check() {
  if (state.busy) return;
  if (!connected()) return currentAddress || rememberedPort ? connect(currentAddress) : autoConnect();
  begin("check");
  try {
    deviceStatus(await client.getStatus());
  } catch (e) {
    linkHint = explain(e);
    await client?.close().catch(() => {});
    client = null;
    state.device = null;
  } finally {
    state.busy = "";
    renderState();
  }
}
$("check").onclick = check;
$("config").onclick = openSetup;
$("enterAddress").onclick = openSetup;
$("leave").onclick = disconnect;

async function printable() {
  const page = document.createElement("canvas");
  page.width = 1040;
  page.height = 1560;
  draw(page.getContext("2d", { willReadFrequently: true }));
  for (const quality of [
    0.96, 0.94, 0.92, 0.9, 0.87, 0.84, 0.8, 0.75, 0.7, 0.64, 0.58, 0.5, 0.42, 0.34, 0.26, 0.2,
  ]) {
    const blob = await new Promise((resolve) => page.toBlob(resolve, "image/jpeg", quality));
    if (blob?.type === "image/jpeg" && blob.size <= 500 * 1024) return blob;
  }
  throw new UserIssue("无法生成 500 KB 内的 JPEG，请更换照片。");
}
function clearProof() {
  if (proof?.src) URL.revokeObjectURL(proof.src);
  proof = null;
  $("finalImage").removeAttribute("src");
}
$("proof").onclose = clearProof;
$("less").onclick = () => {
  copies = Math.max(1, copies - 1);
  renderState();
};
$("more").onclick = () => {
  copies = Math.min(maxCopies, copies + 1);
  renderState();
};
$("stopRemaining").onclick = () => {
  if (!batch) return;
  batch.stop = true;
  renderState();
};
$("print").onclick = async () => {
  if (!photo || preparing || loading || state.busy || !supported) return;
  if (!connected()) return check();
  preparing = true;
  renderState();
  try {
    const blob = await printable();
    proof = { blob, src: URL.createObjectURL(blob), owner: client, total: copies };
    $("paperCount").textContent = "米家口袋打印机 1S · 需 " + copies + " 张相纸";
    $("confirm").lastElementChild.textContent = "确认打印 " + copies + " 张";
    $("finalImage").src = proof.src;
    await $("finalImage").decode();
    if (!connected() || proof.owner !== client) throw new UserIssue("蓝牙已断开，请重新连接。");
    $("proof").showModal();
  } catch (e) {
    clearProof();
    say(explain(e));
  } finally {
    preparing = false;
    renderState();
  }
};
function progress(p) {
  if (p.phase === "checking") state.message = "正在检查设备状态…";
  if (p.phase === "creating") {
    // The user can stop during the asynchronous ready check, before print_job is sent.
    if (batch.stop) throw stopped;
    batch.submitted = true;
    state.number = null;
    storeLocal("job", "");
    state.message = "正在创建打印任务…";
  }
  if (p.phase === "sending") {
    if (!state.number) {
      state.number = p.jobId;
      storeLocal("job", p.jobId);
    }
    state.percent = Math.floor((p.bytesSent * 100) / p.totalBytes);
    state.message = "#" + p.jobId + " · 传输照片 " + state.percent + "%";
  }
  if (p.phase === "printing") {
    const text = calibration
      ? cardNotice
      : p.jobState === "pending"
        ? "等待相纸，请检查纸仓。"
        : p.jobState === "finished"
          ? "正在核对任务结果…"
          : (states[p.jobState] || "等待打印机处理") + "…";
    state.message = "#" + p.jobId + " · " + text;
  }
  renderState();
}
async function printCopies(owner, data) {
  while (batch.done < batch.total && !batch.stop) {
    if (client !== owner || owner.closed) throw new UserIssue("蓝牙连接中断。");
    lastJob = null;
    calibration = false;
    owner.nextStatus = 0;
    state.percent = 0;
    let out;
    try {
      out = await owner.print(data, progress);
    } catch (e) {
      if (e === stopped) return;
      throw e;
    }
    if (
      lastJob?.job_id !== out.jobId ||
      lastJob.job_state !== "finished" ||
      (lastJob.prt_copies != null && lastJob.prt_copies !== 1)
    ) {
      throw new UserIssue("任务号或打印份数未确认。");
    }
    if (out.status && connected()) deviceStatus(out.status);
    else state.device = null;
    batch.done++;
    batch.submitted = false;
    if (batch.done === batch.total || batch.stop) return;

    // A finished job can precede the printer returning to idle. Only recheck status.
    let status = out.status;
    for (
      let i = 0;
      i < 6 && status?.error === 0 && ["processing", "printing"].includes(status.category);
      i++
    ) {
      state.message = "已完成 " + batch.done + " 张，正在等待打印机空闲…";
      state.percent = 0;
      renderState();
      await new Promise((resolve) => setTimeout(resolve, 1000));
      if (batch.stop) return;
      status = await owner.getStatus();
      deviceStatus(status);
      if (batch.stop) return;
    }
    assertReadyToPrint(status);
  }
}
$("confirm").onclick = async () => {
  if (!proof || state.busy || !connected() || proof.owner !== client) return;
  const { blob, owner, total } = proof;
  clearProof();
  $("proof").close();
  batch = { total, done: 0, submitted: false, stop: false };
  state.percent = 0;
  state.error = "";
  state.message = "准备打印…";
  sawCard = false;
  queryResult = "";
  document.querySelector(".workspace").inert = document.querySelector(".adjust").inert = true;
  begin("print");
  try {
    const data = new Uint8Array(await blob.arrayBuffer());
    await printCopies(owner, data);
    if (batch.done < total) {
      state.message =
        "已停止，已完成 " +
        batch.done +
        "/" +
        total +
        " 张，剩余 " +
        (total - batch.done) +
        " 张未提交。";
    } else {
      const summary =
        total === 1 ? "任务 #" + state.number + " 已完成" : "已完成 " + total + "/" + total + " 张";
      state.message = summary + "，请取走照片。" + (sawCard ? " 已收到校准状态。" : "");
    }
  } catch (e) {
    if (e?.code === "not-ready" && e.detail?.category && Number.isInteger(e.detail.error))
      deviceStatus(e.detail);
    state.message = "";
    state.error =
      (total > 1 ? "已完成 " + batch.done + "/" + total + " 张。" : "") +
      (state.number && batch.submitted ? "任务 #" + state.number + " · " : "") +
      explain(e) +
      (batch.submitted
        ? " 请核对出纸，勿重复提交。"
        : batch.done
          ? " 剩余照片未提交。"
          : " 未提交照片。");
  } finally {
    document.querySelector(".workspace").inert = document.querySelector(".adjust").inert = false;
    batch = null;
    copies = 1;
    calibration = false;
    state.busy = "";
    renderState();
  }
};
$("howCard").onclick = () => $("cards").showModal();
$("help").onclick = () => $("info").showModal();
$("history").onclick = () => {
  $("number").value = state.number || "";
  queryResult = "";
  $("tasks").showModal();
  renderState();
};
$("lookup").onsubmit = async (e) => {
  e.preventDefault();
  if (!connected() || state.busy) return;
  const id = Number($("number").value);
  if (!Number.isInteger(id) || id < 1 || id > 4294967295) {
    queryResult = "请输入有效的任务号。";
    renderState();
    return;
  }
  begin("job");
  try {
    const job = await client.getJobInfo(id);
    if (!job || !job.job_state) throw new UserIssue("没有与该编号匹配的任务。");
    queryResult =
      "任务 #" +
      id +
      " · " +
      (isCard(job) ? "正在校准" : states[job.job_state] || job.job_state) +
      (Number.isInteger(job.prt_copies) ? " · 已印 " + job.prt_copies + " 张" : "");
  } catch (e) {
    queryResult = explain(e);
  } finally {
    state.busy = "";
    renderState();
  }
};
window.addEventListener("beforeunload", (e) => {
  if (state.busy === "print") {
    e.preventDefault();
    e.returnValue = true;
  }
});
window.addEventListener("pagehide", () => {
  if ($("finishPair").open) $("finishPair").close();
  if (client) void client.close().catch(() => {});
});
document
  .querySelectorAll("[data-close]")
  .forEach((el) => (el.onclick = () => el.closest("dialog").close()));
sync();
