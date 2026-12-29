"use strict";
const $ = (id) => document.getElementById(id);
const canvas = $("canvas");
const ctx = canvas.getContext("2d", { willReadFrequently: true });
const controls = ["zoom", "sun", "drop", "warm"];
const defaults = () => ({ fit: "fit", tone: 0, zoom: 100, sun: 0, drop: 0, warm: 0, rot: 0, x: 0, y: 0 });
let edit = defaults(),
  photo = null,
  name = "",
  sequence = 0,
  drag = null,
  frame = 0;
let state = { busy: "", revision: -1 },
  preparing = false,
  sending = false,
  proof = null;
let poll,
  toast,
  offline = false,
  loading = false,
  clearBefore = -1;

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
  if (!file || preparing || document.querySelector("dialog[open]") || sending || state.busy === "print")
    return;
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
    if (state.job === "done") clearBefore = state.revision;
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

async function api(action, body = null, extra = {}) {
  let resp;
  try {
    resp = await fetch(
      "/api/" + action,
      action === "state"
        ? { cache: "no-store" }
        : {
            method: "POST",
            headers: { "X-Studio": "1S", ...extra },
            body,
          },
    );
  } catch {
    throw Error("无法连接本机服务，请检查 Python 窗口。");
  }
  if (!resp.ok) throw Error((await resp.json()).error || "操作失败，请检查本机服务。");
  if (action === "proof") return { ticket: resp.headers.get("X-Print-Ticket"), blob: await resp.blob() };
  return resp.json();
}
function renderState() {
  const d = state.device,
    busy = state.busy,
    locked = !!busy || sending;
  const bad = !!d && (d.error !== 0 || d.status !== "idle");
  const active = locked || loading || preparing;
  $("dot").dataset.kind = offline
    ? "error"
    : busy
      ? "wait"
      : bad || (!d && state.error)
        ? "error"
        : d
          ? "ok"
          : "";
  $("light").textContent = offline
    ? "服务已断开"
    : busy === "print"
      ? "打印任务中"
      : busy
        ? "检测中"
        : d
          ? bad
            ? "请检查设备"
            : "上次检测正常"
          : state.error
            ? "连接失败"
            : "尚未检测";
  $("charge").textContent = d && d.battery != null ? d.battery + "%" : "— %";
  $("level").style.width = (d?.battery || 0) + "%";
  $("when").textContent = d ? "检测于 " + d.when : "未读取电量";
  $("state").textContent = d
    ? d.error
      ? "错误码 " + d.error
      : d.status === "idle"
        ? "状态 · 空闲"
        : "状态 · " + d.status
    : "蓝牙 · 1S 国行";
  $("check").lastElementChild.textContent =
    busy === "check" ? "正在检测…" : offline ? "重新连接本机服务" : d ? "刷新设备状态" : "检测蓝牙连接";
  $("check").disabled = active && !offline;
  $("print").disabled = active || !photo || offline;
  $("print").lastElementChild.textContent =
    busy === "print" ? "正在打印…" : preparing ? "生成预览…" : "打印 1 张";
  $("change").disabled = $("empty").disabled = busy === "print" || sending || loading || preparing;
  $("query").disabled = locked || offline;
  const err = offline ? "连接中断，请检查终端和设备出纸情况。" : state.error;
  $("notice").textContent =
    err ||
    (busy === "print" && state.number ? "#" + state.number + " · " : "") +
      (clearBefore === state.revision ? "" : state.message || "") ||
    (photo ? "确认前可查看最终效果 · 打印时自动检查设备" : "选择照片后即可预览并确认打印");
  $("notice").classList.toggle("error", !!err);
  $("meter").parentElement.hidden = busy !== "print" || !state.percent;
  $("meter").style.width = (state.percent || 0) + "%";
  $("recent").textContent = state.number
    ? "本次运行最近的任务号为 " + state.number + "。"
    : "输入之前打印时显示的任务号。";
  $("confirm").disabled = locked || offline;
  if ($("tasks").open) {
    const result = state.lookup;
    $("result").textContent =
      busy === "job"
        ? "正在读取任务…"
        : err ||
          (result
            ? "任务 #" +
              result.id +
              " · " +
              result.state +
              (Number.isInteger(result.copies) ? " · 已打印 " + result.copies + " 张" : "")
            : "只读取打印记录，不会重新提交照片。");
  }
}
function update(next) {
  offline = false;
  if (next.revision >= state.revision) state = next;
  renderState();
  clearTimeout(poll);
  if (state.busy) poll = setTimeout(refresh, 550);
}
async function refresh() {
  try {
    update(await api("state"));
  } catch {
    offline = true;
    renderState();
    clearTimeout(poll);
    poll = setTimeout(refresh, 3500);
  }
}
async function request(action, body, headers) {
  if (sending || state.busy) return;
  sending = true;
  renderState();
  try {
    update(await api(action, body, headers));
  } catch (e) {
    say(e.message + (action === "print" ? " 请勿重复提交，先核对任务。" : ""));
    await refresh();
  } finally {
    sending = false;
    renderState();
  }
}
$("check").onclick = () => (offline ? refresh() : request("check"));
$("print").onclick = async () => {
  if (!photo || preparing || sending || state.busy || offline) return;
  preparing = true;
  renderState();
  try {
    proof = await api("proof", await sourceBlob());
    proof.src = URL.createObjectURL(proof.blob);
    $("finalImage").src = proof.src;
    await $("finalImage").decode();
    $("proof").showModal();
  } catch (e) {
    clearProof();
    say(e.message);
  } finally {
    preparing = false;
    renderState();
  }
};
function clearProof() {
  if (proof?.src) URL.revokeObjectURL(proof.src);
  proof = null;
  $("finalImage").removeAttribute("src");
}
$("proof").onclose = clearProof;
$("confirm").onclick = () => {
  if (!proof || sending || state.busy) return;
  const { blob, ticket } = proof;
  $("proof").close();
  request("print", blob, { "X-Print-Ticket": ticket });
};
$("help").onclick = () => $("info").showModal();
$("history").onclick = () => {
  $("number").value = state.number || state.lookup?.id || "";
  $("tasks").showModal();
  renderState();
};
$("lookup").onsubmit = (e) => {
  e.preventDefault();
  request("job", $("number").value);
};
document
  .querySelectorAll("[data-close]")
  .forEach((el) => (el.onclick = () => el.closest("dialog").close()));
window.addEventListener("focus", () => {
  if (!sending) refresh();
});
sync();
refresh();
