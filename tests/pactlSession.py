import ast
import json
import os
import pathlib
import subprocess
import time
import wave

if not pathlib.Path('/run/.containerenv').is_file():
    raise SystemExit('Run this test inside a disposable Podman container with /work read-only and /evidence writable.')

evidence = pathlib.Path(os.environ.get('OK_MIXER_TEST_EVIDENCE', '/evidence'))
evidence.mkdir(parents=True, exist_ok=True)
runtime = pathlib.Path('/tmp/ok-mixer-runtime')
runtime.mkdir(mode=0o700, exist_ok=True)
os.environ.update(XDG_RUNTIME_DIR=str(runtime), LIBGL_ALWAYS_SOFTWARE='1',
                  GSETTINGS_BACKEND='memory', NO_AT_BRIDGE='0')
processes = []
logs = []

def run(args, **kwargs):
    result = subprocess.run(args, text=True, capture_output=True, timeout=30, **kwargs)
    if result.returncode:
        raise RuntimeError(f'{args}: {result.stdout} {result.stderr}')
    return result.stdout.strip()

def start(args, name):
    log = open(evidence / f'{name}.log', 'w')
    logs.append(log)
    process = subprocess.Popen(args, stdout=log, stderr=subprocess.STDOUT)
    processes.append(process)
    return process

def evaluate(code):
    output = run(['gdbus', 'call', '--session', '--dest', 'org.gnome.Shell',
                  '--object-path', '/org/gnome/Shell', '--method', 'org.gnome.Shell.Eval', code])
    success, value = ast.literal_eval(output.replace('(true,', '(True,', 1).replace('(false,', '(False,', 1))
    if not success:
        raise RuntimeError(f'Eval failed: {value}')
    return json.loads(value) if value else None

def wait_for(predicate, message, timeout=60):
    deadline = time.monotonic() + timeout
    last = None
    while time.monotonic() < deadline:
        try:
            value = predicate()
            if value:
                print('PASS', message, value, flush=True)
                return value
        except Exception as error:
            last = str(error)
        time.sleep(0.5)
    raise RuntimeError(f'{message}: {last}')

os.environ.update(HOME='/root', XDG_STATE_HOME='/tmp/state', XDG_CONFIG_HOME='/tmp/config',
                  XDG_DATA_HOME='/root/.local/share', XDG_CACHE_HOME='/tmp/cache',
                  PULSE_SERVER=f'unix:{runtime}/pulse/native', VIVALDI_FFMPEG_AUTO='0')
assert 'OK_MIXER_PACTL' not in os.environ
config = pathlib.Path('/tmp/config/wireplumber/wireplumber.conf.d')
config.mkdir(parents=True, exist_ok=True)
(config / 'isolation.conf').write_text('wireplumber.profiles = { main = { hardware.audio = disabled hardware.bluetooth = disabled hardware.video-capture = disabled } }')
uuid = 'ok_mixer@enklht.github.io'
toggle = f"Main.extensionManager.lookup('{uuid}').stateObj._indicator._toggle"
start(['python3', '-m', 'dbusmock', '--system', '-t', 'logind'], 'logind')
time.sleep(1)
run(['gdbus', 'call', '--system', '--dest', 'org.freedesktop.login1', '--object-path',
     '/org/freedesktop/login1', '--method', 'org.freedesktop.DBus.Mock.AddSession', 'test', 'seat0', '0', 'root', 'true'])
for program in ['pipewire', 'pipewire-pulse', 'wireplumber']:
    start([program], program)
