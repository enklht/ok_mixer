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
Streams without an application ID keep separate rows, even when their names match.

An optional local experiment can group these streams by shared process identity.
Start GNOME Shell with `OK_MIXER_PACTL=1` in its environment to enable this experiment.
The experiment uses `pactl` JSON metadata when the command is available.
It requires the standard local Pulse socket and matching host, user, and machine identity.
Streams group only when both their PID and binary match within that server context.
Explicit application IDs take priority.

Gvc continues to control volume and mute.
Missing metadata or command failures keep individual rows.
Each command has a 1.5 second limit and a 1 MiB output limit.

Snapshots refresh every five seconds and after stream additions or removals.
The experiment clears cached identities when streams or server state change.
Remove the environment variable and restart the extension to restore baseline behavior.

Rows sort by application name, with stable identity ties.
The mixer shows an empty message when no eligible playback streams exist.

For applications with multiple streams, open Individual streams to adjust each stream.
The main slider shows the highest unmuted stream volume.
The row shows mixed volume and mute states when member streams differ.
An explicit main slider adjustment sets every stream to the same absolute volume.
Zero volume mutes every stream, and a positive adjustment unmutes every stream.
The main mute button mutes every stream unless all streams are muted.
When all streams are muted, the button unmutes every stream without changing their stored volumes.
External volume and mute changes update the controls without changing other streams.

Sliders and mute buttons have accessible names.
Mute button names include the current state and the next action.
Use Tab to focus controls and arrow keys to adjust sliders.
Use Space or Enter to activate mute buttons and stream submenus.

## Development

- Entry point: `extension.js`
- Modules: `src/appVolumeSlider.js`, `src/mixerToggle.js`, `src/mixerIndicator.js`

Run the behavior tests with Node.js:

```bash
node --test tests/*.test.js
```

These tests use GNOME API substitutes.
They cover stream identity, grouping, ordering, volume and mute changes, and resource cleanup.
They do not test rendered GNOME controls or screen reader output.

`tests/gnomeSession.py` exercises a headless GNOME Shell with isolated PipeWire inside a disposable Podman container.
It requires the checkout at `/work` and a writable artifact directory at `/evidence`.
It refuses to run outside a container.

`tests/vivaldiFixture.mjs` supplies two real silent Vivaldi tabs for the optional experiment.
Run it only inside an isolated test container with the native session, Vivaldi, and `/tmp/silence.wav`.
It records client metadata without changing audio property lists.
`tests/pactlSession.py` exercises the experiment in a separate container and retains its session for review.
It requires the checkout at `/work`, writable `/evidence`, and the Vivaldi executable at `/opt/vivaldi/vivaldi-bin`.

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
