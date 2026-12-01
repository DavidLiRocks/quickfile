#!/usr/bin/env python3
"""Read-only source/evidence inspection; deliberately does not invoke app IPC."""
from pathlib import Path
import hashlib
import json
import re

ROOT = Path(__file__).resolve().parents[4]
paths = ['src-tauri/src/resources.rs', 'src-tauri/src/links.rs', 'src-tauri/src/broker.rs', 'src-tauri/src/registry.rs',
         'src-tauri/src/main.rs', 'src-tauri/build.rs', 'src-tauri/Cargo.toml', 'src-tauri/capabilities/main.json',
         'src-tauri/tauri.conf.json', 'tests/native-02/evidence/default-isolation.json', 'tests/native-02/evidence/source-manifest.json']
frozen = {path: (ROOT / path).read_bytes() for path in paths}
evidence_bytes = frozen['tests/native-02/evidence/default-isolation.json']
evidence = json.loads(evidence_bytes)
manifest_bytes = frozen['tests/native-02/evidence/source-manifest.json']
manifest = json.loads(manifest_bytes)
main = frozen['src-tauri/src/main.rs'].decode()
build = frozen['src-tauri/build.rs'].decode()
cargo = frozen['src-tauri/Cargo.toml'].decode()
config = json.loads(frozen['src-tauri/tauri.conf.json'])
capability = json.loads(frozen['src-tauri/capabilities/main.json'])

feature_block = cargo.split('[features]', 1)[1].split('\n[', 1)[0]
features = {name: json.loads('[' + values + ']') for name, values in
            re.findall(r'^([\w-]+)\s*=\s*\[([^\]]*)\]', feature_block, re.M)}
closure = set()
pending = ['default']
while pending:
    name = pending.pop()
    if name not in closure:
        closure.add(name)
        pending.extend(features.get(name, []))
disabled = {'native-02', 'native-test'}.isdisjoint(closure)
pattern = r'#\[cfg\(not\(any\(feature = "native-test", feature = "native-02"\)\)\)\]\s*let builder = builder\.invoke_handler\(tauri::generate_handler!\[(.*?)\]\);'
handler = re.search(pattern, main, re.S)
assert handler, 'Default handler source branch not found; review parser needs updating'
commands = re.findall(r'\b\w+(?:::\w+)*\b', handler.group(1))
prototype_commands = []
for constant in ['NATIVE_02', 'NATIVE_TEST']:
    values = re.search(r'const ' + constant + r':.*?=\s*&?\[(.*?)\];', build, re.S)
    assert values
    prototype_commands.extend(re.findall(r'"([\w_]+)"', values.group(1)))
prototype_commands.append('native_test_html_escape')
forbidden = {'allow-' + name.replace('_', '-') for name in prototype_commands}
intersection = sorted(forbidden.intersection(capability['permissions']))
assert disabled and not intersection
assert not set(commands).intersection(prototype_commands)
assert config['app']['security']['capabilities'] == ['main']
assert capability['webviews'] == ['main']
assert config['app'].get('withGlobalTauri', False) is False

hashes = {path: hashlib.sha256(data).hexdigest() for path, data in frozen.items()}
recorded_hashes = {item['path']: item['sha256'] for item in manifest['files']}
differences = {path: {'recorded': recorded_hashes[path], 'current': hashes[path]}
               for path in paths if path in recorded_hashes and hashes[path] != recorded_hashes[path]}
binaries = []
for path in [ROOT / 'src-tauri/target/debug/fast-file', ROOT / 'src-tauri/target/aarch64-apple-darwin/debug/fast-file',
             Path('/tmp/fast-file-native02-target/debug/fast-file')]:
    if path.is_file():
        data = path.read_bytes()
        digest = hashlib.sha256(data).hexdigest()
        binaries.append({'path': str(path), 'sha256': digest,
                         'matchesRecordedDefaultBinary': digest == evidence['defaultBinarySha256'],
                         'commandByteStrings': {command: command.encode() in data for command in evidence['prototypeCommandStrings']}})
result = {
    'sourceSha256': hashes,
    'recordedEvidence': evidence,
    'defaultFeatureClosure': sorted(closure), 'prototypeFeaturesDisabled': disabled,
    'defaultHandlerCommandsFromSource': commands, 'prototypePermissionsGrantedByMain': intersection,
    'formalConfigCapabilities': config['app']['security']['capabilities'],
    'recordedPermissionsMatchCurrentMain': evidence.get('mainPermissions') == capability['permissions'] if 'mainPermissions' in evidence else None,
    'currentMainPermissionsRead': capability['permissions'],
    'sourceManifestDifferences': differences, 'binarySnapshotsRead': binaries,
    'staticGateReview': 'consistent with prototype features/handlers/permissions disabled for the default configuration',
    'installedAppInvokeVerification': 'unverified: no formal installed app IPC was invoked in this read-only review',
    'interpretation': 'A command byte string can be metadata. Its presence is not proof of an invokable handler; source cfg gates alone are not a runtime IPC test.',
}
print(json.dumps(result, indent=2, ensure_ascii=False))
