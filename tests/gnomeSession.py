import ast
import json
import os
import pathlib
import subprocess
import time
import wave

if not pathlib.Path('/run/.containerenv').is_file():
    raise SystemExit('Run this test inside a Podman container with /work read-only and /evidence writable.')

evidence = pathlib.Path(os.environ.get('OK_MIXER_TEST_EVIDENCE', '/evidence'))
evidence.mkdir(parents=True, exist_ok=True)
runtime = pathlib.Path('/tmp/ok-mixer-runtime')
runtime.mkdir(mode=0o700, exist_ok=True)
os.environ.update(HOME='/root', XDG_CONFIG_HOME='/root/.config',
                  XDG_DATA_HOME='/root/.local/share', XDG_CACHE_HOME='/root/.cache',
                  XDG_STATE_HOME='/root/.local/state', XDG_RUNTIME_DIR=str(runtime),
                  PULSE_SERVER=f'unix:{runtime}/pulse/native', PIPEWIRE_REMOTE='pipewire-0',
                  LIBGL_ALWAYS_SOFTWARE='1',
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
    run(['gsettings', 'set', 'org.gnome.desktop.notifications', 'show-banners', 'false'])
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
                              f'--property=media.name={"Playback" if index == 0 else "Evening radio"}',
                              '/tmp/silence.wav'], f'player-{index}'))
        wait_for(lambda: evaluate(f'{group}?.streams.size === {index + 1}'), f'ordered fixture stream {index}')
    wait_for(lambda: evaluate(f'{group}?.streams.size === 2'), 'two live playback streams group')
    evaluate(f"Main.panel.statusArea.quickSettings.menu.open(); {toggle}.menu.open(); {group}.details.menu.open(); true")
    assert evaluate(f'{group}.details.menu.isOpen') is True
    assert evaluate(f'{group}.details.menu.box.get_children().length') == 2
    print('PASS real menu construction and group expansion', flush=True)
    assert evaluate(f'{group}.item._label.text') == 'Test Player'
    assert evaluate(f'[...{group}.children.values()].map(c => c._label.text)') == ['Playback', 'Evening radio']
    assert evaluate(f'[...{group}.children.values()].map(c => c._slider.accessible_name)') == [
        'Test Player: Playback factor', 'Test Player: Evening radio factor']
    print('PASS app-only main row, literal descriptions, and accessible app/stream context', flush=True)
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
    evaluate(f"globalThis.testStreams = [...{group}.streams.values()]; true")
    indexes = evaluate('testStreams.map(s => s.get_index())')

    def actual_levels():
        inputs = json.loads(run(['pactl', '--format=json', 'list', 'sink-inputs']))
        by_index = {item['index']: item for item in inputs}
        return [next(iter(by_index[index]['volume'].values()))['value'] / 65536 for index in indexes]

    def actual_levels_single():
        inputs = json.loads(run(['pactl', '--format=json', 'list', 'sink-inputs']))
        return next(iter(inputs[0]['volume'].values()))['value'] / 65536

    def expect_levels(expected, message):
        return wait_for(lambda: all(abs(a - b) < .002 for a, b in zip(actual_levels(), expected)), message)

    def external(index, percent):
        run(['pactl', 'set-sink-input-volume', str(index), f'{percent}%'])

    for index in indexes:
        run(['pactl', 'set-sink-input-mute', str(index), 'no'])
    wait_for(lambda: evaluate('testStreams.every(s => !s.is_muted)'), 'known unmuted fixture')
    external(indexes[0], 80)
    external(indexes[1], 20)
    wait_for(lambda: evaluate(f"[...{group}.children.values()].every((c,i) => Math.abs(c._slider.value-[.8,.2][i])<.002)"), 'external levels become factors at master 100%')
    evaluate(f'{group}.item._slider.value=.5; true')
    expect_levels([.4, .1], 'master 50% produces real 40% and 10%')
    time.sleep(.5)
    factors = evaluate(f'[...{group}.children.values()].map(c => c._slider.value)')
    assert all(abs(a-b)<.002 for a,b in zip(factors,[.8,.2]))
    evaluate(f'Main.overview.hide(); Main.panel.statusArea.quickSettings.menu.open(); {toggle}.menu.open(); {group}.details.menu.open(); true')
    time.sleep(2)
    snapshot = evaluate(f'({{master:{group}.item._slider.value,status:{group}.item._statusLabel.text,children:[...{group}.children.values()].map(c => ({{text:c._label.text,value:c._slider.value,status:c._statusLabel.text,accessible:c._slider.accessible_name}}))}})')
    snapshot['actual_levels'] = actual_levels()
    (evidence / 'master-factor-levels.json').write_text(json.dumps(snapshot, indent=2) + '\n')
    screenshot = run(['gdbus', 'call', '--session', '--dest', 'org.gnome.Shell.Screenshot',
          '--object-path', '/org/gnome/Shell/Screenshot', '--method',
          'org.gnome.Shell.Screenshot.Screenshot', 'false', 'false', str(evidence / 'master-factor-mix.png')])
    assert screenshot.startswith('(true,') and (evidence / 'master-factor-mix.png').stat().st_size > 0
    print('SCREENSHOT', screenshot, snapshot, flush=True)
    # Reload with existing levels. Initial construction must not push audio changes.
    before = actual_levels()
    evaluate(f"globalThis.oldVolumeState = {group}.item._volumeState; Main.extensionManager.disableExtension('{uuid}'); true")
    assert evaluate('oldVolumeState.members.size === 0 && oldVolumeState.observers.size === 0') is True
    evaluate(f"Main.extensionManager.enableExtension('{uuid}'); true")
    wait_for(lambda: evaluate(f'{group}?.streams.size === 2'), 'reopen with existing streams')
    assert actual_levels() == before
    assert evaluate(f'{group}.item._slider.value') == 1
    print('PASS initial open preserves actual audio', before, flush=True)
    assert all(abs(a-b)<.002 for a,b in zip(evaluate(f'[...{group}.children.values()].map(c => c._slider.value)'), before))
    evaluate(f'[...{group}.children.values()][0]._slider.value=.8; [...{group}.children.values()][1]._slider.value=.2; {group}.item._slider.value=.5; true')
    expect_levels([.4, .1], 'mix after reopen')
    evaluate(f'[...{group}.children.values()][0]._slider.value=.6; true')
    expect_levels([.3, .1], 'one factor changes only its effective stream')
    assert evaluate(f'{group}.item._slider.value') == .5
    run(['pactl', 'set-sink-input-mute', str(indexes[1]), 'yes'])
    wait_for(lambda: evaluate(f"{group}.item._iconButton.accessible_name.includes('Mixed mute')"), 'independent external mute')
    evaluate(f'{group}.item._slider.value=0; true')
    expect_levels([0, 0], 'zero master silences both streams')
    evaluate(f'[...{group}.children.values()][0]._slider.value=.3; true')
    expect_levels([0, 0], 'factor edit at zero remains silent')
    evaluate(f'{group}.item._slider.value=.5; true')
    expect_levels([.15, .1], 'raising master restores edited mix')
    assert evaluate('testStreams.map(s => s.is_muted)') == [False, True]
    time.sleep(3.1)  # Outside the bounded acknowledgement history.
    external(indexes[0], 90)
    wait_for(lambda: evaluate(f'Math.abs([...{group}.children.values()][0]._slider.value-1.8)<.002'), 'external level above master exposes factor 180%')
    expect_levels([.9, .1], 'external edit leaves sibling unchanged')
    assert evaluate(f'{group}.item._slider.value') == .5
    evaluate(f'{group}.item._slider.value=0; true')
    expect_levels([0, 0], 'zero before external rebase')
    external(indexes[0], 30)
    wait_for(lambda: evaluate(f'{group}.item._slider.value === 1'), 'positive external edit at zero rebases master')
    expect_levels([.3, 0], 'external rebase does not write siblings')
    evaluate(f"{group}.item._iconButton.emit('clicked', 1); true")
    wait_for(lambda: evaluate('testStreams.every(s => s.is_muted)'), 'group mute')
    evaluate(f"{group}.item._iconButton.emit('clicked', 1); true")
    wait_for(lambda: evaluate('testStreams.every(s => !s.is_muted)'), 'group unmute')
    duplicate = start(['paplay', '--device=test-output', '--property=application.id=org.example.Player',
                       '--property=application.name=Player', '--property=media.name=Playback',
                       '/tmp/silence.wav'], 'duplicate')
    wait_for(lambda: evaluate(f'{group}?.streams.size === 3'), 'live attach')
    expect_levels([.3, 0], 'live attach leaves existing audio unchanged')
    assert evaluate(f'[...{group}.children.values()].map(c => c._label.text)') == [
        'Playback 1', 'Evening radio', 'Playback 2']
    duplicate.terminate()
    duplicate.wait(timeout=5)
    wait_for(lambda: evaluate(f'{group}?.streams.size === 2'), 'duplicate removal')
    assert evaluate(f'[...{group}.children.values()][0]._label.text') == 'Playback 1'
    evaluate(f'{group}.item._slider.value=.4; true')
    expect_levels([.12, 0], 'master retains factors after membership update')
    evaluate(f"(async () => {{ const {{default: Clutter}} = await import('gi://Clutter'); {group}.item._slider.vfunc_key_press_event({{get_key_symbol: () => Clutter.KEY_Right}}); return true; }})()")
    expect_levels([.15, 0], 'native master arrow key handler')
    evaluate(f'globalThis.testMaster = {group}.item; true')
    players[0].terminate()
    players[0].wait(timeout=5)
    wait_for(lambda: evaluate(f'{group}?.streams.size === 1 && {group}.details === null'), 'many to one transition')
    assert evaluate(f'{group}.item === testMaster') is True
    assert evaluate(f'{group}.item._label.text') == 'Test Player'
    assert evaluate(f'{group}.item._slider.accessible_name') == 'Test Player volume'
    evaluate(f'{group}.item._slider.value=.35; true')
    wait_for(lambda: abs(actual_levels_single() - .35) < .002, 'single app control after transition')
    players[1].terminate()
    players[1].wait(timeout=5)
    wait_for(lambda: evaluate(f'{toggle}._groups.size === 0 && {toggle}._emptyItem.visible'), 'one to zero transition')
    evaluate(f"Main.extensionManager.disableExtension('{uuid}'); true")
    print('PASS extension disable after stream teardown', flush=True)
except Exception:
    try:
        print('FAILURE STATE', evaluate(f"({{labels:[...({group}?.children.values() || [])].map(c=>({{text:c._label.text,name:c._streams[0].get_description()}})),streams:typeof testStreams === 'undefined' ? [] : testStreams.map(s => ({{volume:s.volume,muted:s.is_muted}})),status:{group}?.item._statusLabel.text}})"), flush=True)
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
