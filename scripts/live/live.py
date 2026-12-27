"""What scripts/live/install and scripts/live/update stand on: where the live copy is,
running one step with a time limit, talking to git and the service manager, and the links
to releases, which only update uses.

Where the live copy is comes from four variables, for a throwaway copy beside the
player's (a test, an agent's own run). Set all four or none: one left out would point at
the player's own copy, so that is refused.

    POKER_LOGGER_LIVE_DIR       the live folder          ~/apps/poker-logger
    POKER_LOGGER_LIVE_SETTINGS  the settings file        ~/.config/poker-logger/live.env
    POKER_LOGGER_LIVE_SERVICE   the service's name       poker-logger
    POKER_LOGGER_LIVE_PORT      the port on 127.0.0.1    4310

The live folder holds `repo` (a clone that is never built or served), `releases/<number>-
<commit>` (one built checkout each, a git worktree of the clone), `current` (a link to the
release the service starts), `answered` (a link to the last release that is known to have
answered; the two differ only during an update, or after one was killed) and `lock`.
"""
import ctypes
import fcntl
import os
import re
import select
import shutil
import signal
import subprocess
import sys
import time

PLACE = {
    "POKER_LOGGER_LIVE_DIR": "~/apps/poker-logger",
    "POKER_LOGGER_LIVE_SETTINGS": "~/.config/poker-logger/live.env",
    "POKER_LOGGER_LIVE_SERVICE": "poker-logger",
    "POKER_LOGGER_LIVE_PORT": "4310",
}
# Seconds each may take, and the variable that changes it.
LIMITS = {
    "fetch": ("POKER_LOGGER_LIVE_FETCH_SECONDS", 120),
    "setup": ("POKER_LOGGER_LIVE_SETUP_SECONDS", 600),
    "build": ("POKER_LOGGER_LIVE_BUILD_SECONDS", 600),
    "start": ("POKER_LOGGER_LIVE_START_SECONDS", 30),
}
# How long a quick command (systemctl, a local git command) may take. Above the unit's
# TimeoutStopSec, which a restart can use up.
QUICK_SECONDS = 60
# How long a step's processes get to end after SIGTERM, before SIGKILL.
TERM_SECONDS = 2
PR_SET_CHILD_SUBREAPER = 36  # linux/prctl.h

# Set by a git hook that runs the tests, these would point git at the hook's repo.
for _name in ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_PREFIX",
              "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY"):
    os.environ.pop(_name, None)
os.environ["GIT_TERMINAL_PROMPT"] = "0"  # fail rather than wait for a password


class Failed(Exception):
    """Why it can't go on, for the person running it."""


class Interrupted(Exception):
    """Ctrl-C, SIGTERM, or the terminal closing."""


def say(message):
    """Prints, and carries on when the terminal is gone: undoing must not stop there."""
    try:
        print(message, flush=True)
    except OSError:
        # Whoever read the output has gone. Without this, Python would fail on what is
        # still unprinted as it exits, and turn a success into exit 120.
        nowhere = os.open(os.devnull, os.O_WRONLY)
        os.dup2(nowhere, sys.stdout.fileno())
        os.close(nowhere)


def limit(name):
    variable, default = LIMITS[name]
    text = os.environ.get(variable, "")
    if not text:
        return default
    if not re.fullmatch(r"\d+(\.\d+)?", text):
        raise Failed(f"{variable} is {text}, which is not a number of seconds.")
    return float(text)


