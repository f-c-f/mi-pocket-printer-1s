(() => {
  window.transmissions = [];
  window.chooser = 0;
  window.opens = window.closes = 0;
  window.queries = [];
  window.mode = "ok";
  window.photos = [];
  const toBlob = HTMLCanvasElement.prototype.toBlob;
  HTMLCanvasElement.prototype.toBlob = function (fn, ...args) {
    return toBlob.call(
      this,
      (b) => {
        if (b?.type === "image/jpeg" && b.size <= 512000) photos.push(b);
        fn(b);
      },
      ...args,
    );
  };
  function toBase(a) {
    return btoa(String.fromCharCode(...a));
  }
  window.toBase = toBase;
  function response(id, body, version = 1) {
    const msg =
      mode === "refused" ? { method: "event.rpt_err", params: { code: -8201 } } : { result: body, id };
    const bytes = new TextEncoder().encode(JSON.stringify(msg) + "\x00");
    const pack = new Uint8Array(bytes.length + 22);
    const d = new DataView(pack.buffer);
    pack.set([126, version, 0, 1, 7, 3]);
    d.setUint32(10, id, true);
    d.setUint16(14, 1, true);
    d.setUint16(16, 1, true);
    d.setUint16(18, bytes.length, true);
    pack.set(bytes, 20);
    pack[pack.length - 2] = pack.slice(1, -2).reduce((x, y) => x + y, 0) & 255;
    pack[pack.length - 1] = 126;
    return pack;
  }
  class Port extends EventTarget {
    getInfo() {
      return { bluetoothServiceClassId: "00001101-0000-1000-8000-00805f9b34fb" };
    }
    async open(settings) {
      if (this.readable) throw Error("duplicate open");
      window.opens++;
      let id = 0;
      this.readable = new ReadableStream({
        start: (c) => {
          this.c = c;
        },
      });
      this.writable = new WritableStream({
        write: (b) => {
          transmissions.push(toBase(b));
          if (b[3] === 2) {
            if (mode === "lost" || (mode === "batch-lost" && id === 7)) {
              this.dispatchEvent(new Event("disconnect"));
              throw Error("drop");
            }
            return;
          }
          id++;
          let idle = {
            category: "idle",
            sub_category: "init",
            error: 0,
            battery: 2,
            battery_pct: 87,
            clean_remain: 20,
          };
          let payload = idle;
          if (mode === "ok") {
            if (id === 3) payload = { job_id: 68 };
            if (id === 4) payload = [{ job_id: 68, job_state: "processing", prt_copies: 0 }];
            if (id === 5)
              payload = {
                category: "processing",
                sub_category: "smart_sheet",
                job_id: 68,
                error: 0,
                battery_pct: 86,
              };
            if (id === 6 || id === 8)
              payload = [
                { job_id: 66, job_state: "pending" },
                { job_id: 68, job_state: "finished", prt_copies: 1 },
              ];
          } else if (mode.startsWith("batch") && id > 1) {
            // Each copy has a ready check, creation, job reply and final status.
            const step = mode === "batch-busy" && id >= 6 ? id - 1 : id;
            const job_id = 101 + Math.floor((step - 2) / 4);
            if (step % 4 === 3) payload = { job_id };
            if (step % 4 === 0)
              payload = [{ job_id, job_state: "finished", prt_copies: mode === "batch-wrong" ? 2 : 1 }];
            if (mode === "batch-busy" && id === 5) payload = { ...idle, category: "processing" };
            if (mode === "batch-after" && id === 5) payload = { ...idle, error: -7002 };
            if (mode === "batch-paper" && id === 6) payload = { ...idle, error: -7101 };
          } else if (mode === "missing") payload = { ...idle, error: -7109 };
          else if (mode === "lost" && id === 3) payload = { job_id: 88 };
          else if (mode === "mismatch" && id === 2)
            payload = [{ job_id: 69, job_state: "finished", prt_copies: 1 }];
          if (mode === "other") payload = { category: "idle", error: 0, "battery-level": 54 };
          const plain = (b[19] & 12) === 0;
          let replyId = id;
          if (plain) {
            const query = JSON.parse(new TextDecoder().decode(b.slice(20, -2)).replace(/\0+$/, ""));
            queries.push(query);
            // On this connection photo frames and commands share a sequence.
            replyId = query.id;
            if (mode === "noReply") return;
            if (mode === "dropConnect") {
              this.dispatchEvent(new Event("disconnect"));
              return;
            }
            if (query.method === "mixed_status") {
              if (mode === "silentStatus") return;
              if (["fallback", "invalid", "absent", "object", "multiple", "invalidStatus"].includes(mode))
                payload = { category: "idle" };
            } else if (query.method === "get_prop") {
              if (query.params.length !== 1 || query.params[0] !== "device_info")
                throw Error("unexpected query");
              const mac =
                mode === "invalid" ? "00:00:00:00:00:00" : mode === "absent" ? null : "02-00-00-00-12-34";
              payload = mode === "object" ? { mac } : [{ mac }];
              if (mode === "multiple") payload.push({ mac: "02:01:02:03:12:34" });
            } else if (!["print_job", "job_info"].includes(query.method))
              throw Error("unexpected command");
          }
          if (!plain && mode === "invalidStatus") payload = { mac: "020000001234" };
          const frame = response(replyId, payload, mode === "other" ? 100 : 1);
          if ((mode === "batch-stop" && id === 4) || (mode === "batch-before" && id === 6)) {
            window.releaseReply = () => this.c.enqueue(frame);
            return;
          }
          this.c.enqueue(frame.slice(0, 3));
          this.c.enqueue(frame.slice(3, 7));
          this.c.enqueue(frame.slice(7));
        },
      });
    }
    async close() {
      window.closes++;
      this.readable = null;
      this.writable = null;
    }
    async forget() {}
  }
  const port = new Port();
  Object.defineProperty(navigator, "serial", {
    configurable: true,
    value: {
      requestPort(opts) {
        if (opts.filters[0].bluetoothServiceClassId === "00000000-deca-fade-deca-deafdecacaff")
          return Promise.reject(new DOMException("No accessory selected", "NotFoundError"));
        window.chooser++;
        if (mode === "cancel") return Promise.reject(new DOMException("Cancelled", "NotFoundError"));
        if (!opts.filters[0].bluetoothServiceClassId) throw Error("not filtered");
        return Promise.resolve(port);
      },
      getPorts() {
        return Promise.resolve([]);
      },
    },
  });
})();
