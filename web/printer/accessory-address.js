import { BLUETOOTH, IAP2 } from "./config";
import { Iap2Link } from "./iap2-link";
import {
  ControlReader, MESSAGE, encodeControlMessage, findExternalAccessoryProtocol, readBluetoothAddress,
} from "./iap2";
import { accessoryKey, CertificateError, verifyAccessory } from "./accessory-proof";

export class LabError extends Error {}

async function identify(link, progress) {
  const session = link.floor.controlSession;
  const reader = new ControlReader();
  const send = (id, params) => link.sendMessage(session, [encodeControlMessage(id, params)]);
  let pending;
  link.onSession(session, (payload) => {
    const { messages, problems } = reader.push(payload);
    if (problems.length) throw new LabError("配件消息格式有误。");
    for (const message of messages) {
      if (message.id === MESSAGE.authenticationFailed) throw new LabError("配件验证失败。");
      if (pending?.id === message.id) {
        pending.resolve(message.params);
        pending = null;
      }
    }
  });

  async function ask(id, response, params) {
    let timer;
    // The printer can reply in the very packet acknowledging our request.
    const answer = new Promise((resolve) => { pending = { id: response, resolve }; });
    try {
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new LabError("等待配件回复超时。")), IAP2.timing.controlReplyMs);
      });
      return await Promise.race([
        Promise.all([send(id, params), answer]).then(([, reply]) => reply),
        timeout,
      ]);
    } finally {
      clearTimeout(timer);
      pending = null;
    }
  }

  function value(params) {
    const matches = params.filter(([id]) => id === 0);
    if (matches.length !== 1 || !matches[0][1].length) throw new LabError("配件回复缺少有效数据。");
    return matches[0][1];
  }

  progress("读取配件证书");
  const certificate = value(await ask(MESSAGE.requestAuthenticationCertificate, MESSAGE.authenticationCertificate));
  progress("检查配件证书");
  const key = await accessoryKey(certificate).catch((error) => {
    const reason = error instanceof CertificateError ? error.message : "C06 · 浏览器未能完成证书校验。";
    throw new LabError(reason + "证书 " + certificate.length + " 字节。");
  });
  progress("验证配件签名");
  const verified = await verifyAccessory(key, async (challenge) =>
    value(await ask(MESSAGE.requestAuthenticationChallengeResponse, MESSAGE.authenticationResponse, [[0, challenge]]))
  );
  if (!verified) throw new LabError("配件回复与本次请求不匹配。");
  await send(MESSAGE.authenticationSucceeded);

  progress("读取配件识别信息");
  const info = await ask(MESSAGE.startIdentification, MESSAGE.identificationInformation);
  if (findExternalAccessoryProtocol(info, IAP2.protocolName) === null) {
    throw new LabError("所选配件未声明米家 1S 打印服务。");
  }
  const result = readBluetoothAddress(info);
  if (!result.address) throw new LabError("识别信息中没有可用的蓝牙地址。");
  await send(MESSAGE.identificationAccepted);
  return Array.from(result.address, (n) => n.toString(16).padStart(2, "0")).join(":").toUpperCase();
}

export async function readAccessoryAddress(report) {
  const uuid = BLUETOOTH.accessoryServiceClassId;
  const port = await navigator.serial.requestPort({
    filters: [{ bluetoothServiceClassId: uuid }],
    allowedBluetoothServiceClassIds: [uuid],
  });
  if (String(port.getInfo().bluetoothServiceClassId).toLowerCase() !== uuid) {
    throw new LabError("所选端口不属于配件服务，已停止。");
  }
  report("正在打开配件通道…");
  try {
    await port.open({ baudRate: BLUETOOTH.baudRate, bufferSize: BLUETOOTH.readBufferSize });
  } catch {
    throw new LabError("未能打开配件通道。请关闭占用打印机的应用后重试。");
  }

  let stage, link, reader, writer, timer, received = 0;
  const progress = (text) => {
    if (link?.failure) throw link.failure;
    stage = text;
    report("正在" + stage + "…");
  };
  try {
    progress("建立配件连接");
    if (!port.readable || !port.writable) throw new LabError("串口数据流不可用。");
    reader = port.readable.getReader();
    writer = port.writable.getWriter();
    link = new Iap2Link({
      write: (bytes) => writer.write(bytes),
      timing: IAP2.timing,
      initialPsn: IAP2.initialPsn,
      eaSessionId: IAP2.eaSessionId,
    });

    async function listen() {
      while (!link.failure) {
        const { value, done } = await reader.read();
        if (done) throw new LabError("配件已断开。");
        received += value.byteLength;
        if (received > 65536) throw new LabError("配件回复过长，已停止。");
        link.receive(value);
      }
      throw link.failure;
    }
    const stopped = new Promise((_, reject) => {
      link.onFailure(reject);
      timer = setTimeout(() => reject(new LabError("连接超时。")), 26000);
    });
    const read = link.handshake().then(() => identify(link, progress));
    return await Promise.race([read, listen(), stopped]);
  } catch (error) {
    const reason = error instanceof LabError ? error.message :
      error.code === "timeout" ? "等待配件回应超时。" : "配件连接中断或回复不兼容。";
    throw new LabError(stage + "失败。" + reason + "已接收 " + received + " 字节。");
  } finally {
    clearTimeout(timer);
    link?.close();
    await Promise.all([reader?.cancel().catch(() => {}), writer?.abort().catch(() => {})]);
    reader?.releaseLock();
    writer?.releaseLock();
    await port.close().catch(() => {
      throw new LabError("配件通道未能正常关闭。请关闭检测页后再试。");
    });
  }
}
