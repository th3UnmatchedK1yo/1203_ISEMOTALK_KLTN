"""Read-only bundle preflight. Does not open research datasets or TEST results."""
import hashlib
import json
import sys
from pathlib import Path
from app.adapters.ra_alser_v2_2 import verify_frozen_bundle_dir, validate_calibration
from app.adapters.base import ModelNotReady

root = Path(sys.argv[1]).expanduser().resolve(strict=True)
for name in ('bundle_manifest.json', 'verification.json', 'backbone_manifest.json', 'calibration.json'):
    p = root / name
    value = json.loads(p.read_text(encoding='utf-8'))
    print(name, 'sha256=', hashlib.sha256(p.read_bytes()).hexdigest(), 'keys=', sorted(value))
ok, detail = verify_frozen_bundle_dir(root)
print('Integrity:', ok, detail)
if not ok:
    raise SystemExit(2)
try:
    validate_calibration(json.loads((root/'calibration.json').read_text(encoding='utf-8')))
except ModelNotReady as exc:
    print(str(exc))
    raise SystemExit(3)
print('Calibration schema accepted. This is NOT preprocessing, numerical parity or GPU serving verification.')
