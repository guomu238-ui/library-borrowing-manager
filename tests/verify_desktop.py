"""Windows desktop integration checks. Uses isolated data; never reads the UI DOM.

Run with Python 3: python tests/verify_desktop.py
Native WebView2 lifecycle is observed through host events; business checks use API.
"""
import hashlib
import json
import os
from pathlib import Path
import socket
import struct
import subprocess
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
EXE = ROOT / "图书借阅管理.exe"
FORMAL = ROOT / "build/data/library.txt"
TEST_ROOT = ROOT / "build/_desktop_verify"


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest() if path.exists() else None


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def events(log):
    return log.read_text(encoding="utf-8").splitlines() if log.exists() else []


def wait_event(process, log, event, timeout=30):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if any(line.endswith(" " + event) for line in events(log)):
            return
        if process.poll() is not None:
            raise AssertionError(f"Desktop exited {process.returncode} before {event}: {events(log)}")
        time.sleep(0.05)
    raise AssertionError(f"Timed out waiting for {event}: {events(log)}")


def api(port, route, fields=None, generation=None):
    origin = f"http://127.0.0.1:{port}"
    headers = {}
    body = None
    if fields is not None:
        body = urllib.parse.urlencode(fields).encode("utf-8")
        headers = {"Origin": origin, "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
                   "X-Library-Write": "1", "X-Library-Data-Generation": generation}
    request = urllib.request.Request(origin + route, data=body, headers=headers)
    with urllib.request.urlopen(request, timeout=5) as response:
        return response.status, json.load(response)


