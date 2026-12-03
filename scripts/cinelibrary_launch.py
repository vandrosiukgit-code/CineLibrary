"""Windows lifecycle commands for the local CineLibrary development servers."""

import argparse
from contextlib import contextmanager
import ctypes as ct
from ctypes import wintypes as wt
from http.client import HTTPException
import json
import msvcrt
import os
from pathlib import Path
import shutil
import signal
import socket
import subprocess
import sys
import time
from urllib.request import ProxyHandler, build_opener
from uuid import uuid4


ROOT = Path(__file__).resolve().parents[1]
PROJECT_PYTHON = ROOT / ".venv" / "Scripts" / "python.exe"
RUNTIME = ROOT / "logs" / "local-launch"
PORTS = {"backend": 8000, "frontend": 5173}
API = "http://127.0.0.1:8000/api/health"
UI = "http://localhost:5173"
HTTP = build_opener(ProxyHandler({}))

kernel = ct.WinDLL("kernel32", use_last_error=True)
ip_helper = ct.WinDLL("iphlpapi")


class BasicJobLimits(ct.Structure):
    _fields_ = [
        ("process_time", ct.c_int64), ("job_time", ct.c_int64),
        ("flags", wt.DWORD), ("min_working_set", ct.c_size_t),
        ("max_working_set", ct.c_size_t), ("active_processes", wt.DWORD),
        ("affinity", ct.c_size_t), ("priority", wt.DWORD),
        ("scheduling_class", wt.DWORD),
    ]


class ExtendedJobLimits(ct.Structure):
    _fields_ = [
        ("basic", BasicJobLimits), ("io_counters", ct.c_uint64 * 6),
        ("process_memory", ct.c_size_t), ("job_memory", ct.c_size_t),
        ("peak_process_memory", ct.c_size_t), ("peak_job_memory", ct.c_size_t),
    ]


kernel.CreateJobObjectW.argtypes = [wt.LPVOID, wt.LPCWSTR]
kernel.CreateJobObjectW.restype = wt.HANDLE
kernel.OpenJobObjectW.argtypes = [wt.DWORD, wt.BOOL, wt.LPCWSTR]
kernel.OpenJobObjectW.restype = wt.HANDLE
kernel.GetCurrentProcess.restype = wt.HANDLE
kernel.OpenProcess.argtypes = [wt.DWORD, wt.BOOL, wt.DWORD]
kernel.OpenProcess.restype = wt.HANDLE
kernel.GetProcessTimes.argtypes = [wt.HANDLE] + [ct.POINTER(wt.FILETIME)] * 4
kernel.WaitForSingleObject.argtypes = [wt.HANDLE, wt.DWORD]
kernel.CloseHandle.argtypes = [wt.HANDLE]
kernel.IsProcessInJob.argtypes = [wt.HANDLE, wt.HANDLE, ct.POINTER(wt.BOOL)]
kernel.SetInformationJobObject.argtypes = [wt.HANDLE, ct.c_int, wt.LPVOID, wt.DWORD]
kernel.AssignProcessToJobObject.argtypes = [wt.HANDLE, wt.HANDLE]
kernel.TerminateJobObject.argtypes = [wt.HANDLE, wt.UINT]
kernel.GetConsoleProcessList.argtypes = [ct.POINTER(wt.DWORD), wt.DWORD]
kernel.GetConsoleProcessList.restype = wt.DWORD
kernel.GenerateConsoleCtrlEvent.argtypes = [wt.DWORD, wt.DWORD]
ip_helper.GetExtendedTcpTable.argtypes = [
    wt.LPVOID, ct.POINTER(wt.DWORD), wt.BOOL, wt.ULONG, ct.c_int, wt.ULONG,
]


def job_name(token):
    return f"Local\\CineLibrary-{token}"


def own_process_tree(token):
    job = kernel.CreateJobObjectW(None, job_name(token))
    if not job:
        raise ct.WinError(ct.get_last_error())
    limits = ExtendedJobLimits()
    limits.basic.flags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    configured = kernel.SetInformationJobObject(job, 9, ct.byref(limits), ct.sizeof(limits))
    if not configured or not kernel.AssignProcessToJobObject(job, kernel.GetCurrentProcess()):
        error = ct.get_last_error()
        kernel.CloseHandle(job)
        raise ct.WinError(error)
    # Keep the handle open until supervisor exit so Windows reaps any remaining children.