wait_for(lambda: run(['pactl', 'info']), 'isolated audio')
run(['pactl', 'load-module', 'module-null-sink', 'sink_name=test-output'])
run(['pactl', 'set-default-sink', 'test-output'])
run(['gsettings', 'set', 'org.gnome.shell', 'enabled-extensions', f"['{uuid}']"])
start(['gnome-shell', '--headless', '--wayland', '--virtual-monitor', '1280x900', '--unsafe-mode'], 'gnome-shell')
wait_for(lambda: evaluate('true'), 'GNOME Shell')
evaluate(f"Main.extensionManager.enableExtension('{uuid}')")
wait_for(lambda: evaluate(f'Boolean({toggle})'), 'extension')
with wave.open('/tmp/silence.wav', 'w') as wav:
    wav.setparams((1, 2, 48000, 0, 'NONE', 'not compressed'))
    wav.writeframes(bytes(48000 * 2 * 120))
fixture = start(['node', str(pathlib.Path(__file__).with_name('vivaldiFixture.mjs'))], 'vivaldi')
wait_for(lambda: (evidence / 'browser-ready.json').exists(), 'two real Vivaldi tabs')
def inputs():
    return json.loads(run(['pactl', '--format=json', 'list', 'sink-inputs']))
wait_for(lambda: len(inputs()) == 2, 'two real audio streams')
(evidence / 'webaudio-inputs.json').write_text(json.dumps(inputs(), indent=2))
(evidence / 'server.json').write_text(run(['pactl', '--format=json', 'info']))
print('GVC STREAMS', evaluate(f"[...{toggle}._streams].map(([id,g])=>({{id,index:g.streams.get(id).get_index(),name:g.streams.get(id).get_name(),description:g.streams.get(id).get_description(),appId:g.streams.get(id).get_application_id()}}))"), flush=True)
wait_for(lambda: evaluate(f"[...{toggle}._groups.values()].some(g=>g.identity.key.startsWith('process:') && g.streams.size===2)"), 'pactl groups actual Vivaldi')
evaluate(f"globalThis.t={toggle}; globalThis.g=[...t._groups.values()].find(g=>g.streams.size===2); Main.panel.statusArea.quickSettings.menu.open(); t.menu.open(); g.details.menu.open(); true")
wait_for(lambda: evaluate('g.details.menu.isOpen && g.children.size===2'), 'expanded individual controls')
print('RENDERED', evaluate("({label:g.item._label.text,children:[...g.children.values()].map(c=>c._label.text),key:g.identity.key,ids:[...g.streams.values()].map(s=>({id:s.get_id(),index:s.get_index()}))})"), flush=True)
time.sleep(2)
print('SCREENSHOT', run(['gdbus','call','--session','--dest','org.gnome.Shell.Screenshot','--object-path','/org/gnome/Shell/Screenshot','--method','org.gnome.Shell.Screenshot.Screenshot','false','false',str(evidence / 'vivaldi-expanded.png')]), flush=True)
assert all(not item['properties'].get('application.id') for item in inputs())
assert len({item['properties']['application.process.id'] for item in inputs()}) == 1
evaluate('[...g.children.values()][0]._slider.value=.8; [...g.children.values()][1]._slider.value=.2; g.item._slider.value=.5; true')
def mix_matches(levels):
    indexes = evaluate('[...g.children.values()].map(c=>c._streams[0].get_index())')
    by_index = {item['index']: item for item in inputs()}
    actual = [next(iter(by_index[index]['volume'].values()))['value'] / 65536 for index in indexes]
    return all(abs(a-b)<.002 for a,b in zip(actual, levels))
