#!/usr/bin/env python3
"""Compare actual GPU arrays. Usage: compare-depthart.py ORACLE_DIR [IOS_EXPORT]
Mac comparison requires exact bytes. iOS checks completed native scheduling,
fixture pixels, binary transport and dimensions. Cross-GPU FP16 error has no
invented tolerance: it is reported for review after all hard checks succeed.
"""
import array
import hashlib
import json
import math
from pathlib import Path
import sys

PIXELS = 448 * 448
HWC4_BYTES = PIXELS * 16
SCALAR_BYTES = PIXELS * 4
SEQUENCE = ['daV2Small', 'depthartSmall', 'depthartBase', 'da3', 'daV2Small']
FAILURES = []


def require(condition, message):
    if not condition:
        FAILURES.append(message)
    return condition


def read_bytes(path, expected):
    try:
        data = path.read_bytes()
    except OSError as error:
        FAILURES.append(f'{path}: {error}')
        return None
    if not require(len(data) == expected, f'{path}: byte count {len(data)} != required {expected}'):
        return None
    return data


def floats(data):
    values = array.array('f')
    values.frombytes(data)
    if sys.byteorder != 'little':
        values.byteswap()
    return values


def compare(left, right, label):
    if not require(len(left) == len(right), f'{label}: float count mismatch'):
        return None
    if not require(all(math.isfinite(x) for x in left + right), f'{label}: nonfinite raw output'):
        return None
    count = len(left)
    ma = sum(left) / count
    mb = sum(right) / count
    aa = sum((x - ma) ** 2 for x in left)
    bb = sum((x - mb) ** 2 for x in right)
    errors = sorted(abs(x - y) for x, y in zip(left, right))
    rmse = math.sqrt(sum((x - y) ** 2 for x, y in zip(left, right)) / count)
    return {'count': count, 'maximumAbsoluteError': errors[-1], 'p99AbsoluteError': errors[int((count - 1) * .99)],
            'meanAbsoluteError': sum(errors) / count, 'rmse': rmse,
            'rangeNormalizedRMSE': rmse / max(1e-12, max(left) - min(left)),
            'pearson': sum((x - ma) * (y - mb) for x, y in zip(left, right)) / max(1e-30, math.sqrt(aa * bb)),
            'referenceRange': [min(left), max(left)], 'actualRange': [min(right), max(right)]}


if len(sys.argv) not in [2, 3]:
    raise SystemExit(__doc__)
oracle = Path(sys.argv[1])
native = Path(sys.argv[2]) if len(sys.argv) == 3 else None
native_platform = ('iOS simulator on Mac' if '/CoreSimulator/' in str(native.resolve()) else 'iOS native export; device/simulator identity requires provenance') if native else None
result = {'scope': f'{native_platform} WebGPU versus Mac Chrome WebGPU' if native else 'same Mac Chrome WebGPU, upstream versus transplanted source',
          'nativePlatform': native_platform,
          'crossGPUFloatTolerance': None, 'models': []}
for name in (['small', 'base'] if native else ['small', 'base', 'large']):
    reference = oracle / f'upstream-{name}.hwc4-f32'
    actual = native / f'depthart{name.title()}-hwc4.f32' if native else oracle / f'native-{name}.hwc4-f32'
    ref_bytes = read_bytes(reference, HWC4_BYTES)
    actual_bytes = read_bytes(actual, HWC4_BYTES)
    report = {'model': name, 'reference': str(reference), 'actual': str(actual)}
    if ref_bytes is not None and actual_bytes is not None:
        ref = floats(ref_bytes)
        out = floats(actual_bytes)
        report.update({'referenceSHA256': hashlib.sha256(ref_bytes).hexdigest(),
                       'actualSHA256': hashlib.sha256(actual_bytes).hexdigest(),
                       'hwc4ByteEqual': ref_bytes == actual_bytes,
                       'rawDisparity': compare(ref[::4], out[::4], name)})
        if native:
            scalar = native / f'depthart{name.title()}.f32'
            scalar_bytes = read_bytes(scalar, SCALAR_BYTES)
            if scalar_bytes is not None:
                # Byte equality deliberately distinguishes signed zero and detects
                # bridge conversion, normalization, inversion or reordering.
                extracted = b''.join(actual_bytes[i:i+4] for i in range(0, HWC4_BYTES, 16))
                preserved = scalar_bytes == extracted
                report['nativeScalarBytePreserved'] = preserved
                report['nativeScalarVsNativeHWC4'] = compare(out[::4], floats(scalar_bytes), name + ' bridge')
                require(preserved, f'{name}: native scalar bytes differ from original HWC4 .x')
        else:
            require(ref_bytes == actual_bytes, f'{name}: same-GPU transplant differs from upstream HWC4 bytes')
    result['models'].append(report)

