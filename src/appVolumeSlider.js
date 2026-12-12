import Atk from "gi://Atk";
import Clutter from "gi://Clutter";
import GObject from "gi://GObject";
import St from "gi://St";
import { Slider } from "resource:///org/gnome/shell/ui/slider.js";

import * as PopupMenu from "resource:///org/gnome/shell/ui/popupMenu.js";

// Session-only gain state. Gvc volumes are effective levels, independent of mute.
class GroupVolume {
  constructor(control) {
    this.norm = control.get_vol_max_norm();
    this.master = 1;
    this.members = new Map();
    this.observers = new Set();
  }

  changed() { for (const observer of this.observers) observer(); }

  setStreams(streams) {
    const wasGrouped = this.members.size > 1;
    for (const [stream] of this.members) {
      if (!streams.includes(stream)) {
        stream.disconnectObject(this);
        this.members.delete(stream);
      }
    }
    for (const stream of streams) {
      if (this.members.has(stream)) continue;
      this.members.set(stream, { factor: this.master > 0 ? stream.volume / this.norm / this.master : 0,
        pending: [], target: null });
      stream.connectObject("notify::volume", () => this.external(stream),
        "notify::is-muted", () => this.changed(), this);
    }
    if (wasGrouped !== (streams.length > 1) ||
        (this.master === 0 && streams.some(stream => stream.volume > 0))) {
      if (streams.length === 1) {
        this.master = streams[0].volume / this.norm;
        this.members.get(streams[0]).factor = 1;
      } else {
        this.rebase();
      }
    } else if (streams.length === 1 && !wasGrouped) {
      this.master = streams[0].volume / this.norm;
      this.members.get(streams[0]).factor = 1;
    }
    this.changed();
  }

  rebase() {
    this.master = 1;
    for (const [stream, state] of this.members) state.factor = stream.volume / this.norm;
  }

  external(stream) {
    const state = this.members.get(stream);
    const now = Date.now();
    state.pending = state.pending.filter(write => now - write.time < 3000);
    const same = value => Math.abs(value - stream.volume) <= Math.max(2, this.norm / 10000);
    const index = state.pending.findIndex(write => same(write.value));
    if (index < 0 && (state.target === null || !same(state.target))) {
      state.target = null;
      state.pending = [];
      if (this.members.size === 1) this.master = stream.volume / this.norm;
      else if (this.master > 0) state.factor = stream.volume / this.norm / this.master;
      else if (stream.volume > 0) this.rebase();
    }
    this.changed();
  }

  write(stream) {
    const state = this.members.get(stream);
    const value = Math.round(this.master * state.factor * this.norm);
    if (Math.abs(stream.volume - value) <= 1) return;
    state.target = value;
    state.pending = state.pending.filter(write => Date.now() - write.time < 3000);
    state.pending.push({ value, time: Date.now() });
    stream.volume = value;
    stream.push_volume();
  }

  setMaster(value) {
    this.master = value;
    for (const [stream] of this.members) this.write(stream);
    this.changed();
  }

  setFactor(stream, value) {
    this.members.get(stream).factor = value;
    this.write(stream);
    this.changed();
  }

  destroy() {
    for (const [stream] of this.members) stream.disconnectObject(this);
    this.members.clear();
    this.observers.clear();
  }
}

/**
 * Popup menu item that binds application streams to a volume slider.
 */