wait_for(lambda: mix_matches([.4,.1]), 'process master 50% with factors 80% and 20%')
time.sleep(6)
assert evaluate('g.item._slider.value===.5 && [...g.children.values()].every((c,i)=>Math.abs(c._slider.value-[.8,.2][i])<.002)')
evaluate('t._pactl.invalidate(); t._pactl.refresh(); true')
wait_for(lambda: evaluate('t._groups.size===1'), 'asynchronous process regroup')
evaluate('globalThis.g=[...t._groups.values()][0]; true')
assert evaluate('g.item._slider.value===.5 && [...g.children.values()].every((c,i)=>Math.abs(c._slider.value-[.8,.2][i])<.002)')
evaluate('[...g.children.values()][0]._slider.value=.6; true')
wait_for(lambda: mix_matches([.3,.1]), 'factor write retains master and sibling')
evaluate('g.item._slider.value=0; true')
wait_for(lambda: mix_matches([0,0]), 'process zero master')
evaluate('[...g.children.values()][0]._slider.value=.8; t._pactl.invalidate(); t._pactl.refresh(); true')
wait_for(lambda: evaluate('t._groups.size===1'), 'zero-master process regroup')
evaluate('globalThis.g=[...t._groups.values()][0]; g.item._slider.value=.5; true')
wait_for(lambda: mix_matches([.4,.1]), 'process zero restore retains edited factors')
assert evaluate('g.item._slider.value') == .5
snapshot = evaluate('({master:g.item._slider.value,children:[...g.children.values()].map(c=>({label:c._label.text,factor:c._slider.value,effective:c._streams[0].volume/65536,accessible:c._slider.accessible_name}))})')
(evidence / 'process-master-factors.json').write_text(json.dumps(snapshot, indent=2))
evaluate('Main.panel.statusArea.quickSettings.menu.open(); t.menu.open(); g.details.menu.open(); true')
time.sleep(1)
run(['gdbus','call','--session','--dest','org.gnome.Shell.Screenshot','--object-path','/org/gnome/Shell/Screenshot','--method','org.gnome.Shell.Screenshot.Screenshot','false','false',str(evidence / 'process-master-factors.png')])
evaluate('globalThis.members=[...g.streams.values()]; members[0].volume=13107; members[0].push_volume(); members[0].change_is_muted(true); members[1].volume=39322; members[1].push_volume(); members[1].change_is_muted(false); true')
time.sleep(1)
(evidence / 'before-quit.json').write_text(json.dumps(inputs(), indent=2))
pathlib.Path('/tmp/quit-browser').touch()
fixture.wait(timeout=20)
wait_for(lambda: not inputs(), 'full Vivaldi quit removes all streams')
assert evaluate('t._groups.size===0') is True
assert not any(b'/opt/vivaldi/vivaldi-bin' in p.read_bytes() for p in pathlib.Path('/proc').glob('[0-9]*/cmdline') if p.exists())
print('PASS no remaining Vivaldi browser process', flush=True)
evaluate(f"Main.extensionManager.disableExtension('{uuid}'); true")
for path in ['/tmp/quit-browser','/tmp/media-phase',str(evidence / 'browser-ready.json'),str(evidence / 'media-ready')]:
    pathlib.Path(path).unlink(missing_ok=True)
fixture = start(['node', str(pathlib.Path(__file__).with_name('vivaldiFixture.mjs'))], 'vivaldi-relaunch')
wait_for(lambda: (evidence / 'browser-ready.json').exists() and len(inputs())==2, 'same profile relaunch with two live tabs')
(evidence / 'after-relaunch-before-extension.json').write_text(json.dumps(inputs(), indent=2))
evaluate(f"Main.extensionManager.enableExtension('{uuid}'); true")
wait_for(lambda: evaluate(f'{toggle}._groups.size===1 && [...{toggle}._groups.values()][0].streams.size===2'), 'new process regroups after relaunch')
evaluate(f"globalThis.t={toggle}; globalThis.g=[...t._groups.values()][0]; t.menu.open(); g.details.menu.open(); true")
assert evaluate('g.children.size===2') is True
print('PASS relaunched group and individual controls', flush=True)
run(['mv','/usr/bin/pactl','/usr/bin/pactl-disabled'])
evaluate('t._pactl.refresh(); true')
wait_for(lambda: evaluate('t._groups.size===2 && [...t._groups.keys()].every(k=>k.startsWith("stream:"))'), 'missing pactl baseline')
run(['mv','/usr/bin/pactl-disabled','/usr/bin/pactl'])
evaluate('t._pactl.refresh(); true')
wait_for(lambda: evaluate('t._groups.size===1'), 'restored pactl regroup')
server = json.loads(run(['pactl', '--format=json', 'info']))
ambiguous = inputs()
ambiguous[0]['properties'].pop('application.process.machine_id', None)
incompatible = {**server, 'server_string': 'tcp:other-host'}
def metadata_script(info, streams):
    return ("#!/usr/bin/python3\nimport json, sys\n"
            f"print(json.dumps({streams!r} if 'list' in sys.argv else {info!r}))\n")

