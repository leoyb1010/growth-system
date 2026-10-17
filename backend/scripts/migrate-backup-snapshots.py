#!/usr/bin/env python3
"""One-time verified snapshot migration; never move live DB or operations state."""
import hashlib
import json
from pathlib import Path
import shutil
import subprocess

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / 'backups'
DST = Path('/Volumes/Leo-bubu/Mac-Offload/Backups/growth-system/snapshots')
ROLLBACK = SRC / '.pre-external-20261015'

def sha(p):
    h = hashlib.sha256()
    with p.open('rb') as f:
        for b in iter(lambda: f.read(1024 * 1024), b''): h.update(b)
    return h.hexdigest()

def main():
    subprocess.run(['/Users/leo/.local/bin/leo-storage', 'status'], check=True, stdout=subprocess.DEVNULL)
    DST.mkdir(parents=True, exist_ok=True)
    ROLLBACK.mkdir(exist_ok=True)
    records = []
    for p in sorted(SRC.iterdir()):
        if p.is_symlink() or not p.is_file() or '.sqlite' not in p.name: continue
        target, old = DST / p.name, ROLLBACK / p.name
        if old.exists(): raise RuntimeError('rollback collision: ' + p.name)
        if target.exists():
            if sha(target) != sha(p): raise RuntimeError('destination collision: ' + p.name)
        else: shutil.copy2(p, target)
        expected = sha(p)
        if expected != sha(target): raise RuntimeError('checksum mismatch: ' + p.name)
        p.rename(old)
        try: p.symlink_to(target)
        except BaseException:
            old.rename(p); raise
        records.append({'name': p.name, 'sha256': expected})
    manifest = DST / 'migration-20261015.json'
    if records:
        manifest.write_text(json.dumps({'source': str(SRC), 'rollback': str(ROLLBACK), 'files': records}, indent=2) + '\n')
    print(json.dumps({'migrated_files': len(records), 'destination': str(DST), 'originals_retained': str(ROLLBACK)}))

if __name__ == '__main__': main()
