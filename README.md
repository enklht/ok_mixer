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
