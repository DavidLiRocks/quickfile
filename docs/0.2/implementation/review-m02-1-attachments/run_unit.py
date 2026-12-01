#!/usr/bin/env python3
from pathlib import Path
import datetime
import hashlib
import json
import subprocess
ROOT = Path(__file__).resolve().parents[4]
DIR = Path(__file__).resolve().parent
paths = sorted([str(p.relative_to(ROOT)) for p in (ROOT / 'src').rglob('*') if p.is_file()]
               + [str(p.relative_to(ROOT)) for p in (ROOT / 'tests/domain').glob('*.ts')])
def hashes():
    return {p: hashlib.sha256((ROOT / p).read_bytes()).hexdigest() for p in paths}
before = hashes()
with (DIR / 'unit.txt').open('w') as output:
    result = subprocess.run(['npx', 'vitest', 'run', '--config', str(DIR / 'vitest.config.ts')],
                            cwd=ROOT, stdout=output, stderr=subprocess.STDOUT)
after = hashes()
data = {'at': datetime.datetime.now(datetime.timezone.utc).isoformat(),
        'exitCode': result.returncode, 'before': before, 'after': after, 'stable': before == after}
(DIR / 'unit-fingerprints.json').write_text(json.dumps(data, indent=2) + '\n')
print('exitCode', result.returncode, 'stable', before == after)
raise SystemExit(result.returncode)
