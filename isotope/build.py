"""Package and test the reviewed Isotope checkout on Apple Silicon."""
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import sys
import tempfile

src = Path(__file__).resolve().parent
tree = src.parent
output = Path(sys.argv[1]).resolve()
version = sys.argv[2]
output.parent.mkdir(parents=True, exist_ok=True)
identity = 'Developer ID Application: Max Howell (ZU76A67LGU)'

def run(*args, **kwargs):
    subprocess.run(args, check=True, **kwargs)

def sign(path, identifier=None):
    options = ['--identifier', identifier] if identifier else []
    if identifier:
        entitlements = output.parent / ('.' + tool + '-worker-entitlements.plist')
        entitlements.write_bytes(plistlib.dumps({'com.apple.security.cs.allow-jit': True}))
        options += ['--entitlements', entitlements]
    run('codesign', '-f', '-s', identity, '--options', 'runtime', '--timestamp', *options, path)

tool = 'hog'
name = tool.capitalize()
with tempfile.TemporaryDirectory(dir=output.parent) as temp:
    stage = Path(temp)
    bundle = stage / (name + '.app')
    contents = bundle / 'Contents'
    mac, helpers, resources = (contents / folder for folder in ('MacOS','Helpers','Resources'))
    for directory in (mac,helpers,resources):
        directory.mkdir(parents=True)
    worker = helpers / 'worker'
    upstream = json.loads((tree/'package.json').read_text())['version']
    assert version.split('+')[0] == upstream
    run('bun', 'install', '--frozen-lockfile', '--ignore-scripts', cwd=tree)
    run('bun', 'run', 'typecheck', cwd=tree)
    run('bun', 'test', 'isotope/storage.test.ts', cwd=tree)
    run('bun', 'run', 'build:worker', cwd=tree, env=dict(os.environ, HOG_RELEASE_VERSION=upstream))
    symbols = helpers/'hog-worker'
    shutil.copy2(tree/'worker/target/release/hog-worker', symbols)
    run('bun', 'build', '--compile', '--no-compile-autoload-dotenv', '--no-compile-autoload-bunfig',
        '--define=HOG_RELEASE_VERSION=' + json.dumps(upstream),
        '--define=HOG_BUILD_DATE=' + json.dumps(datetime.now(timezone.utc).isoformat()),
        'src/index.ts', '--outfile', 'dist/hog', cwd=tree)
    shutil.copy2(tree/'dist/hog', worker)
    shutil.copy2(tree/'LICENSE', resources/'LICENSE')
    run('codesign', '-f', '-s', identity, '--options', 'runtime', '--timestamp',
        '--identifier', 'dev.mxcl.irnbru.hog.symbols', symbols)
    run('clang++','-std=c++17','-fobjc-arc','-framework','Foundation','-framework','Security',
        f'-DTOOL="{tool}"',f'-DBUNDLE="{name}"','-D'+tool.upper(),src/'launcher.mm','-o',mac/tool)
    (contents/'Info.plist').write_bytes(plistlib.dumps(dict(CFBundleIdentifier='dev.mxcl.irnbru.'+tool,
        CFBundleExecutable=tool,CFBundlePackageType='APPL',CFBundleVersion=version.split('+')[0], CFBundleShortVersionString=version)))
    sign(worker, 'dev.mxcl.irnbru.' + tool + '.worker')
    sign(bundle)
    run('codesign','--verify','--deep','--strict',bundle)
    run(mac/tool, '--version', timeout=30)
    run('tar','czf',stage/'artifact.tgz','-C',stage,bundle.name,env=dict(os.environ,COPYFILE_DISABLE='1'))
    (stage/'artifact.tgz').replace(output)
