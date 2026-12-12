"""Relay a login shell through a POSIX PTY until the monitor closes stdin."""

import base64
import errno
import fcntl
import json
import os
import pty
import select
import signal
import struct
import subprocess
import sys
import termios
import time


def report(**message):
    print(json.dumps(message), flush=True)


def resize(master, rows, cols):
    fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))


def shell_cwd(pid):
    try:
        if sys.platform.startswith("linux"):
            return os.readlink(f"/proc/{pid}/cwd")
        result = subprocess.run(
            ["/usr/sbin/lsof", "-w", "-a", "-p", str(pid), "-d", "cwd", "-Fn"],
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, timeout=1,
        )
        return next((line[1:] for line in result.stdout.splitlines() if line.startswith("n")), None)
    except (OSError, subprocess.TimeoutExpired):
        return None


def reap_shell(pid):
    # Interactive shells give jobs their own process groups. Include the whole
    # terminal session, plus descendants that have changed their session ID.
    jobs = {pid}
    try:
        output = subprocess.check_output(["/bin/ps", "-ax", "-o", "pid=,ppid="], text=True, timeout=2)
        processes = [tuple(map(int, line.split())) for line in output.splitlines()]
        for child, _ in processes:
            try:
                if os.getsid(child) == pid:
                    jobs.add(child)
            except (ProcessLookupError, PermissionError):
                pass
        while True:
            descendants = {child for child, parent in processes if parent in jobs}
            if descendants <= jobs:
                break
            jobs.update(descendants)
    finally:
        for child in jobs:
            try:
                os.kill(child, signal.SIGKILL)
            except (ProcessLookupError, PermissionError):
                pass
        try:
            os.waitpid(pid, 0)
        except ChildProcessError:
            pass


def relay(pid, master, rows, cols):
    os.set_blocking(master, False)
    resize(master, rows, cols)
    cwd = os.getcwd()
    report(cwd=cwd)
    buffer = b""
    pending = bytearray()
    check_cwd_at = None
    while True:
        readable, writable, _ = select.select([0, master], [master] if pending else [], [], 0.4)
        if 0 in readable:
            data = os.read(0, 65536)
            if not data:
                break
            *commands, buffer = (buffer + data).split(b"\n")
            for command in commands:
                message = json.loads(command)
                if "input" in message:
                    pending.extend(message["input"].encode("utf-8", errors="replace"))
                    if check_cwd_at is None:
                        check_cwd_at = time.monotonic() + 0.4
                else:
                    resize(master, message["rows"], message["cols"])
        if master in writable:
            try:
                del pending[:os.write(master, pending)]
            except BlockingIOError:
                pass
        if master in readable:
            try:
                data = os.read(master, 65536)
            except OSError as error:
                if error.errno == errno.EIO:
                    break
                raise
            if not data:
                break
            report(output=base64.b64encode(data).decode("ascii"))
            if check_cwd_at is None:
                check_cwd_at = time.monotonic() + 0.4
        if check_cwd_at is not None and time.monotonic() >= check_cwd_at:
            check_cwd_at = None
            current = shell_cwd(pid)
            if current and current != cwd:
                cwd = current
                report(cwd=cwd)
        if os.waitpid(pid, os.WNOHANG)[0]:
            break


shell = sys.argv[1]
pid, master = pty.fork()
if pid == 0:
    os.execv(shell, [shell, "-l"])
try:
    signal.signal(signal.SIGTERM, lambda _signum, _frame: sys.exit(0))
    relay(pid, master, int(sys.argv[2]), int(sys.argv[3]))
finally:
    reap_shell(pid)
    os.close(master)