if native:
    try:
        metadata = json.loads((native / 'metadata.json').read_text())
    except (OSError, ValueError) as error:
        metadata = {}
        FAILURES.append(f'Native metadata unreadable: {error}')
    if not isinstance(metadata, dict):
        metadata = {}
        FAILURES.append('Native metadata is not an object')
    result['nativeMetadata'] = metadata
    require(metadata.get('finished') is True, 'Native run has not finished')
    require(metadata.get('sequence') == SEQUENCE, 'Native requested switch sequence differs from required sequence')
    require(metadata.get('nativeEngine') == 'DA3Engine production scheduler and actual prediction counter', 'Native fixture is not the production scheduler/counter entry')
    require(metadata.get('modelCommit') == '913a7c13ddfbd48549279555d1db98172e8e5e0d', 'Native model commit differs from pinned weights')
    require((metadata.get('width'), metadata.get('height')) == (448, 448), 'Native source dimensions differ')
    require(metadata.get('sourceRowBytes') == 448 * 4, 'Native exported source row stride differs')
    models = metadata.get('models', [])
    if not isinstance(models, list):
        models = []
    require([m.get('model') for m in models if isinstance(m, dict)] == SEQUENCE, 'Native actual completed model order differs')
    for index, model in enumerate(models):
        if not isinstance(model, dict):
            FAILURES.append(f'Native result {index} is not an object')
            continue
        name = model.get('model')
        require('error' not in model, f'Native {index} {name}: {model.get("error")}')
        count = model.get('successfulPredictionCount')
        require(type(count) is int and count == 1, f'Native {index} {name}: actual per-generation prediction count {count!r} != 1')
        is_depthart = name in ['depthartSmall', 'depthartBase']
        dimensions = (448, 448) if is_depthart else (336, 252) if name == 'da3' else (518, 392)
        require((model.get('width'), model.get('height')) == dimensions, f'Native {index} {name}: invalid model dimensions')
        require(model.get('backend') == ('TypeGPU/WebGPU' if is_depthart else 'CoreML CPU+ANE'), f'Native {index} {name}: wrong inference backend')
        require(model.get('dtype') == 'little-endian-float32', f'Native {index} {name}: wrong scalar dtype')
        require(model.get('frameId') == 1 and model.get('epoch') == 1, f'Native {index} {name}: different source frame/epoch')
        semantics = 'relative-depth' if name == 'da3' else 'signed-relative-disparity'
        require(model.get('semantics') == semantics, f'Native {index} {name}: wrong raw semantics')
        valid = model.get('validCount')
        require(type(valid) is int and 0 < valid <= dimensions[0] * dimensions[1], f'Native {index} {name}: no valid output')
        if is_depthart:
            require(valid == PIXELS, f'Native {index} {name}: square fixture lost valid GPU samples')
        milliseconds = model.get('inferenceMilliseconds')
        require(type(milliseconds) in [int, float] and math.isfinite(milliseconds) and milliseconds > 0, f'Native {index} {name}: invalid actual inference duration')
    source_name = metadata.get('sourceFile', 'source.bgra8')
    require(isinstance(source_name, str) and Path(source_name).name == source_name, 'Native source filename must be a local basename')
    source = native / (source_name if isinstance(source_name, str) else 'source.bgra8')
    bgra = read_bytes(source, SCALAR_BYTES)
    if bgra is not None:
        expected = bytearray()
        for y in range(448):
            for x in range(448):
                expected.extend(((3*x+5*y) % 256, y % 256, x % 256, 255))
        result['sourceByteEqual'] = bgra == expected
        result['sourceSHA256'] = hashlib.sha256(bgra).hexdigest()
        require(bgra == expected, 'Native exported source pixels differ from browser fixture')

result['hardChecksPassed'] = not FAILURES
result['crossGPUFloatAgreementRequiresReview'] = native is not None
result['hardFailures'] = FAILURES
print(json.dumps(result, indent=2))
raise SystemExit(1 if FAILURES else 0)
