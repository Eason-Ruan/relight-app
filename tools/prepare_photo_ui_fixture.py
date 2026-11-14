#!/usr/bin/env python3
"""Seed a supplied image into a simulator's real local Files/Downloads provider.

Example: python3 tools/prepare_photo_ui_fixture.py --simulator UUID --image /tmp/photo.png
The UI test still imports through the system document picker and normal project API.
"""
import argparse
from pathlib import Path
import plistlib
import shutil

parser = argparse.ArgumentParser()
parser.add_argument('--simulator', required=True)
parser.add_argument('--image', type=Path, required=True)
args = parser.parse_args()
if not args.image.is_file():
    parser.error('image must be an existing local image')
groups = Path.home() / 'Library/Developer/CoreSimulator/Devices' / args.simulator / 'data/Containers/Shared/AppGroup'
for metadata in groups.glob('*/.com.apple.mobile_container_manager.metadata.plist'):
    data = plistlib.loads(metadata.read_bytes())
    if data.get('MCMMetadataIdentifier') == 'group.com.apple.FileProvider.LocalStorage':
        downloads = metadata.parent / 'File Provider Storage/Downloads'
        downloads.mkdir(parents=True, exist_ok=True)
        target = downloads / ('relight-photo-ui-fixture' + args.image.suffix.lower())
        shutil.copyfile(args.image, target)
        print(target)
        break
else:
    parser.error('local Files provider not found; boot this simulator before preparing its fixture')
