"""Create two silent playback streams with one explicit application ID."""

import argparse
import json
import os
import signal
import subprocess
import time


def run(*args):
    return subprocess.check_output(args, text=True, timeout=5).strip()


def stop(_signal, _frame):
    raise KeyboardInterrupt


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--seconds', type=int, default=120)
    args = parser.parse_args()
    if args.seconds < 1:
        parser.error('--seconds must be positive')
    app_id = 'org.example.OKMixerGroupingDemo'
    sink = f'ok_mixer_demo_{os.getpid()}'
    module = run('pactl', 'load-module', 'module-null-sink', f'sink_name={sink}')
    players = []
    try:
        signal.signal(signal.SIGTERM, stop)
        for number in (1, 2):
            players.append(subprocess.Popen([
                'paplay', f'--device={sink}', '--raw', '--format=s16le',
                '--rate=48000', '--channels=2', f'--property=application.id={app_id}',
                '--property=application.name=OK Mixer Silent Demo',
                f'--property=media.name=Silent stream {number}', '/dev/zero',
            ]))
        deadline = time.monotonic() + 10
        inputs = []
        while time.monotonic() < deadline:
            inputs = [item for item in json.loads(run('pactl', '--format=json', 'list', 'sink-inputs'))
                      if item['properties'].get('application.id') == app_id
                      and item['properties'].get('application.process.id') in {str(p.pid) for p in players}]
            if len(inputs) == 2:
                break
            if any(player.poll() is not None for player in players):
                raise RuntimeError('A silent player stopped before the demo started')
            time.sleep(0.1)
        if len(inputs) != 2:
            raise RuntimeError('The audio server did not expose two demo streams')
        inputs.sort(key=lambda item: item['properties']['media.name'])
        first, second = (str(item['index']) for item in inputs)
        run('pactl', 'set-sink-input-volume', first, '20%')
        run('pactl', 'set-sink-input-volume', second, '80%')
        run('pactl', 'set-sink-input-mute', second, 'yes')
        print('Two zero-filled streams use a dedicated null sink.', flush=True)
        print('Open Mixer and expand OK Mixer Silent Demo: Individual streams (2).', flush=True)
        print('The main row shows Mixed volume and Mixed mute.', flush=True)
        print('Use these commands in a second terminal:', flush=True)
        print(f'pactl set-sink-input-volume {first} 40%', flush=True)
        print(f'pactl set-sink-input-mute {second} no', flush=True)
        print(f'The demo stops after {args.seconds} seconds. Use Ctrl+C to stop it earlier.', flush=True)
        time.sleep(args.seconds)
    except KeyboardInterrupt:
        pass
    finally:
        for player in players:
            if player.poll() is None:
                player.terminate()
        for player in players:
            try:
                player.wait(timeout=3)
            except subprocess.TimeoutExpired:
                player.kill()
                player.wait(timeout=3)
        run('pactl', 'unload-module', module)
        print('Removed both demo streams and their null sink.', flush=True)


if __name__ == '__main__':
    main()