def created_at(pid):
    process = kernel.OpenProcess(0x1000 | 0x100000, False, pid)
    if not process:
        return None
    try:
        times = [wt.FILETIME() for _ in range(4)]
        if kernel.WaitForSingleObject(process, 0) != 258:
            return None
        if not kernel.GetProcessTimes(process, *map(ct.byref, times)):
            return None
        return (times[0].dwHighDateTime << 32) | times[0].dwLowDateTime
    finally:
        kernel.CloseHandle(process)


def port_listeners():
    listeners = {port: set() for port in PORTS.values()}
    # TCP_TABLE_OWNER_PID_LISTENER, with IPv4 and IPv6 row layouts.
    for family, row_size, port_index in [(2, 6, 2), (23, 14, 5)]:
        size = wt.DWORD()
        table = None
        result = 122  # ERROR_INSUFFICIENT_BUFFER
        for _ in range(4):
            result = ip_helper.GetExtendedTcpTable(table, ct.byref(size), False, family, 3, 0)
            if result != 122:
                break
            table = ct.create_string_buffer(size.value)
        if result:
            raise ct.WinError(result)
        rows = ct.cast(table, ct.POINTER(wt.DWORD))
        for index in range(rows[0]):
            offset = 1 + index * row_size
            port = socket.ntohs(rows[offset + port_index] & 0xFFFF)
            if port in listeners:
                listeners[port].add(rows[offset + row_size - 1])
    return listeners


def owns_processes(state, pids):
    if not state or not pids:
        return False
    job = kernel.OpenJobObjectW(0x4, False, job_name(state["token"]))  # JOB_OBJECT_QUERY
    if not job:
        return False
    try:
        for pid in pids:
            process = kernel.OpenProcess(0x1000, False, pid)
            if not process:
                return False
            try:
                member = wt.BOOL()
                if not kernel.IsProcessInJob(process, job, ct.byref(member)) or not member.value:
                    return False
            finally:
                kernel.CloseHandle(process)
        return True
    finally:
        kernel.CloseHandle(job)


def state_path(service):
    return RUNTIME / f"{service}.json"


def read_state(service):
    path = state_path(service)
    try:
        state = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return None
    except ValueError as error:
        raise RuntimeError(f"Invalid service state: {path}") from error
    if (not isinstance(state, dict) or state.get("root") != str(ROOT)
            or type(state.get("pid")) is not int or not 0 < state["pid"] <= 0xFFFFFFFF
            or type(state.get("created")) is not int or state["created"] <= 0
            or type(state.get("lan")) is not bool or not isinstance(state.get("token"), str)
            or len(state["token"]) != 32 or any(char not in "0123456789abcdef" for char in state["token"])):
        raise RuntimeError(f"Invalid service state: {path}")
    return state


def is_running(state):
    return bool(state and created_at(state["pid"]) == state["created"])


def stop_path(service):
    return RUNTIME / f"{service}.stop"


def stop_requested(service, token):
    try:
        return stop_path(service).read_text(encoding="ascii") == token
    except FileNotFoundError:
        return False


def interrupt_console(state):
    pids = (wt.DWORD * 64)()
    count = kernel.GetConsoleProcessList(pids, len(pids))
    if not 0 < count <= len(pids) or not owns_processes(state, pids[:count]):
        raise OSError("Could not confirm exclusive use of the service console")
    if not kernel.GenerateConsoleCtrlEvent(0, 0):  # CTRL_C_EVENT for this console
        raise ct.WinError(ct.get_last_error())


def serve_backend(token):
    import uvicorn
    from uvicorn._subprocess import get_subprocess
    from uvicorn.supervisors import ChangeReload

    state = read_state("backend")
    if not state or state["token"] != token or not owns_processes(state, [os.getpid()]):
        raise RuntimeError("Backend is outside its managed process tree")

    class ConsoleReload(ChangeReload):
        def restart(self):
            # Uvicorn targets Ctrl+C at a child PID on Windows. A hidden console
            # needs the event broadcast to its verified group of processes.
            self.is_restarting = True
            interrupt_console(state)
            self.process.join(timeout=6)
            if self.process.is_alive():
                raise RuntimeError("Backend worker did not exit for reload")
            self.process = get_subprocess(config=self.config, target=self.target, sockets=self.sockets)
            self.process.start()

    sys.path.insert(0, str(ROOT / "backend"))
    config = uvicorn.Config("app.main:app", host="127.0.0.1", port=PORTS["backend"],
                            reload=True, access_log=False)
    server = uvicorn.Server(config)
    with config.bind_socket() as listener:
        ConsoleReload(config, target=server.run, sockets=[listener]).run()
    return 0


