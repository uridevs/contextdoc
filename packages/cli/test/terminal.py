"""Runs a command in a terminal of its own, for real-terminal.ts, because Node cannot open one.

python3 terminal.py <columns> <input: terminal or a file> <output: terminal or a file> <command>...

What comes in is typed in the terminal, and what is on it goes out as it is. At the end, one line of JSON in the
errors: the exit code, or the signal, and whether the terminal was left as it was. It needs Linux or macOS.

What the variable TYPED_BEFORE has is typed before the command starts: what the terminal has room for, and the rest
as soon as it has. A SIGHUP, a SIGINT, a SIGQUIT or a SIGTERM sent to this program goes to the command. The file that
the variable TYPED names is made once the first thing that comes in has been typed.

When what comes in has the mark that the variable ONCE_IN_LINES gives, what follows it is typed as soon as the terminal
keeps lines, as a shell leaves it for the command that it brings back. One line of JSON in the errors says whether it
still kept them just after, which is whether that got there before the command had the terminal. In a second it is
typed anyway.
"""
import fcntl
import json
import os
import select
import signal
import struct
import sys
import termios
import time

columns, given_input, given_output, *command = sys.argv[1:]
master, slave = os.openpty()
fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 24, int(columns), 0, 0))


def settings():
    """How the terminal is, without the mark that some systems leave while there is something to read again."""
    # By this side, because macOS closes the other one when the command ends.
    now = termios.tcgetattr(master)
    now[3] &= ~getattr(termios, "PENDIN", 0)
    return now


def type_what_fits(keys):
    """Types as much as the terminal takes now, and gives what is left."""
    try:
        return keys[os.write(master, keys):] if keys else keys
    except BlockingIOError:
        return keys


def in_lines():
    return bool(termios.tcgetattr(master)[3] & termios.ICANON)


before = settings()
os.set_blocking(master, False)
to_type = type_what_fits(os.environ.pop("TYPED_BEFORE", "").encode())

child = os.fork()
if child == 0:
    # A session of its own, with this terminal as the one that Ctrl-C comes from.
    os.setsid()
    fcntl.ioctl(slave, termios.TIOCSCTTY, 0)
    for descriptor in (0, 1, 2):
        os.dup2(slave, descriptor)
    if given_input != "terminal":
        os.dup2(os.open(given_input, os.O_RDONLY), 0)
    if given_output != "terminal":
        os.dup2(os.open(given_output, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), 1)
    os.close(master)
    os.close(slave)
    os.execvp(command[0], command)

for forwarded in (signal.SIGHUP, signal.SIGINT, signal.SIGQUIT, signal.SIGTERM):
    signal.signal(forwarded, lambda number, _: os.kill(child, number))

mark = os.environ.pop("ONCE_IN_LINES", "").encode()
for_lines = b""
typed = [0]
screen = [master]
first = False
status = None
while True:
    ready, room, _ = select.select([*screen, *typed], screen if to_type else [], [], 0 if for_lines else 0.02)
    if master in ready:
        data = os.read(master, 65536)
        if data:
            os.write(1, data)
        else:
            # macOS closes the terminal when the command ends. From then on there is always something to read, and it is nothing.
            screen = []
    if 0 in ready:
        data = os.read(0, 65536)
        if data:
            if mark:
                data, _, for_lines = data.partition(mark)
                until = time.monotonic() + 1
            to_type += data
            first = True
        else:
            typed = []
    if master in room and screen:
        to_type = type_what_fits(to_type)
    if for_lines and not to_type and screen and (in_lines() or time.monotonic() > until):
        os.write(master, for_lines)
        print(json.dumps({"typed": for_lines.decode(), "inLines": in_lines()}), file=sys.stderr, flush=True)
        for_lines = b""
    if first and not to_type and "TYPED" in os.environ:
        open(os.environ.pop("TYPED"), "w").close()
    if status is not None and master not in ready:
        break
    if status is None:
        ended, code = os.waitpid(child, os.WNOHANG)
        if ended == child:
            status = code

# This side of the terminal is still open here, so it can be compared with how it was.
print(json.dumps({"code": os.waitstatus_to_exitcode(status), "asItWas": settings() == before}), file=sys.stderr)