def start(data, port, profile, log, close_ms=5000, ui=None):
    args = [str(EXE), "--data", str(data), "--port", str(port), "--profile", str(profile),
            "--log", str(log), "--auto-close-ms", str(close_ms), "--hidden-window", "--smoke-test"]
    if ui:
        args += ["--ui-root", str(ui)]
    return subprocess.Popen(args, cwd=ROOT, creationflags=subprocess.CREATE_NO_WINDOW,
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def port_closed(port):
    with socket.socket() as sock:
        sock.settimeout(0.3)
        return sock.connect_ex(("127.0.0.1", port)) != 0


def main():
    assert os.name == "nt", "Desktop integration checks require Windows"
    assert EXE.exists(), "Run build-desktop.cmd first"
    TEST_ROOT.mkdir(parents=True, exist_ok=True)
    work = Path(tempfile.mkdtemp(prefix="run-", dir=TEST_ROOT))
    formal_before = digest(FORMAL)
    results = []
    children = []
    try:
        binary = EXE.read_bytes()
        pe_offset = struct.unpack_from("<I", binary, 0x3C)[0]
        assert struct.unpack_from("<H", binary, pe_offset + 24 + 68)[0] == 2, "Not a Windows GUI executable"
        results.append("PE subsystem is Windows GUI, no console entry")

        data = work / "data/library.txt"
        data.parent.mkdir()
        data.write_text('library-data 9\ncategories 1\n1 "未分类"\nbooks 0\ncopies 0\nreaders 0\nloans 0\npayments 0\nend\n', encoding="utf-8")
        port = free_port()
        log = work / "first.log"
        proc = start(data, port, work / "profile", log)
        children.append(proc)
        wait_event(proc, log, "navigation_completed")
        _, health = api(port, "/api/health")
        generation = health["generation"]
        results.append("Native window, embedded server and WebView2 navigation completed")

        duplicate_log = work / "duplicate.log"
        duplicate = start(data, free_port(), work / "profile-duplicate", duplicate_log)
        children.append(duplicate)
        assert duplicate.wait(timeout=10) == 2
        assert any(line.endswith(" duplicate_instance") for line in events(duplicate_log))
        assert proc.poll() is None
        results.append("Second desktop using same data rejected; original remains running")

        code, book = api(port, "/api/books", {"title": "桌面验证书", "author": "验证作者", "isbn": "DESKTOP-ONLY", "categoryId": "1"}, generation)
        assert code == 201
        book_id = book["bookId"]
        _, copy = api(port, f"/api/books/{book_id}/copies", {"receivedOn": "", "location": "桌面验证架"}, generation)
        _, reader = api(port, "/api/readers", {"name": "桌面验证读者", "phone": "13800001111", "email": ""}, generation)
        _, loan = api(port, "/api/loans", {"readerId": str(reader["readerId"]), "copyId": str(copy["copyId"]), "expectedAsOf": health["localDate"]}, generation)
        loan_id = loan["loanId"]
        persisted = digest(data)
        assert proc.wait(timeout=20) == 0
        assert port_closed(port)
        assert any(line.endswith(" backend_stopped") for line in events(log))
        assert any(line.endswith(" exit") for line in events(log))
        results.append("Business writes persisted; normal native shutdown drained server and released port")

        second_log = work / "restart.log"
        second = start(data, port, work / "profile", second_log, 1500)
        children.append(second)
        wait_event(second, second_log, "navigation_completed")
        _, health2 = api(port, "/api/health")
        assert health2["generation"] != generation
        _, detail = api(port, f"/api/loans/{loan_id}")
        assert detail["loan"]["readerId"] == reader["readerId"]
        assert detail["loan"]["copyId"] == copy["copyId"]
        assert digest(data) == persisted
        assert second.wait(timeout=15) == 0
        assert port_closed(port)
        results.append("Restart preserved reader/copy/loan, renewed generation and left data unchanged")

        with socket.socket() as occupied:
            occupied.bind(("127.0.0.1", 0))
            occupied.listen()
            blocked_port = occupied.getsockname()[1]
            blocked_log = work / "occupied.log"
            blocked = start(data, blocked_port, work / "profile-blocked", blocked_log)
            children.append(blocked)
            assert blocked.wait(timeout=15) == 1
            assert not any("webview_controller_ready" in line for line in events(blocked_log))
        results.append("Occupied port fails safely before creating WebView; no existing service reused")

        bad_ui = work / "missing-ui"
        bad_ui.mkdir()
        missing = start(data, free_port(), work / "profile-missing", work / "missing.log", ui=bad_ui)
        children.append(missing)
        assert missing.wait(timeout=10) == 1
        results.append("Missing UI resources fail without changing data")

        drain_port = free_port()
        drain_log = work / "drain.log"
        drain = start(data, drain_port, work / "profile", drain_log, 1000)
        children.append(drain)
        wait_event(drain, drain_log, "navigation_completed")
        with socket.create_connection(("127.0.0.1", drain_port), timeout=3) as pending:
            # Keep a test-owned request body incomplete while native close starts.
            # Closing the request releases the handler, after which the host may exit.
            pending.sendall((f"POST /api/readers HTTP/1.1\r\nHost: 127.0.0.1:{drain_port}\r\n"
                             "Content-Length: 10000\r\nConnection: close\r\n\r\nx").encode())
            wait_event(drain, drain_log, "close_requested", timeout=10)
            time.sleep(0.2)
            assert drain.poll() is None, "Host exited before its pending HTTP handler completed"
        assert drain.wait(timeout=15) == 0
        assert port_closed(drain_port)
        assert digest(data) == persisted
        results.append("Native shutdown waits for an in-flight handler without forced termination")
        assert digest(data) == persisted
        assert digest(FORMAL) == formal_before
        results.append("Formal project data unchanged")
        (work / "results.json").write_text(json.dumps({"passed": results, "formalSha256": formal_before}, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"DESKTOP INTEGRATION PASSED: {len(results)} scenarios; evidence: {work}")
    finally:
        for child in children:
            if child.poll() is None:
                child.terminate()  # Only test-owned process, failure cleanup.
                child.wait(timeout=10)


if __name__ == "__main__":
    main()
