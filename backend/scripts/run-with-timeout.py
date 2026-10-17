#!/usr/bin/env python3
"""Bounded process-group execution for maintenance tasks; preserve exit code."""
import os
import signal
import subprocess
import sys

def main():
    seconds = float(sys.argv[1])
    if seconds <= 0 or len(sys.argv) < 3: raise ValueError('timeout and command required')
    p = subprocess.Popen(sys.argv[2:], start_new_session=True)
    def stop():
        try: os.killpg(p.pid, signal.SIGTERM)
        except ProcessLookupError: return
        try: p.wait(timeout=1)
        except subprocess.TimeoutExpired: pass
        # A grandchild may ignore TERM even after its immediate parent exits.
        try: os.killpg(p.pid, signal.SIGKILL)
        except ProcessLookupError: pass
    def interrupted(signum, _frame):
        stop(); raise SystemExit(128 + signum)
    signal.signal(signal.SIGTERM, interrupted)
    signal.signal(signal.SIGINT, interrupted)
    try: return p.wait(timeout=seconds)
    except subprocess.TimeoutExpired:
        stop()
        print('Maintenance task exceeded its time limit', file=sys.stderr)
        return 124

if __name__ == '__main__': sys.exit(main())
