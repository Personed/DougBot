#!/usr/bin/python3 -I
# TALOS's administrator door (docs/adr/doug-0064-admin-commands.md): runs, as root, one script a person approved in
# TALOS. Installed root-owned at /usr/local/sbin/talos-admin, with each computer's key in /etc/talos/admin.key
# ("<machine id> <key>" lines, root, 0600) and one sudo rule letting the runner's user run this file alone. It trusts nothing but the signature:
# the ticket names this computer, is fresh, was never used, and its HMAC-SHA256 under this computer's key matches.
import hashlib
import hmac
import json
import os
import signal
import subprocess
import sys
import tempfile
import time

KEY_FILE = "/etc/talos/admin.key"
STATE_DIR = "/var/lib/talos-admin"
TICKET_WORD = "talos-admin/v1"
MAX_TICKET_BYTES = 1_200_000
MAX_AHEAD_SECONDS = 900
MAX_TIMEOUT = 3600
KEEP_USED_SECONDS = 86400


def fail(message, code=126):
    print(f"talos-admin: {message}", file=sys.stderr)
    sys.exit(code)


def read_ticket(path):
    try:
        with open(path, "rb") as f:
            raw = f.read(MAX_TICKET_BYTES + 1)
    except OSError as e:
        fail(f"can't read the ticket ({e.strerror})")
    if len(raw) > MAX_TICKET_BYTES:
        fail("the ticket is too large")
    try:
        t = json.loads(raw)
    except ValueError:
        fail("the ticket is not JSON")
    if not isinstance(t, dict) or t.get("v") != 1:
        fail("unknown ticket")
    for name, kind in (("machine", str), ("nonce", str), ("exp", int), ("timeout", int), ("script", str), ("sig", str)):
        if not isinstance(t.get(name), kind) or isinstance(t.get(name), bool):
            fail(f"the ticket's {name} is missing")
    if not all(c in "0123456789abcdef" for c in t["nonce"]) or len(t["nonce"]) != 32:
        fail("the ticket's nonce is malformed")
    return t


def check(t):
    # One line per computer this host serves: "<machine id> <key>", each opted in by its own line.
    key = b""
    try:
        with open(KEY_FILE, "r", encoding="ascii") as f:
            for line in f:
                parts = line.split()
                if len(parts) == 2 and parts[0] == t["machine"]:
                    key = parts[1].encode()
    except OSError:
        fail("no key: this computer's door is not set up")
    if not key:
        fail("no key: this computer's door is not set up for this workspace")
    digest = hashlib.sha256(t["script"].encode("utf-8")).hexdigest()
    text = "\n".join([TICKET_WORD, t["machine"], t["nonce"], str(t["exp"]), str(t["timeout"]), digest])
    expected = hmac.new(key, text.encode(), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected, t["sig"]):
        fail("the signature doesn't match this computer")
    now = time.time()
    if t["exp"] < now:
        fail("the approval expired; ask for it again")
    if t["exp"] > now + MAX_AHEAD_SECONDS:
        fail("the ticket's time is wrong")
    if not 1 <= t["timeout"] <= MAX_TIMEOUT:
        fail("the ticket's timeout is out of range")


def spend(nonce):
    os.makedirs(STATE_DIR, mode=0o700, exist_ok=True)
    used = os.path.join(STATE_DIR, "used")
    os.makedirs(used, mode=0o700, exist_ok=True)
    now = time.time()
    for name in os.listdir(used):
        p = os.path.join(used, name)
        try:
            if now - os.stat(p).st_mtime > KEEP_USED_SECONDS:
                os.unlink(p)
        except OSError:
            pass
    try:
        os.close(os.open(os.path.join(used, nonce), os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600))
    except FileExistsError:
        fail("this approval was already used")


def run(t):
    fd, path = tempfile.mkstemp(dir=STATE_DIR, suffix=".sh")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(t["script"])
        env = {
            "PATH": "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
            "HOME": "/root",
            "LANG": os.environ.get("LANG", "C.UTF-8"),
            "TALOS_ADMIN": "1",
        }
        child = subprocess.Popen(["/bin/bash", path], stdin=subprocess.DEVNULL, cwd="/", env=env, start_new_session=True)

        def stop(*_):
            try:
                os.killpg(child.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass

        signal.signal(signal.SIGTERM, stop)
        signal.signal(signal.SIGINT, stop)
        signal.signal(signal.SIGHUP, stop)
        try:
            return child.wait(timeout=t["timeout"])
        except subprocess.TimeoutExpired:
            stop()
            try:
                child.wait(timeout=5)
            except subprocess.TimeoutExpired:
                os.killpg(child.pid, signal.SIGKILL)
            print(f"talos-admin: stopped after {t['timeout']} s", file=sys.stderr)
            return 124
    finally:
        try:
            os.unlink(path)
        except OSError:
            pass


def main():
    if len(sys.argv) != 2:
        fail("usage: talos-admin <ticket.json>", 2)
    ticket = read_ticket(sys.argv[1])
    check(ticket)
    spend(ticket["nonce"])
    sys.exit(run(ticket))


if __name__ == "__main__":
    main()
