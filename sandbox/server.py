"""Runs code for the assistant. This container has no internet access and no secrets.

Every person has their own folder in SPACES. Its name is a secret and the list of names cannot be read, so a program
only knows the folder of who it works for, which it sees as /workspace.
"""
import base64
import ctypes
import io
import json
import os
import re
import select
import shutil
import signal
import socket
import stat
import struct
import subprocess
import tempfile
import threading
import time
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

SPACES = os.path.realpath(os.environ.get("SPACES_DIR", "/spaces"))
# In the image /workspace is a link to this place, which points to the folder of the program that is running.
CURRENT = os.environ.get("CURRENT_LINK", "/run/assistant/current")
WORKSPACE = "/workspace"
TIMEOUT = 120
MAX_OUTPUT = 100_000
# The workspace shares its disk with the rest of the assistant, so a program may not fill it.
MIN_FREE = 500 * 1024 * 1024
MIN_FILES = 20_000


class Turns:
    """One program at a time, so cleaning up after one cannot hit another. Of those who wait, the folder that went longest ago goes first, so nobody can keep the others waiting by starting many."""
    def __init__(self):
        self.change = threading.Condition()
        self.busy = False
        self.waiting = []
        self.went = {}

    def acquire(self, folder, connection):
        """False when whoever asked hung up."""
        me = (object(), folder)
        with self.change:
            self.waiting.append(me)
            try:
                while self.busy or min(self.waiting, key=lambda other: self.went.get(other[1], 0)) is not me:
                    self.change.wait(0.5)
                    if gone(connection):
                        return False
            finally:  # whatever happens, nobody may wait for one that will never go
                self.waiting.remove(me)
                self.change.notify_all()
            self.busy = True
            self.went[folder] = time.monotonic()
        return True

    def release(self):
        with self.change:
            self.busy = False
            self.change.notify_all()


turn = Turns()
# Files in the workspace can be imported, but a file called "calendar.py" may not take the place of a part of Python.
START = "import sys; sys.path[:] = [p for p in sys.path if p] + ['']; exec(compile(sys.argv.pop(1), '<string>', 'exec'))"
COMMANDS = {"python": ["python3", "-c", START], "bash": ["bash", "-c"]}


def kill_leftovers():
    """Stops everything the code started, also what moved to its own session. The kernel does this in one go, so a program cannot get ahead of it by starting copies of itself."""
    try:
        os.kill(-1, signal.SIGKILL)  # everyone but this server itself
    except ProcessLookupError:
        pass


copies = set()  # of this process, that read a file for someone
starting = threading.Lock()


def bury():
    """This is the first process of the container, so what a program leaves behind when it ends becomes a child of this one. It counts as a process until someone asks how it ended."""
    with starting:
        for name in filter(str.isdigit, os.listdir("/proc")):
            try:
                with open(f"/proc/{name}/stat") as file:
                    state, parent = file.read().rpartition(")")[2].split()[:2]
                if state == "Z" and int(parent) == os.getpid() and int(name) not in copies:
                    os.waitpid(int(name), os.WNOHANG)
            except OSError:
                pass  # gone already


LIBC = ctypes.CDLL(None, use_errno=True)
# What Landlock calls the ways to use a file: run, write, read, list, delete, make, move, cut off.
READ, WRITE = 0b1101, 0b0111_1111_1111_0010


def fence(folder):
    """Rules of the kernel for one program: it can write in its own folder and the places that are emptied, and only read the rest. It cannot get at anything else in SPACES, also not when it knows a name. None on a kernel from before 2022, where only the secret names keep folders apart."""
    version = LIBC.syscall(444, None, 0, 1)
    if version < 2:
        return None
    known = READ | WRITE & (0x3FFF if version < 3 else 0x7FFF)
    rules = LIBC.syscall(444, struct.pack("Q", known), 8, 0)
    if rules < 0:
        raise OSError(ctypes.get_errno(), "Landlock")
    try:
        top = "/" + SPACES.split("/")[1]
        allowed = {entry.path: READ for entry in os.scandir("/") if entry.is_dir() and entry.path != top}
        allowed[os.path.dirname(CURRENT)] = READ
        for place in ("/tmp", "/dev", "/proc", folder):
            allowed[place] = known
        for place, how in allowed.items():
            handle = os.open(place, os.O_PATH | os.O_DIRECTORY)
            try:
                if LIBC.syscall(445, rules, 1, struct.pack("=Qi", how, handle), 0):
                    raise OSError(ctypes.get_errno(), "Landlock", place)
            finally:
                os.close(handle)
    except BaseException:
        os.close(rules)
        raise
    return rules