export const AppVolumeSlider = GObject.registerClass(
  class AppVolumeSlider extends PopupMenu.PopupBaseMenuItem {
    /**
     * @param {Gvc.MixerStream|Gvc.MixerStream[]} streamOrStreams - App streams.
     * @param {Gvc.MixerControl} control - Mixer control for volume normalization.
     * @param {object|null} identity - Optional application metadata.
     * @param {GroupVolume|null} volumeState - Shared parent state for factor rows.
     */
    _init(streamOrStreams, control, identity = null, volumeState = null) {
      super._init({
        activate: false,
        hover: false,
      });
      this.track_hover = false;

      this._control = control;
      this._identity = identity;
      this._streams = [];
      this._applyingChanges = false;
      this._ownsVolumeState = !volumeState;
      this._volumeState = volumeState || new GroupVolume(control);
      this._refresh = () => this._updateVolume();
      this._volumeState.observers.add(this._refresh);

      const icon = new St.Icon({
        icon_name: "audio-volume-high-symbolic",
        style_class: "popup-menu-icon",
      });
      this._iconButton = new St.Button({
        child: icon,
        can_focus: true,
        accessible_role: Atk.Role.TOGGLE_BUTTON,
        x_align: Clutter.ActorAlign.CENTER,
        y_align: Clutter.ActorAlign.CENTER,
        style_class: "icon-button",
      });
      this.add_child(this._iconButton);

      const vbox = new St.BoxLayout({
        orientation: Clutter.Orientation.VERTICAL,
        x_expand: true,
      });

      this._label = new St.Label({
        text: "",
        x_align: Clutter.ActorAlign.START,
        style: "min-width: 0; max-width: 20em",
      });
      vbox.add_child(this._label);

      this._statusLabel = new St.Label({ style_class: "dim-label" });
      vbox.add_child(this._statusLabel);

      this._slider = new Slider(0);
      this._slider.can_focus = true;
      this._sliderChangedId = this._slider.connect(
        "notify::value",
        this._onSliderChanged.bind(this),
      );
      this._slider.connect("drag-end", () => this._onSliderChanged());
      vbox.add_child(this._slider);

      this.add_child(vbox);

      this._iconButton.connect("clicked", () => {
        this._changeStreams(() => {
          const mute = !this._streams.every(stream => stream.is_muted);
          for (const stream of this._streams) stream.change_is_muted(mute);
        });
      });

      this.setStreams(Array.isArray(streamOrStreams) ? streamOrStreams : [streamOrStreams]);
    }

    setStreams(streams, identity = this._identity) {
      this._identity = identity;
      this._streams = [...new Set(streams)];
      if (this._ownsVolumeState) this._volumeState.setStreams(this._streams);
      this._updateVolume();
    }

    _changeStreams(change) {
      this._applyingChanges = true;
      try {
        change();
      } finally {
        this._applyingChanges = false;
        this._updateVolume();
      }
    }

    /**
     * Apply the master or factor without changing mute state.
     */
    _onSliderChanged() {
      if (this._applyingChanges) return;
      if (this._ownsVolumeState) this._volumeState.setMaster(this._slider.value);
      else this._volumeState.setFactor(this._streams[0], this._slider.value);
    }

    /**
     * Sync UI state with the current stream volume and mute state.
     */
    _updateVolume() {
      if (this._applyingChanges) return;
      const stream = this._streams[0];
      const name = this._identity?.name?.trim() || stream?.get_name?.()?.trim() || "Application";
      this._label.text = name;
      const label = this._identity?.accessibleName || name;

      const allMuted = this._streams.length > 0 && this._streams.every(member => member.is_muted);
      const mixedMute = !allMuted && this._streams.some(member => member.is_muted);
      const grouped = this._ownsVolumeState && this._streams.length > 1;
      const factor = !this._ownsVolumeState;
      const normalized = factor
        ? this._volumeState.members.get(stream)?.factor ?? 0 : this._volumeState.master;
      const percent = value => `${Math.round(value * 100)}%`;
      const effective = stream ? stream.volume / this._control.get_vol_max_norm() : 0;
      const volumeText = factor ? `Factor ${percent(normalized)} · Effective ${percent(effective)}`
        : grouped ? `Master ${percent(normalized)}` : `Volume ${percent(normalized)}`;
      this._slider.block_signal_handler(this._sliderChangedId);
      try {
        this._slider.maximum_value = Math.max(1, normalized);
        this._slider.value = normalized;
      } finally {
        this._slider.unblock_signal_handler(this._sliderChangedId);
      }

      const muteText = allMuted ? "Muted" : mixedMute ? "Mixed mute" : "Unmuted";
      this._statusLabel.visible = true;
      this._statusLabel.text = `${volumeText} · ${muteText}`;
      this._slider.accessible_name = `${label} ${factor ? "factor" : grouped ? "master" : "volume"}`;
      this._slider.get_accessible().set_description(`${volumeText}, ${muteText.toLowerCase()}`);
      this._iconButton.accessible_name = `${muteText}. ${allMuted ? "Unmute" : "Mute"} ${label}${this._streams.length > 1 ? " (all streams)" : ""}`;
      this._iconButton.get_accessible().set_description(muteText);
      for (const [state, active] of [[Atk.StateType.CHECKED, allMuted], [Atk.StateType.INDETERMINATE, mixedMute]]) {
        if (active) this._iconButton.add_accessible_state(state);
        else this._iconButton.remove_accessible_state(state);
      }
      this._iconButton.reactive = this._streams.length > 0;
      this._slider.reactive = this._streams.length > 0;

      const icon = this._iconButton.child;
      if (this._identity?.gicon) {
        icon.gicon = this._identity.gicon;
      } else {
        icon.icon_name = allMuted ? "audio-volume-muted-symbolic"
          : this._identity?.iconName || stream?.get_icon_name?.() || "audio-volume-high-symbolic";
      }
    }

    /**
     * Disconnect stream bindings.
     */
    destroy() {
      this._volumeState.observers.delete(this._refresh);
      if (this._ownsVolumeState) this._volumeState.destroy();
      this._streams = [];
      super.destroy();
    }
  },
);
