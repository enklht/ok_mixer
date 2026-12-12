import Atk from "gi://Atk";
import Clutter from "gi://Clutter";
import GObject from "gi://GObject";
import St from "gi://St";
import { Slider } from "resource:///org/gnome/shell/ui/slider.js";

import * as PopupMenu from "resource:///org/gnome/shell/ui/popupMenu.js";

/**
 * Popup menu item that binds application streams to a volume slider.
 */
export const AppVolumeSlider = GObject.registerClass(
  class AppVolumeSlider extends PopupMenu.PopupBaseMenuItem {
    /**
     * @param {Gvc.MixerStream|Gvc.MixerStream[]} streamOrStreams - App streams.
     * @param {Gvc.MixerControl} control - Mixer control for volume normalization.
     * @param {object|null} identity - Optional application metadata.
     */
    _init(streamOrStreams, control, identity = null) {
      super._init({
        activate: false,
        hover: false,
      });
      this.track_hover = false;

      this._control = control;
      this._identity = identity;
      this._streams = [];
      this._applyingChanges = false;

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
      for (const stream of this._streams) stream.disconnectObject(this);
      this._identity = identity;
      this._streams = [...new Set(streams)];
      for (const stream of this._streams) {
        stream.connectObject(
          "notify::is-muted",
          () => this._updateVolume(),
          "notify::volume",
          () => this._updateVolume(),
          this,
        );
      }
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
     * Push slider value to the stream volume and handle auto-mute.
     */
    _onSliderChanged() {
      if (this._applyingChanges) return;
      const volume = this._slider.value * this._control.get_vol_max_norm();
      this._changeStreams(() => {
        for (const stream of this._streams) {
          stream.volume = volume;
          if (stream.is_muted !== (volume === 0))
            stream.change_is_muted(volume === 0);
          stream.push_volume();
        }
      });
    }

    /**
     * Sync UI state with the current stream volume and mute state.
     */
    _updateVolume() {
      if (this._applyingChanges) return;
      const stream = this._streams[0];
      const name = this._identity?.name?.trim() || stream?.get_name?.()?.trim() || "Application";
      const description = this._identity?.description?.trim() || stream?.get_description?.()?.trim() || "";
      const distinctDescription = description && description.toLocaleLowerCase() !== name.toLocaleLowerCase();
      const label = this._streams.length === 1 && distinctDescription
        ? `${name}: ${description}` : name;
      this._label.text = label;

      const allMuted = this._streams.length > 0 && this._streams.every(member => member.is_muted);
      const mixedMute = !allMuted && this._streams.some(member => member.is_muted);
      const mixedVolume = this._streams.some(member => member.volume !== stream.volume);
      const peak = this._streams.reduce((max, member) =>
        member.is_muted ? max : Math.max(max, member.volume), 0);
      const normalized = peak / this._control.get_vol_max_norm();
      this._slider.block_signal_handler(this._sliderChangedId);
      try {
        this._slider.value = normalized;
      } finally {
        this._slider.unblock_signal_handler(this._sliderChangedId);
      }

      const muteText = allMuted ? "Muted" : mixedMute ? "Mixed mute" : "Unmuted";
      const volumeText = mixedVolume ? "Mixed volume" : `${Math.round(normalized * 100)}%`;
      this._statusLabel.visible = this._streams.length > 1;
      this._statusLabel.text = `${volumeText} · ${muteText}`;
      this._slider.accessible_name = `${label} volume`;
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
      for (const stream of this._streams) stream.disconnectObject(this);
      this._streams = [];
      super.destroy();
    }
  },
);