def stay_inside(rules):
    """Runs in the new process, right before the program starts."""
    if LIBC.prctl(38, 1, 0, 0, 0) or LIBC.syscall(446, rules, 0):  # PR_SET_NO_NEW_PRIVS
        os._exit(1)


def remove(path):
    """Deletes a folder, also when a program took away the rights on what is in it."""
    os.chmod(path, 0o700)
    for _, folders, _, here in os.fwalk(path, onerror=lambda error: None):
        for name in folders:
            if not stat.S_ISLNK(os.stat(name, dir_fd=here, follow_symlinks=False).st_mode):
                os.chmod(name, 0o700, dir_fd=here)
    shutil.rmtree(path)


def clean_up():
    """Empties the places for passing files and memory, so that nothing a program left there reaches a program of someone else."""
    left = False
    for kind, control in (("shm", LIBC.shmctl), ("msg", LIBC.msgctl), ("sem", lambda number, action, _: LIBC.semctl(number, 0, action))):
        try:
            with open(f"/proc/sysvipc/{kind}") as file:
                for line in file.readlines()[1:]:
                    control(int(line.split()[1]), 0, None)  # IPC_RMID
        except OSError:
            pass  # this kernel does not have them
    for place in ("/tmp", "/dev/shm", "/dev/mqueue", os.path.dirname(CURRENT)):
        try:
            entries = list(os.scandir(place))
        except OSError:
            continue
        for entry in entries:
            try:
                if entry.is_dir(follow_symlinks=False):
                    if entry.stat(follow_symlinks=False).st_uid == os.getuid():
                        remove(entry.path)
                else:
                    os.unlink(entry.path)
            except FileNotFoundError:
                pass
            except (OSError, RecursionError) as error:
                left = True
                print("Could not clear away what a program left:", type(error).__name__, flush=True)
    if left and os.getppid() <= 1:
        # Nothing may stay for the next person. These places are in memory, so a new start of the container empties them.
        os._exit(1)


def keep_private():
    """Other programs of the same user can no longer look into this process, where the names of folders pass by. What is started with fork keeps it."""
    LIBC.prctl(4, 0, 0, 0, 0)  # PR_SET_DUMPABLE


def preview(name, content):
    """Reads an Office file next to a program that may be running, so that people do not wait for it. Cleaning up after a program can hit this too, and then it starts over.

    The program can be of someone else. So the file never touches the disk here, and it is read in a copy of this process instead of a new one, because nobody can look into a copy."""
    for _ in range(5):
        with tempfile.TemporaryFile() as out:
            with starting:
                process = os.fork()
                if process:
                    copies.add(process)
            if not process:
                try:
                    import preview as reader

                    result = reader.read(name, io.BytesIO(content))
                    with os.fdopen(os.dup(out.fileno()), "wb") as file:
                        file.write(json.dumps(result).encode())
                    os._exit(0)
                except BaseException:  # noqa: BLE001 - a copy may never go on as if it were the server
                    traceback.print_exc()
                    os._exit(1)
            end, status = time.monotonic() + 30, None
            try:
                while status is None:
                    found, code = os.waitpid(process, os.WNOHANG)
                    if found:
                        status = code
                    elif time.monotonic() > end:
                        os.kill(process, signal.SIGKILL)
                        os.waitpid(process, 0)
                        return {"exitCode": 124, "output": ""}
                    else:
                        time.sleep(0.02)
            finally:
                copies.discard(process)
            exit_code = os.waitstatus_to_exitcode(status)
            if exit_code == -signal.SIGKILL:
                continue
            out.seek(0)
            return {"exitCode": exit_code, "output": out.read().decode("utf-8", "replace")}
    return {"exitCode": -9, "output": "busy"}


def folder_of(name):
    """The folder of who a program works for."""
    if not re.fullmatch(r"[0-9a-f]{48}", name):
        raise ValueError("no folder")
    return os.path.join(SPACES, name)


def open_folder(folder):
    """Opens the folder of who a program works for, and never what a link in its place leads to."""
    if not os.path.lexists(folder) or not stat.S_ISDIR(os.lstat(folder).st_mode):
        if os.path.lexists(folder):  # left by a program, when this server was stopped halfway
            os.unlink(folder)
        os.mkdir(folder, 0o700)
    os.chmod(folder, os.lstat(folder).st_mode & 0o777 | 0o700)  # an earlier program can have taken away the access to its own folder
    return os.open(folder, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)


def put_back(handle, folder):
    """A program can move its own folder, or put something else in its place. An opened folder still knows where it is."""
    here = os.readlink(f"/proc/self/fd/{handle}")
    if here == folder:
        return
    if os.path.lexists(folder):
        if stat.S_ISDIR(os.lstat(folder).st_mode):
            remove(folder)
        else:
            os.unlink(folder)
    try:
        os.rename(here, folder)
    except OSError:  # the program deleted it, or locked it away
        os.mkdir(folder, 0o700)


