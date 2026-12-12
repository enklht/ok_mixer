# Browser stream findings

The current identity policy keeps the two reproduced Vivaldi tabs separate because neither stream supplies an application ID.
Main rows show application names, and expanded rows retain stream descriptions.
This change preserves the existing grouping keys.
No browser grouping fallback or dependency was added.

## Visible and accessible labels

The mute control is an icon button.
It does not show visible `Mute app` text.
Its accessible name states the current mute state and the next action.
For an unmuted Vivaldi row, that name is `Unmuted. Mute Vivaldi`.
After activation, the name is `Muted. Unmute Vivaldi`.

Main slider labels show only the application name for single streams and groups.
Expanded Individual streams rows show descriptions after removal of surrounding spaces.
`Playback`, `playback`, `Live Playback`, and `Playback Session` remain visible without interpretation.
Duplicate descriptions receive stable numbers, such as `Playback 1` and `Playback 2`.
Missing descriptions receive `Stream 1`, `Stream 2`, and subsequent numbers.
Assigned numbers persist for the application group lifetime, including transitions through a single remaining stream.
New streams do not reuse removed stream numbers.
Numbered labels also avoid collisions with literal descriptions such as `Playback 1`.
Individual sliders and mute buttons include the application and stream labels in their accessible names.
These formatting changes do not affect grouping keys.

## Actual Vivaldi evidence

The test used the installed Vivaldi binary with an offscreen display and a temporary profile.
The installed wrapper identifies Vivaldi as `8.3.4191.57`.
DevTools reports its engine as `Chrome/156.0.8078.151`.
Two local pages each created a Web Audio oscillator through a zero-gain node.
Both audio contexts reached `running`, and both streams were uncorked.

The audio services used private runtime sockets and a private D-Bus session.
WirePlumber hardware discovery was disabled.
The only output was a `support.null-audio-sink` node.
No extension was installed, and no owner service was restarted.
The test did not use owner browser profiles, accounts, or tabs.

Both streams supplied these values through `pactl --format=json list sink-inputs`:

```json
{
  "application.id": null,
  "application.name": "Vivaldi",
  "application.icon_name": "vivaldi",
  "media.name": "Playback",
  "application.process.binary": "vivaldi-bin"
}
```

Both records also contained the same numeric `application.process.id`.
Their Pulse sink-input indexes were `55` and `61`.
Their Pulse client indexes were `54` and `60`.
Different client indexes therefore do not imply different browser applications.
The process ID belonged to the private browser audio service.

The native `pw-dump` records contained the same process fields.
Their PipeWire node IDs were `50` and `56`, with `object.serial` values of `55` and `61`.
Native node IDs and Pulse sink-input indexes are different identifiers.
This observed serial correspondence is not a portable join contract.

Discord playback was not reproduced.
The owner report establishes a generic description, but it does not establish Discord process identity or packaging behavior.
These results also do not establish metadata for Flatpak, remote audio servers, or every Vivaldi media path.

## Gvc identity and optional metadata