def supervise(service, token, lan):
    # Wait for the controller to publish ownership before starting any server.
    deadline = time.monotonic() + 8
    while time.monotonic() < deadline:
        state = read_state(service)
        if state and state["token"] == token and state["pid"] == os.getpid() and is_running(state):
            break
        time.sleep(0.1)
    else:
        raise RuntimeError("Launch ownership was not published")
    if stop_requested(service, token):
        return 0

    own_process_tree(token)
    # The hidden console belongs to this service. Its children receive Ctrl+C together.
    signal.signal(signal.SIGINT, lambda _signum, _frame: None)
    if service == "backend":
        command = [str(PROJECT_PYTHON), "-B", str(Path(__file__).resolve()), "serve-backend", "backend", token]
    else:
        host = "0.0.0.0" if lan else "localhost"
        command = ["cmd.exe", "/d", "/c", "npm.cmd", "run", "dev", "--", "--host", host,
                   "--port", str(PORTS[service]), "--strictPort"]
    child = subprocess.Popen(command, cwd=ROOT / service)
    while child.poll() is None:
        if stop_requested(service, token):
            try:
                interrupt_console(state)
                child.wait(timeout=6)
            except (OSError, subprocess.TimeoutExpired):
                print("Graceful stop failed; Windows will close the remaining process tree.", flush=True)
            return 0
        time.sleep(0.2)
    return child.returncode


@contextmanager
def command_lock():
    RUNTIME.mkdir(parents=True, exist_ok=True)
    with (RUNTIME / "command.lock").open("a+b") as lock:
        deadline = time.monotonic() + 50
        while True:
            try:
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
                break
            except OSError:
                if time.monotonic() >= deadline:
                    raise RuntimeError("Another CineLibrary command is still running") from None
                time.sleep(0.2)
        try:
            yield
        finally:
            msvcrt.locking(lock.fileno(), msvcrt.LK_UNLCK, 1)


def http_ready(url, health=False):
    try:
        with HTTP.open(url, timeout=1) as response:
            if response.status != 200:
                return False
            if not health:
                return True
            data = json.load(response)
            return isinstance(data, dict) and data.get("status") == "healthy"
    except (OSError, HTTPException, ValueError):
        return False


def ready(service, state, pids):
    if not is_running(state) or not owns_processes(state, pids):
        return False
    if service == "backend":
        return http_ready(API, health=True)
    url = "http://127.0.0.1:5173" if state["lan"] else UI
    return http_ready(url) and http_ready(f"{url}/api/health", health=True)


def launch(service, lan):
    log = RUNTIME / f"{service}.log"
    if log.exists():
        log.replace(RUNTIME / f"{service}.previous.log")
    token = uuid4().hex
    # Start the stdlib-only supervisor directly so its recorded PID is not a venv redirector.
    command = [sys._base_executable, "-B", str(Path(__file__).resolve()), "supervise", service, token]
    if lan:
        command.append("--lan")
    startup = subprocess.STARTUPINFO()
    startup.dwFlags = subprocess.STARTF_USESHOWWINDOW
    startup.wShowWindow = subprocess.SW_HIDE
    env = {**os.environ, "PYTHONUNBUFFERED": "1"}
    with log.open("wb") as output:
        child = subprocess.Popen(command, cwd=ROOT, env=env, stdin=subprocess.DEVNULL,
                                 stdout=output, stderr=subprocess.STDOUT, startupinfo=startup,
                                 creationflags=subprocess.CREATE_NEW_CONSOLE)
    born = created_at(child.pid)
    if born is None:
        raise RuntimeError(f"{service} supervisor failed to start; see {log}")
    state = {"pid": child.pid, "created": born, "token": token, "lan": lan, "root": str(ROOT)}
    pending = state_path(service).with_suffix(".tmp")
    pending.write_text(json.dumps(state), encoding="utf-8")
    pending.replace(state_path(service))
    return state


def wait_ready(service, state):
    deadline = time.monotonic() + 25
    while is_running(state) and time.monotonic() < deadline:
        pids = port_listeners()[PORTS[service]]
        if pids and not owns_processes(state, pids):
            raise RuntimeError(f"Port {PORTS[service]} has an unmanaged listener")
        if ready(service, state, pids):
            return
        time.sleep(0.25)
    raise RuntimeError(f"{service} did not become ready; see {RUNTIME / (service + '.log')}")


