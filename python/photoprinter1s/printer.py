"""The printer's commands. Only status, printing, and cancel/resume of our own job are
implemented; firmware, reset and calibration commands are deliberately absent."""

from __future__ import annotations

import json
import socket
import time
from collections import deque
from typing import Callable

from . import protocol

REPLY_TIMEOUT = 5.0
WRITE_TIMEOUT = 45.0  # the printer can stop reading for 10+ s in the middle of a photo
POLL_INTERVAL = 2.0
JOB_TIMEOUT = 180.0
PENDING_TIMEOUT = 15 * 60.0
FRAMES_PER_WRITE = 3

# media_size 5011 is the 2 x 3 inch sheet; channel 528 means Bluetooth SPP.
JOB = {"job_type": 0, "media_size": 5011, "media_type": 2010, "copies": 1, "channel": 528}

UNREADABLE_CODE = -8201

ERRORS = {
    -5001: "unsupported method", -5002: "bad parameters", -6002: "system error",
    -6003: "the printer could not decode the image",
    -7001: "cover open", -7002: "print head overheating, let it cool down",
    -7101: "out of paper", -7102: "wrong paper, use the 2 x 3 inch paper for this printer",
    -7103: "paper load problem, reload the paper", -7104: "paper jam",
    -7105: "paper length error", -7106: "paper eject error", -7107: "paper error",
    -7109: "calibration card missing, put the orange card under the paper",
    -7110: "paper removed", -7111: "paper removed", -7112: "paper removed", -7114: "paper removed",
    -7301: "hardware error", -7302: "broken print head dots",
    -7308: "overheated, let it cool down", -7309: "too cold, let it warm up",
    -7310: "battery critical, charge it", -7311: "battery empty, charge it",
    -8001: "no such job", -8002: "print queue full", -8004: "file too large",
    -8005: "transfer error", -8006: "battery too low, charge it",
    -8108: "overheated, let it cool down", -8109: "too cold, let it warm up",
    UNREADABLE_CODE: "the printer could not read the command (is the Bluetooth address right?)",
}


class PrinterError(Exception):
    pass


class ReplyTimeout(PrinterError):
    pass


def describe_error(code) -> str:
    text = ERRORS.get(-abs(code)) if isinstance(code, int) else None
    return f"{text} ({code})" if text else f"error {code}"