Gvc, the GNOME volume control library, exposes selected stream fields.
Its public stream API includes `get_application_id()`, `get_name()`, `get_description()`, `get_icon_name()`, and `get_index()`.
It does not expose a process ID, process binary, or Pulse client index.
See the [Gvc stream API](https://github.com/GNOME/libgnome-volume-control/blob/master/gvc-mixer-stream.h).

Gvc takes the application ID from the stream's `application.id` property.
It takes the name from its client record and the description from the sink-input name.
The Pulse sink-input index reaches the stream constructor.
See [Gvc sink-input updates](https://github.com/GNOME/libgnome-volume-control/blob/master/gvc-mixer-control.c#L1637-L1699).

`get_id()` returns a Gvc serial, while `get_index()` returns the Pulse index.
See the [Gvc identifier implementation](https://github.com/GNOME/libgnome-volume-control/blob/master/gvc-mixer-stream.c#L111-L143).
An optional Pulse metadata snapshot can join records through `get_index()` on the same audio server.
It must not join through `get_id()` or raw PipeWire node IDs.

The smallest optional approach is an asynchronous `pactl --format=json list sink-inputs` snapshot.
This source already supplies the extra fields, so native PipeWire access is unnecessary for this case.
Keep this proposal separate from the display change.
No metadata subprocess or dependency was added here.

For a future implementation, use bounded subprocess time and output.
Cache results per audio server and live stream generation.
Invalidate them when streams disappear or the server reconnects.
Discard results for replaced streams, and handle delayed responses and reused indexes.
Coalesce refreshes around stream changes instead of each volume notification.
Keep Gvc as the source for volume and mute control.

An explicit application ID must retain priority.
For unidentified streams, equal process IDs and binaries can support a conservative process-level group within the same machine and session scope.
Remote servers require an unambiguous scope before that fallback is safe.
Treat missing fields, disagreement, or failed metadata retrieval as separate streams.
Retain individual controls within any resulting group.
Process grouping does not combine separate browser instances or profiles automatically.

A common display name, icon, or Electron binary alone does not establish app identity.
Desktop name matching and browser allowlists do not repair the missing identity evidence.
The existing per-stream fallback therefore remains appropriate without the optional metadata layer.

## Distinguish the loaded build

Both old and new builds use icon-only mute controls.
The absence of visible `Mute` text does not identify the loaded build.
The UUID and metadata currently contain no unique build revision.

In the terminal on the GNOME desktop, inspect the installed extension path:

```bash
gnome-extensions info ok_mixer@enklht.github.io
```

Compare the source files under that reported path with this checkout.
The grouped build contains `src/appIdentity.js`, `_groups` in `src/mixerToggle.js`, and `Individual streams` submenu text.
The earlier implementation uses `_sliderItems` and one row per stream.
The stream label implementation additionally contains `src/streamLabels.js`.
Installed files alone do not prove which JavaScript GNOME Shell loaded.

On the GNOME desktop, open Looking Glass with `Alt+F2`, then `lg`.
Use its evaluator to inspect the loaded object:

```javascript
(() => {
  const t = Main.extensionManager.lookup('ok_mixer@enklht.github.io')?.stateObj?._indicator?._toggle;
  return JSON.stringify({enabled: !!t, groupedBuild: t?._groups instanceof Map, legacyBuild: !!t?._sliderItems});
})()
```

For the grouped build, `groupedBuild` is `true`.
For the earlier implementation, `legacyBuild` is `true`.
If the extension is disabled, both fields are false.
The explicit-ID demo below provides a visible behavioral distinction.

## Narrow diagnostics on the affected machine

Compare each stream's Gvc ID, Pulse index, application ID, client display name, and icon.
Use `get_index()` for the Pulse index.
Do not substitute `get_id()`.
For optional metadata, also compare the process ID, binary, Pulse client index, and presence of a Flatpak ID.
Report whether the two process identities match within the same machine and session scope.
Do not share machine IDs, hostnames, user names, session identifiers, or media titles.

This read-only command prints a narrow Pulse snapshot without media titles or machine identity:

```bash
pactl --format=json list sink-inputs | python3 -c '
import json, sys
for item in json.load(sys.stdin):
    p = item.get("properties", {})
    keys = ["application.id", "application.name", "application.icon_name", "application.process.id", "application.process.binary", "flatpak.app-id"]
    print(json.dumps({"index": item["index"], "client": item.get("client"),
        "identity": {k: p.get(k) for k in keys},
        "generic_playback": p.get("media.name", "").strip().lower() == "playback"}))
'
```

If both application IDs match, the grouped build must show one main row with individual stream access.
If both IDs are missing, two rows match the current policy.
If the IDs differ, retain separate rows until the identity difference is understood.

## Copyable silent grouping demo

The GNOME desktop needs `python3`, `pactl`, and `paplay` for this demo.
From this checkout, run:

```bash
python3 tests/silentGroupingDemo.py --seconds 120
```

The script creates a dedicated null sink and two zero-filled playback streams.
Both streams use `application.id=org.example.OKMixerGroupingDemo`.
It does not change the default sink or control existing streams.
The grouped build shows one `OK Mixer Silent Demo` main row and `Individual streams (2)`.
The detail rows are `Silent stream 1` and `Silent stream 2`.
The initial volumes are 20% and 80%, with the second stream muted.
The main row shows `Master 100%` and `Mixed mute`.
The individual rows show factors of 20% and 80%, with the same effective volumes.

Use the two stream commands that the script prints in a second terminal.
Use the main slider or mute icon to control both demo streams.
Use the expanded controls to change either stream alone.
Use `Ctrl+C` to stop early.
The script also stops automatically after the requested duration.
Its cleanup terminates both players and unloads only its own null sink.
The stream bytes remain silent even if a user changes their routing.

## Evidence and limits

All 36 Node behavior tests pass, including literal descriptions, stable numbering, accessible context, and individual access after grouping.
The private audio test exercised normal and interrupted demo cleanup.
Both runs removed their streams and null sinks.

From the checkout, run the behavior tests:

```bash
node --test --test-isolation=none --test-reporter=spec tests/*.test.js
```

The headless GNOME test uses a rootless Podman container without host display, audio, or D-Bus sockets.
The container owns HOME, XDG configuration, data, cache, state, and runtime directories.
Private D-Bus services and PipeWire run inside that container.
Silent playback clients use a dedicated null sink.
The test uses the packaged extension through its normal entry point.
It asserts app-only main labels, expanded descriptions, accessible context, and stable duplicate numbering.
It also exercises grouping, volume, mute, native slider key handling, and stream removal.
The screenshot comes from GNOME Shell with the actual menu expanded.
Screen reader speech and physical keyboard input remain untested.

## Isolated rendered test recipe

Run these commands from the checkout on a host with rootless Podman.
The container receives only the checkout and artifact directory as host mounts.
All desktop and audio services run inside the container.
The recipe keeps the named container for later review.
If the container already exists, use the retest commands below.

```bash
mkdir -p /tmp/ok-mixer-labels-review
podman run -d --name ok-mixer-labels-review --network=private --security-opt label=disable \
  -v "$PWD":/work:ro -v /tmp/ok-mixer-labels-review:/evidence:rw \
  -e HOME=/root -e XDG_CONFIG_HOME=/root/.config -e XDG_DATA_HOME=/root/.local/share \
  -e XDG_CACHE_HOME=/root/.cache -e XDG_STATE_HOME=/root/.local/state \
  -e XDG_RUNTIME_DIR=/tmp/ok-mixer-runtime registry.fedoraproject.org/fedora:44 sleep infinity
podman exec ok-mixer-labels-review dnf -y install gnome-shell gjs dbus-daemon pipewire \
  pipewire-pulseaudio wireplumber mesa-dri-drivers python3 python3-dbusmock pulseaudio-utils unzip zip
podman exec ok-mixer-labels-review mkdir -p /evidence/dist /run/dbus /tmp/ok-mixer-runtime \
  /root/.local/share/gnome-shell/extensions/ok_mixer@enklht.github.io
podman exec ok-mixer-labels-review chmod 700 /tmp/ok-mixer-runtime
podman exec ok-mixer-labels-review dbus-daemon --system --fork
podman exec ok-mixer-labels-review gnome-extensions pack /work --extra-source=src --out-dir=/evidence/dist --force
podman exec ok-mixer-labels-review unzip -oq /evidence/dist/ok_mixer@enklht.github.io.shell-extension.zip \
  -d /root/.local/share/gnome-shell/extensions/ok_mixer@enklht.github.io
podman exec ok-mixer-labels-review dbus-run-session python3 /work/tests/gnomeSession.py
podman stop ok-mixer-labels-review
```

The screenshot is `/tmp/ok-mixer-labels-review/app-and-stream-labels.png` on the host.
The rendered label snapshot is `/tmp/ok-mixer-labels-review/rendered-labels.json`.
The package is `/tmp/ok-mixer-labels-review/dist/ok_mixer@enklht.github.io.shell-extension.zip`.

For a retest, start the retained container.
Remove its stale system bus PID file before starting the private bus.
Repackage the checkout before the next test.

```bash
podman start ok-mixer-labels-review
podman exec ok-mixer-labels-review rm -f /run/dbus/pid
podman exec ok-mixer-labels-review dbus-daemon --system --fork
podman exec ok-mixer-labels-review gnome-extensions pack /work --extra-source=src --out-dir=/evidence/dist --force
podman exec ok-mixer-labels-review unzip -oq /evidence/dist/ok_mixer@enklht.github.io.shell-extension.zip \
  -d /root/.local/share/gnome-shell/extensions/ok_mixer@enklht.github.io
podman exec ok-mixer-labels-review dbus-run-session python3 /work/tests/gnomeSession.py
podman stop ok-mixer-labels-review
```

## Earlier host-only investigation

An initial isolation mistake omitted `XDG_STATE_HOME` for private WirePlumber processes.
Those processes shared the owner's saved WirePlumber state directory.
The test null sink reached the saved default history and stream properties.
A guarded cleanup removed that sink and restored the previous default history from the stored stack.
Backups remain under `/tmp/ok-mixer-browser-evidence/state-before-cleanup`.
Later tests used a private state directory.
Existing Vivaldi state entries can also reflect those initial test writes, and their previous values are unavailable.
No further owner state changes were attempted.
The runtime audio server, browser profile, desktop controls, and extension installation remained separate.