class Live:
    """The live copy the variables name."""

    def __init__(self):
        given = [name for name in PLACE if os.environ.get(name)]
        if given and len(given) < len(PLACE):
            missing = ", ".join(name for name in PLACE if name not in given)
            raise Failed(f"set all of the POKER_LOGGER_LIVE_ place variables or none; "
                         f"missing: {missing}.")
        directory, settings, service, port = (
            os.environ.get(name) or default for name, default in PLACE.items())
        self.dir = os.path.realpath(plain_path(directory))
        self.settings = plain_path(settings)
        if not re.fullmatch(r"[A-Za-z0-9_-]+", service):
            raise Failed(f"{service} can't be a service name: use letters, digits, - and _.")
        self.service = service
        if not is_port(port):
            raise Failed(f"POKER_LOGGER_LIVE_PORT is {port}, which is not a port (1 to 65535).")
        self.port = port
        self.repo = os.path.join(self.dir, "repo")
        self.releases = os.path.join(self.dir, "releases")
        self.current = os.path.join(self.dir, "current")
        self.answered = os.path.join(self.dir, "answered")
        config = os.environ.get("XDG_CONFIG_HOME") or os.path.expanduser("~/.config")
        self.unit = plain_path(os.path.join(config, "systemd", "user", f"{service}.service"))

    def lock(self):
        """Keeps a second install or update out until this process has ended, however it
        ends, and the step it was running too (run_step)."""
        self.lock_file = open(os.path.join(self.dir, "lock"), "w", encoding="utf-8")
        try:
            fcntl.flock(self.lock_file, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise Failed("another install or update is running; try again when it ends.") from None

    def systemctl(self, *args):
        return quick("systemctl", "--user", *args)


def plain_path(path):
    """An absolute path a unit file can hold as it is, with no quoting."""
    path = os.path.expanduser(path)
    if not re.fullmatch(r"/[\w./@+-]*", path, re.ASCII):
        raise Failed(f"{path} must be an absolute path of letters, digits and . _ - + @ only.")
    return os.path.normpath(path)


def is_port(text):
    return re.fullmatch(r"[0-9]{1,5}", text) is not None and 0 < int(text) < 65536


_interrupted = False


def catch_signals():
    """From here on a signal is only noted; the steps look for it and stop cleanly."""
    def note(*_):
        global _interrupted
        _interrupted = True
    for number in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        if signal.getsignal(number) != signal.SIG_IGN:  # ignored: nohup
            signal.signal(number, note)


def check_interrupted():
    if _interrupted:
        raise Interrupted()


def quick(*command):
    """Runs a command that ends by itself, unseen, and gives its output. It is in its own
    session, so Ctrl-C can't cut a restart short."""
    try:
        done = subprocess.run(command, stdin=subprocess.DEVNULL, capture_output=True, text=True,
                              timeout=QUICK_SECONDS, start_new_session=True)
    except FileNotFoundError:
        raise Failed(f"{command[0]} is not installed, or not on PATH.") from None
    except subprocess.TimeoutExpired:
        raise Failed(f"`{' '.join(command)}` took longer than {QUICK_SECONDS} seconds.") from None
    if done.returncode:
        raise Failed(f"`{' '.join(command)}` failed (exit {done.returncode}): "
                     f"{(done.stderr or done.stdout).strip()}")
    return done.stdout.strip()


def run_step(name, command, seconds, cwd):
    """Runs one long step, its output shown. When this returns or raises, nothing the step
    started is running. Raises Failed when it fails or takes longer than `seconds`.

    A keeper process stands between this one and the step. When this one is killed
    outright, the keeper ends the step; until then it holds the lock, so that the next
    update can't meet what is left of this one."""
    check_interrupted()
    say(f"==> {name}")
    adopt_orphans()
    deadline = time.monotonic() + seconds
    parent_gone, held_open = os.pipe()
    keeper = os.fork()
    if keeper == 0:
        os.close(held_open)
        keep(name, command, cwd, parent_gone)
    os.close(parent_gone)
    try:
        while True:
            ended, status = os.waitpid(keeper, os.WNOHANG)
            if ended:
                break
            check_interrupted()
            if time.monotonic() > deadline:
                raise Failed(f"{name} took longer than {seconds:g} seconds, so it was stopped.")
            time.sleep(0.05)
    finally:
        end_descendants()
        os.close(held_open)
    if status:
        raise Failed(f"{name} failed (exit {os.waitstatus_to_exitcode(status)}).")


def keep(name, command, cwd, parent_gone):
    """The keeper: runs the step and exits as it did, never returning. `parent_gone` is a
    pipe that ends when the process that started it does."""
    code = 1
    try:
        os.setsid()  # Ctrl-C is for the parent, which then ends this
        for number in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
            if signal.getsignal(number) != signal.SIG_IGN:
                signal.signal(number, signal.SIG_DFL)
        adopt_orphans()
        child = subprocess.Popen(command, cwd=cwd, stdin=subprocess.DEVNULL,
                                 start_new_session=True)
        while child.poll() is None:
            if select.select([parent_gone], [], [], 0.05)[0]:
                break
        code = 1 if child.returncode is None else child.returncode
        if code < 0:
            code = 128 - code  # ended by a signal, said as a shell does
        end_descendants()
    except (OSError, Failed) as err:
        say(f"{name}: {err}")
    finally:
        os._exit(code)


def adopt_orphans():
    """Makes orphans among this process's descendants its children, so that none can slip
    out of sight."""
    if ctypes.CDLL(None, use_errno=True).prctl(PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0):
        raise Failed(f"prctl failed: {os.strerror(ctypes.get_errno())}")


def descendants():
    """The pid of every live process below this one."""
    children = {}
    for entry in os.listdir("/proc"):
        if not entry.isdigit():
            continue
        try:
            with open(f"/proc/{entry}/stat", "rb") as file:
                # The name, in brackets, can hold anything, a bracket included.
                state, parent = file.read().rpartition(b")")[2].split()[:2]
        except OSError:
            continue  # it has ended
        if state != b"Z":
            children.setdefault(int(parent), []).append(int(entry))
    found, waiting = [], [os.getpid()]
    while waiting:
        below = children.get(waiting.pop(), [])
        found += below
        waiting += below
    return found


def end_descendants():
    for number, seconds in ((signal.SIGTERM, TERM_SECONDS), (signal.SIGKILL, 5)):
        deadline = time.monotonic() + seconds
        told = set()
        while (left := descendants()) and time.monotonic() < deadline:
            for pid in left:
                if pid not in told:
                    told.add(pid)
                    try:
                        os.kill(pid, number)
                    except ProcessLookupError:
                        pass
            time.sleep(0.02)
        if not left:
            break
    else:
        say(f"Still running after being killed: {left}")
    try:
        while os.waitpid(-1, os.WNOHANG)[0]:
            pass
    except ChildProcessError:
        pass


def linked_folder(link):
    """The folder a link leads to, or None."""
    path = os.path.realpath(link)
    return path if os.path.islink(link) and os.path.isdir(path) else None


def point_link(link, folder):
    """Makes `link` lead to `folder` in one step: a kill leaves the old link or the new."""
    new = f"{link}.new"
    if os.path.lexists(new):
        os.unlink(new)
    os.symlink(os.path.relpath(folder, os.path.dirname(link)), new)
    os.replace(new, link)
    parent = os.open(os.path.dirname(link), os.O_RDONLY)
    try:
        os.fsync(parent)  # on disk before anything else is done: WSL may be cut off
    finally:
        os.close(parent)


def remove_folder(path):
    """Removes a folder of the live copy. A leftover only takes space, so failing to is
    said and not raised."""
    try:
        shutil.rmtree(path)
    except FileNotFoundError:
        pass
    except OSError as err:
        say(f"Could not remove {path}: {err}")


def main(name, run):
    """Runs a command's `run()` and gives its exit code: 130 when it was interrupted."""
    catch_signals()
    try:
        run()
    except Failed as why:
        say(f"{name}: {why}")
        return 1
    except Interrupted:
        say(f"{name}: interrupted.")
        return 130
    return 0