def stop_service(service, state):
    if not is_running(state):
        return
    stop_path(service).write_text(state["token"], encoding="ascii")
    deadline = time.monotonic() + 8
    while is_running(state) and time.monotonic() < deadline:
        time.sleep(0.2)
    if not is_running(state):
        return
    job = kernel.OpenJobObjectW(0x8, False, job_name(state["token"]))  # JOB_OBJECT_TERMINATE
    if not job:
        raise RuntimeError(f"Could not confirm the process tree for {service}; see {RUNTIME}")
    try:
        print(f"{service}: graceful stop timed out; stopping the managed process tree")
        if not kernel.TerminateJobObject(job, 1):
            raise ct.WinError(ct.get_last_error())
    finally:
        kernel.CloseHandle(job)
    deadline = time.monotonic() + 3
    while is_running(state) and time.monotonic() < deadline:
        time.sleep(0.1)
    if is_running(state):
        raise RuntimeError(f"{service} is still stopping; see {RUNTIME}")


def print_status(require_ready=False):
    listeners = port_listeners()
    results = []
    frontend_url = UI
    for service, port in PORTS.items():
        state = read_state(service)
        pids = listeners[port]
        running = is_running(state)
        if pids and not owns_processes(state, pids):
            result = "UNMANAGED PORT"
        elif ready(service, state, pids):
            result = "READY"
        elif running or pids:
            result = "NOT READY"
        else:
            result = "STOPPED"
        results.append(result)
        print(f"{service.capitalize():8} {result:15} port {port}")
        if service == "frontend" and result == "READY" and state["lan"]:
            frontend_url = f"http://127.0.0.1:{port}"
            try:
                addresses = socket.gethostbyname_ex(socket.gethostname())[2]
            except OSError:
                addresses = []
            for address in sorted({address for address in addresses if not address.startswith("127.")}):
                print(f"LAN      http://{address}:{port}")
    if results[1] == "READY":
        print(f"Local    {frontend_url}")
    print(f"Logs     {RUNTIME}")
    if results == ["READY", "READY"]:
        return 0, frontend_url
    return (0 if not require_ready and results == ["STOPPED", "STOPPED"] else 1), frontend_url


def start(lan):
    states = {service: read_state(service) for service in PORTS}
    listeners = port_listeners()
    for service, port in PORTS.items():
        pids = listeners[port]
        if pids and not owns_processes(states[service], pids):
            raise RuntimeError(f"Port {port} is occupied by an unmanaged process (PID {', '.join(map(str, sorted(pids)))})")
    if is_running(states["frontend"]) and lan and not states["frontend"]["lan"]:
        raise RuntimeError("Frontend is already running on loopback. Use Restart-CineLibrary.ps1 -Lan")
    if not is_running(states["backend"]):
        if not (ROOT / "backend" / "app" / "main.py").is_file():
            raise RuntimeError("Backend entry point is missing")
    if not is_running(states["frontend"]):
        if not shutil.which("npm.cmd") or not (ROOT / "frontend" / "node_modules" / "vite").is_dir():
            raise RuntimeError("npm.cmd or the existing frontend dependencies are missing")
        if not (ROOT / "frontend" / "package.json").is_file():
            raise RuntimeError("frontend/package.json is missing")
    started = {}
    try:
        for service, state in states.items():
            if not is_running(state):
                state = started[service] = launch(service, lan if service == "frontend" else False)
            wait_ready(service, state)
    except (Exception, KeyboardInterrupt):
        for service, state in reversed(list(started.items())):
            try:
                stop_service(service, state)
            except (OSError, RuntimeError) as error:
                print(f"Rollback for {service}: {error}", file=sys.stderr)
        raise


def stop():
    states = {service: read_state(service) for service in PORTS}
    if is_running(states["backend"]):
        print("Stopping backend may interrupt a running import, recommendation or media sync.", flush=True)
    for service in reversed(PORTS):
        stop_service(service, states[service])
    listeners = port_listeners()
    for service, port in PORTS.items():
        if owns_processes(states[service], listeners[port]):
            raise RuntimeError(f"{service} still owns port {port}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("start", "stop", "restart", "status", "supervise", "serve-backend"))
    parser.add_argument("service", nargs="?", choices=PORTS)
    parser.add_argument("token", nargs="?")
    parser.add_argument("--no-browser", action="store_true")
    parser.add_argument("--lan", action="store_true")
    args = parser.parse_args()
    if args.action == "supervise":
        return supervise(args.service, args.token, args.lan)
    if args.action == "serve-backend":
        return serve_backend(args.token)
    with command_lock():
        if args.action in ("stop", "restart"):
            stop()
        if args.action in ("start", "restart"):
            start(args.lan)
        starting = args.action in ("start", "restart")
        result, frontend_url = print_status(require_ready=starting)
    if result == 0 and starting and not args.no_browser:
        os.startfile(frontend_url)
    return result


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, RuntimeError) as error:
        print(f"CineLibrary: {error}", file=sys.stderr)
        sys.exit(1)