class Printer:
    """Talks to the printer over a connected socket (see bluetooth.connect)."""

    def __init__(self, sock: socket.socket, mac: str, log: Callable[[str], None] | None = None):
        self._sock = sock
        self._key = protocol.derive_key(mac)
        self._log = log or (lambda line: None)
        self._reader = protocol.FrameReader()
        self._messages: deque[dict] = deque()
        self._sequence = 0

    def __enter__(self) -> Printer:
        return self

    def __exit__(self, *exc) -> None:
        self._sock.close()

    # -- commands

    def status(self) -> dict:
        return self._request("mixed_status", {})

    def device_info(self) -> dict:
        result = self._request("get_prop", ["device_info"])
        return result[0] if isinstance(result, list) and result else result

    def print_jpeg(
        self,
        jpeg: bytes,
        on_progress: Callable[[str], None] = lambda text: None,
        on_pending: Callable[[], str | None] = lambda: None,
    ) -> int:
        """Print and wait until the paper is out. Returns the job id.

        `on_pending` is called on every poll while the printer waits for paper; it may
        return "resume" or "cancel". Nothing is ever cancelled or resumed without it."""
        status = self.status()
        if status.get("category") != "idle" or status.get("error") != 0:
            error = status.get("error")
            reason = describe_error(error) if error else f"it is {status.get('category')}"
            raise PrinterError(f"The printer is not ready: {reason}. Nothing was sent.")

        created = self._request("print_job", {**JOB, "file_size": len(jpeg)})
        job_id = created.get("job_id") if isinstance(created, dict) else None
        if not isinstance(job_id, int):
            raise PrinterError(f"The printer gave no job id: {created}")

        frames = protocol.file_frames(self._key, job_id, jpeg)
        for i in range(0, len(frames), FRAMES_PER_WRITE):
            self._send(b"".join(frames[i : i + FRAMES_PER_WRITE]))
            self._raise_reported_error()
            done = min(i + FRAMES_PER_WRITE, len(frames))
            on_progress(f"sending {100 * done // len(frames)}%")
        self._wait_for_job(job_id, on_progress, on_pending)
        return job_id

    def _wait_for_job(self, job_id, on_progress, on_pending) -> None:
        active = pending = 0.0
        last_poll = time.monotonic()
        state = None
        while True:
            try:
                state = self._job_state(job_id) or state
            except ReplyTimeout:
                pass  # the printer is sometimes too busy to answer while printing
            now = time.monotonic()
            if state == "pending":
                pending += now - last_poll
            else:
                active += now - last_poll
            last_poll = now
            on_progress("waiting for paper" if state == "pending" else state or "printing")

            if state == "finished":
                return
            if state and (state in ("canceled", "cancelled", "aborted") or "error" in state):
                raise PrinterError(f"The print did not finish: {state}.")
            if active > JOB_TIMEOUT or pending > PENDING_TIMEOUT:
                raise PrinterError(f"The print did not finish in time (last state: {state}).")
            if state == "pending":
                action = on_pending()
                if action == "resume":
                    self._request("resume_printer", {})
                elif action == "cancel":
                    self._request("cancel_job", [job_id])
            time.sleep(POLL_INTERVAL)

    def _job_state(self, job_id: int) -> str | None:
        result = self._request("job_info", [job_id])
        jobs = result if isinstance(result, list) else [result]
        for job in jobs:
            if isinstance(job, dict) and job.get("job_id", job_id) == job_id:
                state = job.get("job_state")
                return state.lower() if isinstance(state, str) else None
        return None

    # -- wire

    def _request(self, method: str, params):
        self._sequence += 1
        request_id = self._sequence
        body = json.dumps(
            {"method": method, "params": params, "id": request_id}, separators=(",", ":")
        )
        self._log(f"> {body}")
        self._send(protocol.json_frame(self._key, body.encode(), request_id))
        deadline = time.monotonic() + REPLY_TIMEOUT
        while True:
            while self._messages:
                message = self._messages.popleft()
                self._raise_if_error_event(message)
                if message.get("id") != request_id or "method" in message:
                    continue
                if message.get("error") is not None:
                    error = message["error"]
                    code = error.get("code") if isinstance(error, dict) else error
                    raise PrinterError(f"The printer refused {method}: {describe_error(code)}")
                return message.get("result")
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise ReplyTimeout(f"The printer did not answer {method}.")
            self._receive(remaining)

    def _send(self, data: bytes) -> None:
        self._sock.settimeout(WRITE_TIMEOUT)
        try:
            self._sock.sendall(data)
        except OSError as error:
            raise PrinterError(f"Lost the connection while sending: {error}") from error

    def _receive(self, timeout: float) -> None:
        self._sock.settimeout(timeout)
        try:
            data = self._sock.recv(4096)
        except (TimeoutError, BlockingIOError):
            return
        except OSError as error:
            raise PrinterError(f"Lost the connection: {error}") from error
        if not data:
            raise PrinterError("The printer closed the connection.")
        for frame in self._reader.push(data):
            message = self._decode(frame)
            self._log(f"< {json.dumps(message) if message else 'unreadable frame: ' + repr(frame)}")
            if message:
                self._messages.append(message)

    def _decode(self, frame: protocol.Frame) -> dict | None:
        # The 1S sends refusals in plain text, and some mid-print events in plain text while
        # labelling them as encrypted, so both readings are tried.
        bodies = [frame.body]
        if frame.encryption == protocol.ENC_RC4:
            bodies.insert(0, protocol.rc4(self._key, frame.body))
        for body in bodies:
            try:
                message = json.loads(body.rstrip(b"\0"))
            except ValueError:
                continue
            if isinstance(message, dict):
                return message
        return None

    def _raise_reported_error(self) -> None:
        self._receive(0)
        while self._messages:
            self._raise_if_error_event(self._messages.popleft())

    @staticmethod
    def _raise_if_error_event(message: dict) -> None:
        if message.get("method") == "event.rpt_err":
            params = message.get("params")
            code = params.get("code") if isinstance(params, dict) else params
            raise PrinterError(f"The printer reported: {describe_error(code)}")
