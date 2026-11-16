#!/usr/bin/env python3
"""Compare fixture-only GPU readbacks from validate_reconstruct and browser WGSL.

Usage: compare-reconstruct.py DIRECTORY. Expected subdirectories: metal, webgpu.
Tolerances are display-linear absolute values: f32 range/history 3e-6; half-float
surface 1e-3; final RGBA16F 2e-3. The final limit is below one 8-bit display step.
"""
import array
import json
import math
from pathlib import Path
import sys

root = Path(sys.argv[1])
rows = []
for reference in sorted((root / 'webgpu').glob('*.f32')):
    actual = root / 'metal' / reference.name
    tolerance = .002 if reference.name.startswith('render-') else .001 if reference.name.startswith('surface-') else .000003
    row = {'fixture':reference.name,'tolerance':tolerance}
    if not actual.exists():
        row.update(passed=False,error='Missing Metal fixture')
        rows.append(row)
        continue
    a,b = array.array('f'),array.array('f')
    a.frombytes(reference.read_bytes());b.frombytes(actual.read_bytes())
    if sys.byteorder != 'little':a.byteswap();b.byteswap()
    if len(a) != len(b) or not all(math.isfinite(v) for v in a+b):
        row.update(passed=False,error='Mismatched lengths or nonfinite values',referenceCount=len(a),actualCount=len(b))
        rows.append(row)
        continue
    errors=sorted(abs(x-y) for x,y in zip(a,b))
    row.update(count=len(a),maximumAbsoluteError=errors[-1],meanAbsoluteError=sum(errors)/len(errors),p99AbsoluteError=errors[math.ceil(len(errors)*.99)-1],differentValues=sum(e>0 for e in errors),exceededValues=sum(e>tolerance for e in errors),passed=errors[-1]<=tolerance)
    rows.append(row)
controls=[]
for left,right in [('point','point-no-shadow'),('shadow-hard','shadow-soft'),('bulbs','point')]:
    if not all((root/"webgpu"/f"render-{name}.f32").exists() for name in [left,right]):continue
    values=[]
    for name in [left,right]:
        data=array.array('f');data.frombytes((root/'webgpu'/f'render-{name}.f32').read_bytes())
        if sys.byteorder != 'little':data.byteswap()
        values.append(data)
    errors=[abs(a-b) for i,(a,b) in enumerate(zip(*values)) if i%4!=3]
    changed=sum(error>1e-5 for error in errors)
    passed=changed>0 and (changed<len(errors) if left!='bulbs' else True)
    controls.append({'left':left,'right':right,'changedRGBValues':changed,'totalRGBValues':len(errors),'maximumEffect':max(errors),'passed':passed})
result={'allPassed':bool(rows) and all(row['passed'] for row in rows) and all(row['passed'] for row in controls),'fixtures':rows,'nontrivialEffectControls':controls}
print(json.dumps(result,indent=2))
sys.exit(0 if result['allPassed'] else 1)
