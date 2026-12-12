# Master and factor controls

The master controls the application group gain.
Each factor controls one stream gain relative to that master.
The effective Gvc volume equals master × factor × the normal Gvc volume maximum.
Mute remains independent of these levels.
The label policy and application identity keys remain unchanged.

## External edits and notifications

At positive master, an external volume edit changes only the affected factor.
Factors above 100% remain visible and editable through an expanded slider range.
A factor increase can amplify audio above the normal level.
The mixer does not clamp external levels or change siblings to fit a slider.

At zero master, a positive external edit resets master to 100%.
All factors then equal the currently observed effective levels.
The mixer performs no writes for this reset.
This policy replaces the retained zero-master mix because the external edit establishes a new audible level.
An external zero notification cannot express a new factor at zero master.
It therefore preserves the existing factor.

The mixer records its volume targets before Gvc receives each write.
It recognizes target echoes and recent earlier targets within three seconds.
It accepts integer rounding within two Gvc units or 0.01% of normal volume, whichever is larger.
It ignores these echoes when it calculates factors.
A different external level clears the affected stream's target history.
An external edit equal to a recent target is indistinguishable from a delayed acknowledgement during that window.
Mute notifications only refresh the interface.

## Membership and lifetime

A new group uses master 100% and factors equal to existing effective levels.
A single application stream instead uses its current effective level as the main slider value.
The transition from one stream to several resets master to 100% without audio writes.
The transition back to one stream gives that stream direct effective volume control.
This also permits recovery from a zero factor after the details submenu disappears.

A new member in an existing group receives current effective level divided by master.
At zero master, a new zero-volume member receives factor zero.
A positive member at zero triggers the external-edit reset policy.
Removal disconnects the removed member and retains other factors while the group still contains several streams.
The final removal or extension teardown disconnects all listeners and clears session state.
The mixer stores no gain state on disk.
Optional process grouping uses an automatically detected `pactl` executable.

Temporary process identity loss splits controls into fallback rows without audio writes.
The mixer retains each live stream’s master, factor, and recent volume targets in memory.
When compatible process groups return, the mixer restores those values without audio writes.
An effective volume edit in fallback replaces the affected saved factor.
An edit equal to a recent target has the same acknowledgement ambiguity described above.
A new member receives its effective volume divided by the retained master.
A positive member at zero master triggers the external-edit reset policy.

## Evidence

All 49 combined Node behavior tests pass.
They cover master multiplication, independent factors, zero-master edits, mute independence, external edits, delayed echoes, rounding, and membership changes.
The integrated tests cover the actual row and toggle modules together.
The GNOME test uses a disposable rootless container.
It uses private audio, display, D-Bus, and state directories.
Its playback clients send zero-filled audio to a null sink.
The test reads actual effective volumes through `pactl` and slider values through GNOME Shell.

The GNOME test passes with displayed master 50% and factors 80% and 20%.
The audio server reports effective levels of 39.9994% and 10.0006%.
The test also passes zero-master factor edits, mute independence, external factor 180%, zero-master external reset, live membership, and teardown.
The initial open leaves existing effective audio levels unchanged.
A reload discards session gain state and initializes factors from current effective levels.

The mixed-factor screenshot is `/tmp/ok-mixer-labels-review/master-factor-mix.png`.
The matching slider and audio snapshot is `/tmp/ok-mixer-labels-review/master-factor-levels.json`.
The successful GNOME test log is `/tmp/ok-mixer-labels-review/master-factor-run.log`.
The test evidence remains available after disposable containers and test services stop.
Screen reader speech, physical input devices, audible hardware playback, and remote audio servers remain untested.