def point_to(folder):
    os.makedirs(os.path.dirname(CURRENT), exist_ok=True)
    if os.path.lexists(CURRENT):
        os.unlink(CURRENT)
    os.symlink(folder, CURRENT)


def gone(connection):
    """Whether the assistant hung up, which it does when the user presses stop."""
    try:
        readable, _, _ = select.select([connection], [], [], 0)
        return bool(readable) and connection.recv(1, socket.MSG_PEEK) == b""
    except OSError:  # hung up without a goodbye
        return True


def from_here(connection):
    """Whether a program in this container is asking, instead of the assistant. It could keep a turn for after its own end that way."""
    asker, me = connection.getpeername()[0], connection.getsockname()[0]
    return asker == me or asker.startswith("127.")


def disk_full():
    disk = os.statvfs(SPACES)
    # There is also a most number of files. Some file systems do not have that, and say 0.
    return disk.f_bavail * disk.f_frsize < MIN_FREE or 0 < disk.f_files and disk.f_favail < MIN_FILES


def run(language, code, folder, connection):
    if disk_full():
        return {"exitCode": 1, "output": "There is less than 500 MB of disk space left on the server, so nothing was run. Tell the user to make room."}
    clean_up()
    handle = open_folder(folder)
    try:
        point_to(folder)
        return watch(language, code, folder, connection)
    finally:
        # Also when something went wrong on the way: the next program can be of someone else, and may not start next to this one.
        kill_leftovers()
        bury()
        try:
            put_back(handle, folder)
        finally:
            os.close(handle)
            clean_up()


def watch(language, code, folder, connection):
    """Starts a program, and stops it when it takes too long, fills the disk or is no longer needed."""
    with tempfile.TemporaryFile() as out:
        rules = fence(folder)
        try:
            process = subprocess.Popen(
                [*COMMANDS[language], code], cwd=folder, env={**os.environ, "PWD": WORKSPACE}, stdin=subprocess.DEVNULL, stdout=out, stderr=subprocess.STDOUT,
                preexec_fn=None if rules is None else lambda: stay_inside(rules),
            )
        finally:
            if rules is not None:
                os.close(rules)
        note, end = "", time.monotonic() + TIMEOUT
        try:
            while (exit_code := process.poll()) is None:
                if time.monotonic() > end or gone(connection):
                    exit_code, note = 124, f"\n[Stopped after {TIMEOUT} seconds]"
                    break
                if disk_full():
                    exit_code, note = 1, "\n[Stopped, because the disk of the server is almost full]"
                    break
                time.sleep(0.05)
        finally:
            kill_leftovers()
            process.wait()
        size = out.seek(0, os.SEEK_END)
        out.seek(0)
        output = out.read(MAX_OUTPUT).decode("utf-8", "replace").replace(folder, WORKSPACE)
        if size > MAX_OUTPUT:
            note = f"\n[Cut off: {size - MAX_OUTPUT} more bytes]{note}"
        return {"exitCode": exit_code, "output": output + note}


class Handler(BaseHTTPRequestHandler):
    def do_POST(self):
        if from_here(self.connection) and not os.environ.get("ALLOW_LOCAL"):  # the tests run on the same machine
            self.close_connection = True
            return
        try:
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            if "preview" in body:
                result, status = preview(str(body["preview"]), base64.b64decode(body["content"])), 200
            else:
                folder = folder_of(str(body.get("folder", "")))
                if not turn.acquire(folder, self.connection):
                    return
                try:
                    result, status = run(body["language"], body["code"], folder, self.connection), 200
                finally:
                    turn.release()
        except (KeyError, TypeError, ValueError, OSError) as error:
            result, status = {"error": str(error)}, 400
        data = json.dumps(result).encode()
        try:
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
        except OSError:
            pass  # hung up

    def log_message(self, *args):
        pass


if __name__ == "__main__":
    keep_private()
    # A program cannot stop or freeze the first process of a container, which this has to be. Only this signal would still reach it.
    signal.signal(signal.SIGINT, signal.SIG_IGN)
    if LIBC.syscall(444, None, 0, 1) < 2:
        print("Note: this kernel cannot keep a program inside its folder (Landlock). Only the secret names of the folders do that now.", flush=True)
    if os.getpid() != 1:
        print("Warning: a program can freeze this server for everyone. It has to be the first process of the container, so without init.", flush=True)
    try:
        os.listdir(SPACES)
        print("Warning: programs can see the names of the folders of other people. The volume for them has to be made by this image (mode 1733).", flush=True)
    except OSError:
        pass  # as it should be
    ThreadingHTTPServer(("", int(os.environ.get("PORT", "8000"))), Handler).serve_forever()
