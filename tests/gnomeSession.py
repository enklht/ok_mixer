import ast
import json
import os
import pathlib
import subprocess
import time
import wave

if not pathlib.Path('/run/.containerenv').is_file():
    raise SystemExit('Run this test inside a disposable Podman container with /work read-only and /evidence writable.')

evidence = pathlib.Path('/evidence')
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

def wait_for(predicate, message, timeout=45):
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

uuid = 'ok_mixer@enklht.github.io'
toggle = f"Main.extensionManager.lookup('{uuid}').stateObj._indicator._toggle"
group = f"{toggle}._groups.get('app:org.example.Player')"
try:
    applications = pathlib.Path('/root/.local/share/applications')
    applications.mkdir(parents=True, exist_ok=True)
    for app_id in ['org.example.Player', 'org.other.Player']:
        (applications / f'{app_id}.desktop').write_text(
            '[Desktop Entry]\nType=Application\nName=Test Player\nExec=true\nIcon=audio-x-generic\n')
    start(['python3', '-m', 'dbusmock', '--system', '-t', 'logind'], 'logind')
    time.sleep(1)
    run(['gdbus', 'call', '--system', '--dest', 'org.freedesktop.login1',
         '--object-path', '/org/freedesktop/login1', '--method', 'org.freedesktop.DBus.Mock.AddSession',
         'test', 'seat0', '0', 'root', 'true'])
    start(['pipewire'], 'pipewire')
    start(['pipewire-pulse'], 'pipewire-pulse')
    start(['wireplumber'], 'wireplumber')
    wait_for(lambda: run(['pactl', 'info']), 'isolated audio server')
    run(['pactl', 'load-module', 'module-null-sink', 'sink_name=test-output'])
    run(['gsettings', 'set', 'org.gnome.shell', 'enabled-extensions', f"['{uuid}']"])
    shell = start(['gnome-shell', '--headless', '--wayland', '--virtual-monitor',
                   '1280x720', '--unsafe-mode'], 'gnome-shell')
    wait_for(lambda: evaluate('true'), 'Shell D-Bus evaluation')
    evaluate(f"Main.extensionManager.enableExtension('{uuid}')")
    wait_for(lambda: evaluate(f"Boolean({toggle})"), 'normal extension entry point')
    assert evaluate(f'{toggle}._emptyItem.visible') is True
    print('PASS empty state', flush=True)
    with wave.open('/tmp/silence.wav', 'w') as wav:
        wav.setparams((1, 2, 48000, 0, 'NONE', 'not compressed'))
        wav.writeframes(bytes(48000 * 2 * 120))
    players = []
    for index in range(2):
        players.append(start(['paplay', '--device=test-output',
                              '--property=application.id=org.example.Player',
                              '--property=application.name=Player',
                              f'--property=media.name=Track {index + 1}', '/tmp/silence.wav'], f'player-{index}'))
    wait_for(lambda: evaluate(f'{group}?.streams.size === 2'), 'two live playback streams group')
    evaluate(f"Main.panel.statusArea.quickSettings.menu.open(); {toggle}.menu.open(); {group}.details.menu.open(); true")
    assert evaluate(f'{group}.details.menu.isOpen') is True
    assert evaluate(f'{group}.details.menu.box.get_children().length') == 2
    print('PASS real menu construction and group expansion', flush=True)
    collision = start(['paplay', '--device=test-output', '--property=application.id=org.other.Player',
                       '--property=application.name=Other Player', '/tmp/silence.wav'], 'collision')
    wait_for(lambda: evaluate(f'{toggle}._groups.size === 2'), 'same-name desktop identity collision')
    assert evaluate(f"[...{toggle}._groups.values()].every(g => g.identity.name === 'Test Player')") is True
    assert evaluate(f"{group}.identity.gicon !== null") is True
    assert evaluate(f"{toggle}._appsSection.box.get_children()[0] === {group}.item.actor") is True
    print('PASS exact desktop names, icons, and stable tie ordering', flush=True)
    collision.terminate()
    collision.wait(timeout=5)
    wait_for(lambda: evaluate(f'{toggle}._groups.size === 1'), 'collision stream removal')
    evaluate(f"globalThis.testStreams = [...{group}.streams.values()]; testStreams[0].volume=13107; testStreams[0].push_volume(); testStreams[0].change_is_muted(false); testStreams[1].volume=52429; testStreams[1].push_volume(); testStreams[1].change_is_muted(true); true")
    wait_for(lambda: evaluate(f"{group}.item._statusLabel.text.includes('Mixed mute') && {group}.item._statusLabel.text.includes('Mixed volume')"), 'external mixed states')
    accessible = evaluate(f"({{slider:{group}.item._slider.accessible_name, button:{group}.item._iconButton.accessible_name, role:{group}.item._iconButton.accessible_role, focus:{group}.item._slider.can_focus, value:{group}.item._slider.value}})")
    assert 'Mixed mute' in accessible['button'] and 'Mute' in accessible['button']
    assert accessible['slider'] and accessible['focus']
    assert abs(accessible['value'] - .2) < .01
    print('PASS accessible names, state, action, focus, and peak', accessible, flush=True)
    assert evaluate(f"(async () => {{ const {{default: Atk}} = await import('gi://Atk'); return {group}.item._iconButton.get_accessible().ref_state_set().contains_state(Atk.StateType.INDETERMINATE); }})()") is True
    print('PASS native mixed accessibility state', flush=True)
    try:
        time.sleep(1)
        print('SCREENSHOT', run(['gdbus', 'call', '--session', '--dest', 'org.gnome.Shell.Screenshot',
              '--object-path', '/org/gnome/Shell/Screenshot', '--method',
              'org.gnome.Shell.Screenshot.Screenshot', 'false', 'false', '/evidence/mixer-menu.png']), flush=True)
    except Exception as error:
        print('SCREENSHOT LIMIT', str(error), flush=True)
    evaluate(f'{group}.item._slider.value=.4; true')
    wait_for(lambda: evaluate("testStreams.every(s => Math.abs(s.volume/65536-.4)<.01 && !s.is_muted)"), 'absolute group edits')
    evaluate(f"(async () => {{ const {{default: Clutter}} = await import('gi://Clutter'); {group}.item._slider.vfunc_key_press_event({{get_key_symbol: () => Clutter.KEY_Right}}); return true; }})()")
    wait_for(lambda: evaluate('testStreams.every(s => Math.abs(s.volume/65536-.5)<.01)'), 'native slider arrow key handler')
    evaluate('testStreams[0].volume=13107; testStreams[0].push_volume(); true')
    wait_for(lambda: evaluate(f"{group}.item._statusLabel.text.includes('Mixed volume')"), 'mixed volumes before equal-value interaction')
    evaluate(f"{group}.item._slider.emit('drag-end'); true")
    wait_for(lambda: evaluate('testStreams.every(s => Math.abs(s.volume/65536-.5)<.01)'), 'explicit equal-value group edit')
    sink_inputs = json.loads(run(['pactl', '--format=json', 'list', 'sink-inputs']))
    external_index = str(sink_inputs[0]['index'])
    run(['pactl', 'set-sink-input-volume', external_index, '30%'])
    wait_for(lambda: evaluate(f"{group}.item._statusLabel.text.includes('Mixed volume') && testStreams.some(s => Math.abs(s.volume/65536-.3)<.01)"), 'external pactl volume change')
    run(['pactl', 'set-sink-input-mute', external_index, 'yes'])
    wait_for(lambda: evaluate(f"{group}.item._iconButton.accessible_name.includes('Mixed mute')"), 'external pactl mute change')
    evaluate(f"{group}.item._iconButton.emit('clicked', 1); true")
    wait_for(lambda: evaluate('testStreams.every(s => s.is_muted)'), 'group mute')
    evaluate(f"{group}.item._iconButton.emit('clicked', 1); true")
    wait_for(lambda: evaluate('testStreams.every(s => !s.is_muted)'), 'group unmute')
    evaluate(f"globalThis.testMaster = {group}.item; {group}.item._slider.grab_key_focus(); true")
    players[0].terminate()
    players[0].wait(timeout=5)
    wait_for(lambda: evaluate(f'{group}?.streams.size === 1 && {group}.details === null'), 'many to one transition')
    assert evaluate(f'{group}.item === testMaster') is True
    players[1].terminate()
    players[1].wait(timeout=5)
    wait_for(lambda: evaluate(f'{toggle}._groups.size === 0 && {toggle}._emptyItem.visible'), 'one to zero transition')
    evaluate(f"Main.extensionManager.disableExtension('{uuid}'); true")
    print('PASS extension disable after stream teardown', flush=True)
except Exception:
    try:
        print('FAILURE STATE', evaluate(f"({{streams:typeof testStreams === 'undefined' ? [] : testStreams.map(s => ({{volume:s.volume,muted:s.is_muted}})),status:{group}?.item._statusLabel.text}})"), flush=True)
    except Exception as error:
        print('FAILURE STATE unavailable', str(error), flush=True)
    raise
finally:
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