for label, script in [('command failure', '#!/bin/sh\nexit 1'),
                      ('invalid JSON', '#!/bin/sh\nprintf invalid'),
                      ('timeout', '#!/bin/sh\nexec sleep 10'),
                      ('oversized output', '#!/bin/sh\nhead -c 1100000 /dev/zero'),
                      ('incompatible server', metadata_script(incompatible, inputs())),
                      ('ambiguous metadata', metadata_script(server, ambiguous))]:
    run(['mv','/usr/bin/pactl','/usr/bin/pactl-real'])
    pathlib.Path('/usr/bin/pactl').write_text(script)
    pathlib.Path('/usr/bin/pactl').chmod(0o755)
    evaluate('t._pactl.refresh(); true')
    wait_for(lambda: evaluate('t._groups.size===2'), f'{label} baseline')
    pathlib.Path('/usr/bin/pactl').unlink()
    run(['mv','/usr/bin/pactl-real','/usr/bin/pactl'])
    evaluate('t._pactl.refresh(); true')
    wait_for(lambda: evaluate('t._groups.size===1'), f'{label} recovery')
pathlib.Path('/tmp/media-phase').touch()
wait_for(lambda: (evidence / 'media-ready').exists(), 'HTML audio with declared media metadata')
time.sleep(7)
(evidence / 'htmlaudio-inputs.json').write_text(json.dumps(inputs(), indent=2))
print('HTML GROUP', evaluate('({groups:t._groups.size,streams:t._streams.size,labels:[...t._groups.values()].map(g=>g.item._label.text)})'), flush=True)
pathlib.Path('/tmp/media-phase').unlink()
pathlib.Path('/tmp/webaudio-phase').touch()
wait_for(lambda: (evidence / 'webaudio-restored').exists(), 'restored Web Audio')
wait_for(lambda: evaluate('t._groups.size===1'), 'restored silent grouping')
evaluate(f"Main.extensionManager.disableExtension('{uuid}'); true")
print('PASS extension disable with live streams', flush=True)
run(['mv','/usr/bin/pactl','/usr/bin/pactl-disabled'])
evaluate(f"Main.extensionManager.enableExtension('{uuid}'); true")
wait_for(lambda: evaluate(f'{toggle}._groups.size===2 && {toggle}._pactl._timer===0'), 'startup without executable baseline')
evaluate(f"globalThis.t={toggle}; globalThis.g=[...t._groups.values()][0]; g.item._slider.value=.3; true")
wait_for(lambda: evaluate('[...g.streams.values()].every(s=>Math.abs(s.volume/65536-.3)<.01)'), 'missing executable slider through Gvc')
evaluate(f"Main.extensionManager.disableExtension('{uuid}'); true")
run(['mv','/usr/bin/pactl-disabled','/usr/bin/pactl'])
evaluate(f"Main.extensionManager.enableExtension('{uuid}'); true")
wait_for(lambda: evaluate(f'{toggle}._groups.size===1'), 'automatic detection after re-enable')
print('PASS native process grouping and fallback suite', flush=True)
for process in reversed(processes):
    if process.poll() is None:
        process.terminate()
for process in processes:
    try:
        process.wait(timeout=5)
    except subprocess.TimeoutExpired:
        process.kill()
for log in logs:
    log.close()
