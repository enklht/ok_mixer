# OK Mixer

Per-application audio control for GNOME Shell, for GNOME 50+.

OK Mixer is a clean rewrite of the now-archived GNOME Application Volume Mixer extension, focused on compatibility, simplicity, and native GNOME integration.

## Why “OK”?

Because it is meant to be... OK.

OK Mixer aims to be a simple, reliable, application volume mixer for daily use.
No giant feature set, no configurations, just quick per-application volume control that works well and stays out of the way.

The name is also short for _Oklahoma Mixer_ (オクラホマミキサー), the Japanese name for the “Turkey in the Straw” folk dance.

## Usage

Open quick settings and use the Mixer toggle to adjust per-app volumes.

Each application ID has one main row.
The mixer resolves exact desktop application IDs for names and icons when available.
Streams without an application ID can group by shared process identity.
OK Mixer automatically finds an executable `pactl` on the PATH inherited by GNOME Shell.
When available, the command supplies optional JSON metadata.
No user setting or environment opt-in is required.

It requires the standard local Pulse socket and matching host, user, and machine identity.
Streams group only when both their PID and binary match within that server context.
Explicit application IDs take priority.

Gvc continues to control volume and mute.
A missing executable, incompatible server, ambiguous metadata, or command failure keeps baseline rows and working controls.
Matching display names alone never establish a group.
Each command has a 1.5 second limit and a 1 MiB output limit.

Snapshots refresh every five seconds and after stream additions or removals.
The mixer clears cached identities when streams or server state change.
It stores no grouping or audio state on disk.
If `pactl` becomes available after extension startup, restart the extension to detect it.

Rows sort by application name, with stable identity ties.
The mixer shows an empty message when no eligible playback streams exist.

For applications with multiple streams, open Individual streams to adjust each stream.
The main slider controls the master level, M.
Each individual slider controls an independent factor, F.
The effective stream volume is M × F.
For example, master 50% with factors 80% and 20% produces effective volumes of 40% and 10%.
The individual sliders remain at 80% and 20%.
Each individual row shows both its factor and effective volume.

A new group starts at master 100%, with factors equal to current stream volumes.
Opening the mixer does not write audio levels.
At master zero, the mixer retains factors and accepts silent factor edits.
Raising the master restores that mix.
Volume adjustments preserve independent mute states, including at zero volume.
The main mute button mutes every stream unless all streams are muted.
When all streams are muted, the button unmutes every stream without changing volumes or factors.

External volume edits update the affected factor without changing siblings or the master.
Factors can exceed 100% when an external effective level exceeds the master.
The factor slider expands its range to show that value.
At zero master, a positive external volume resets master to 100% and factors to current effective levels.
This reset does not write audio or restore other streams.
A zero notification at zero master retains the factors.

New streams retain their existing effective volumes and use factors relative to the current master.
A positive stream attached at zero master uses the same reset policy.
A zero stream attached at zero master receives factor zero.
When one stream remains, its main slider controls its effective volume directly.
When a second stream arrives, master resets to 100% with factors equal to current effective levels.
These transitions do not write audio.
Temporary process regrouping retains the live master, factors, and recent volume targets.
Fallback rows still control each effective volume independently.
An external fallback edit replaces that stream’s saved factor when process grouping returns.
The mixer keeps gain state only until stream removal or extension restart.
See [master and factor behavior](docs/master-factor-controls.md) for notification handling and test evidence.

Sliders and mute buttons have accessible names.
Mute button names include the current state and the next action.
The mute action uses an icon button without visible action text.
Main rows show only the application name, for single streams and groups.
Individual stream rows show their descriptions, including `Playback`, with surrounding spaces removed.
Duplicate descriptions receive stable numbered labels, such as `Playback 1` and `Playback 2`.
Missing descriptions receive numbered labels, such as `Stream 1`.
Numbers remain assigned for the lifetime of the application group and are not reused after stream removal.
Individual controls include both the application and stream labels in their accessible names.
Use Tab to focus controls and arrow keys to adjust sliders.
Use Space or Enter to activate mute buttons and stream submenus.

See [browser stream findings](docs/browser-stream-investigation.md) for Vivaldi identity limits and a silent grouping demo.

## Development

- Entry point: `extension.js`
- Modules: `src/appVolumeSlider.js`, `src/mixerToggle.js`, `src/mixerIndicator.js`

Run the behavior tests with Node.js:

```bash
node --test --test-isolation=none tests/*.test.js
```

These tests use GNOME API substitutes.
They cover stream identity, grouping, ordering, volume and mute changes, and resource cleanup.
They do not test rendered GNOME controls or screen reader output.

`tests/gnomeSession.py` exercises a headless GNOME Shell with isolated PipeWire inside a rootless Podman container.
It requires the checkout at `/work` and a writable artifact directory at `/evidence`.
It refuses to run outside a container.
The test captures the expanded native menu with live silent streams.
See the browser stream findings for the isolated container recipe.

`tests/vivaldiFixture.mjs` supplies two real silent Vivaldi tabs for automatic process grouping.
Run it only inside an isolated test container with the native session, Vivaldi, and `/tmp/silence.wav`.
It records client metadata without changing audio property lists.
`tests/pactlSession.py` exercises automatic detection, independent factors, process regrouping, and fallback in a separate container.
It requires the checkout at `/work`, writable `/evidence`, and the Vivaldi executable at `/opt/vivaldi/vivaldi-bin`.
The harness starts GNOME Shell without an opt-in environment variable.
It tests startup with and without an executable, Gvc sliders, command failures, incompatible servers, ambiguous metadata, and recovery.
Set `OK_MIXER_TEST_EVIDENCE` to a writable directory to keep separate test evidence.
The harness stops its test services after a successful run.

## Packaging

From the repository root, create the extension package:

```bash
make pack
```

The ZIP file is `dist/ok_mixer@enklht.github.io.shell-extension.zip`.

For local testing, run this command from the repository root:

```bash
make install
```

This command builds the package and replaces the installed user copy.
Log out and log back in.
Then enable OK Mixer in the Extensions app.

## Credits

Inspired by Gnome Application Volume Mixer extension (archived): <https://github.com/mymindstorm/gnome-volume-mixer>.
It targets older GNOME Shell versions and does not work on GNOME 50.
