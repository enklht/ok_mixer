import GObject from "gi://GObject";
import Gvc from "gi://Gvc";

import * as Volume from "resource:///org/gnome/shell/ui/status/volume.js";
import * as PopupMenu from "resource:///org/gnome/shell/ui/popupMenu.js";
import { QuickMenuToggle } from "resource:///org/gnome/shell/ui/quickSettings.js";

import { AppVolumeSlider } from "./appVolumeSlider.js";
import { compareAppIdentities, resolveStreamIdentity } from "./appIdentity.js";
import { StreamLabels } from "./streamLabels.js";
import { PactlIdentity } from "./pactlIdentity.js";

export const MixerToggle = GObject.registerClass(
  class MixerToggle extends QuickMenuToggle {
    _init() {
      super._init({
        title: "Mixer",
        iconName: "audio-volume-high-symbolic",
      });
      this._box.get_first_child().track_hover = false;
      this.menu.setHeader("audio-volume-high-symbolic", "Volume Mixer");
      this._groups = new Map();
      this._streams = new Map();
      this._fingerprints = new Map();
      this._gainHistory = new WeakMap();
      this._control = Volume.getMixerControl();
      this._pactl = new PactlIdentity(() => this._regroup());
      this._appsSection = new PopupMenu.PopupMenuSection();
      this.menu.addMenuItem(this._appsSection);
      this._emptyItem = new PopupMenu.PopupMenuItem("No applications are playing audio", {
        reactive: false,
        can_focus: false,
      });
      this._appsSection.addMenuItem(this._emptyItem);
      this._streamAddedId = this._control.connect(
        "stream-added", this._streamAdded.bind(this));
      this._streamRemovedId = this._control.connect(
        "stream-removed", this._streamRemoved.bind(this));
      this._streamChangedId = this._control.connect("stream-changed", (_control, id) => {
        const stream = this._streams.get(id)?.streams.get(id);
        if (!stream) return;
        const fingerprint = this._fingerprint(stream);
        if (this._fingerprints.get(id) === fingerprint) return;
        this._fingerprints.set(id, fingerprint);
        this._pactl.invalidate();
        this._regroup();
      });
      this._stateChangedId = this._control.connect("state-changed", () => {
        this._pactl.invalidate();
      });
      for (const stream of this._control.get_streams())
        this._streamAdded(this._control, stream.get_id());
      this._pactl.refresh();
    }

    _streamAdded(control, id) {
      if (this._streams.has(id)) return;
      const stream = control.lookup_stream_id(id);
      if (!stream || stream.is_event_stream || !(stream instanceof Gvc.MixerSinkInput))
        return;
      this._insertStream(stream);
      this._fingerprints.set(id, this._fingerprint(stream));
      this._pactl.invalidate();
      this._pactl.refresh();
    }

    _identity(stream) {
      const identity = resolveStreamIdentity(stream);
      const process = this._pactl.identities.get(stream.get_index?.());
      if (!identity.appId && process &&
          process.name === (stream.get_name?.() || '') &&
          process.description === (stream.get_description?.() || ''))
        identity.key = process.key;
      return identity;
    }

    _fingerprint(stream) {
      return JSON.stringify([stream.get_index?.(), stream.get_application_id?.(),
        stream.get_name?.(), stream.get_description?.(), stream.get_icon_name?.()]);
    }

    _regroup() {
      // Remember the mix before temporary metadata loss splits process groups.
      // Copy acknowledgement history too: Gvc can report earlier writes later.
      for (const group of this._groups.values()) {
        const volume = group.item._volumeState;
        if (!volume) continue;
        for (const [stream, state] of volume.members) {
          const previous = this._gainHistory.get(stream);
          if (volume.members.size > 1) {
            this._gainHistory.set(stream, { master: volume.master, ...state,
              pending: [...state.pending], effective: stream.volume });
          } else if (previous && Math.abs(previous.effective - stream.volume) > Math.max(2, volume.norm / 10000) &&
              !previous.pending.some(write => Date.now() - write.time < 3000 &&
                Math.abs(write.value - stream.volume) <= Math.max(2, volume.norm / 10000))) {
            this._gainHistory.delete(stream);
          }
        }
      }
      for (const [id, group] of [...this._streams]) {
        const stream = group.streams.get(id);
        if (this._identity(stream).key !== group.identity.key) {
          this._removeStream(id);
          this._insertStream(stream);
        }
      }
      for (const group of this._groups.values()) {
        const volume = group.item._volumeState;
        if (volume && group.streams.size > 1) {
          const saved = [...group.streams.values()].map(stream => this._gainHistory.get(stream));
          const masters = new Set(saved.filter(Boolean).map(state => state.master));
          const master = masters.values().next().value;
          if (masters.size === 1 && (master > 0 ||
              [...group.streams.values()].every(stream => stream.volume === 0))) {
            volume.master = master;
            for (const [stream, state] of volume.members) {
              const previous = this._gainHistory.get(stream);
              if (previous) Object.assign(state, { factor: previous.factor,
                pending: [...previous.pending], target: previous.target });
              else state.factor = master > 0 ? stream.volume / volume.norm / master : 0;
            }
            volume.changed();
          }
        } else if (volume) {
          for (const [stream, state] of volume.members) {
            const previous = this._gainHistory.get(stream);
            if (previous) {
              state.pending = [...previous.pending];
              state.target = previous.target;
            }
          }
        }
        this._updateGroup(group);
      }
    }

    _insertStream(stream) {
      const id = stream.get_id();
      const identity = this._identity(stream);
      let group = this._groups.get(identity.key);
      if (!group) {
        group = { identity, streams: new Map(), item: null, details: null,
          children: new Map(), labels: new StreamLabels() };
        this._groups.set(identity.key, group);
      }
      group.streams.set(id, stream);
      this._streams.set(id, group);
      this._updateGroup(group);
    }

    _streamRemoved(_control, id) {
      const group = this._streams.get(id);
      const stream = group?.streams.get(id);
      if (stream) this._gainHistory.delete(stream);
      if (group?.streams.size <= 2)
        for (const member of group.streams.values()) this._gainHistory.delete(member);
      this._fingerprints.delete(id);
      this._removeStream(id);
      this._pactl.invalidate();
      this._pactl.refresh();
    }

    _removeStream(id) {
      const group = this._streams.get(id);
      if (!group) return;
      this._streams.delete(id);
      group.streams.delete(id);
      if (group.streams.size === 0) {
        group.item.destroy();
        group.details?.destroy();
        this._groups.delete(group.identity.key);
        this._sortGroups();
      } else {
        this._updateGroup(group);
      }
    }

    _updateGroup(group) {
      const streams = [...group.streams.values()].sort(
        (a, b) => a.get_id() - b.get_id());
      group.identity = { ...this._identity(streams[0]), key: group.identity.key };
      const labels = group.labels.update(streams);
      const identity = { ...group.identity,
        description: streams.length === 1 ? group.identity.description : "" };
      if (!group.item) {
        group.item = new AppVolumeSlider(streams, this._control, identity);
        this._appsSection.addMenuItem(group.item);
      } else {
        group.item.setStreams(streams, identity);
      }
      if (streams.length > 1) {
        if (!group.details) {
          group.details = new PopupMenu.PopupSubMenuMenuItem("");
          this._appsSection.addMenuItem(group.details);
        }
        group.details.label.text = `${group.identity.name}: Individual streams (${streams.length})`;
        for (const [id, child] of group.children) {
          if (!group.streams.has(id)) {
            child.destroy();
            group.children.delete(id);
          }
        }
        let index = 0;
        for (const stream of streams) {
          const id = stream.get_id();
          const name = labels.get(id);
          const childIdentity = { ...resolveStreamIdentity(stream), name,
            accessibleName: `${group.identity.name}: ${name}`, description: "" };
          let child = group.children.get(id);
          if (!child) {
            child = new AppVolumeSlider(stream, this._control, childIdentity, group.item._volumeState);
            group.children.set(id, child);
            group.details.menu.addMenuItem(child);
          } else {
            child.setStreams([stream], childIdentity);
          }
          group.details.menu.box.set_child_at_index(child.actor, index++);
        }
      } else {
        group.details?.destroy();
        group.details = null;
        group.children.clear();
      }
      this._sortGroups();
    }

    _sortGroups() {
      const groups = [...this._groups.values()].sort(
        (a, b) => compareAppIdentities(a.identity, b.identity));
      let index = 0;
      for (const group of groups) {
        this._appsSection.box.set_child_at_index(group.item.actor, index++);
        if (group.details) {
          this._appsSection.box.set_child_at_index(group.details.actor, index++);
          this._appsSection.box.set_child_at_index(group.details.menu.actor, index++);
        }
      }
      this._emptyItem.visible = groups.length === 0;
    }

    destroy() {
      this._pactl.destroy();
      this._control.disconnect(this._streamAddedId);
      this._control.disconnect(this._streamRemovedId);
      this._control.disconnect(this._streamChangedId);
      this._control.disconnect(this._stateChangedId);
      for (const group of this._groups.values()) {
        group.item.destroy();
        group.details?.destroy();
      }
      this._groups.clear();
      this._streams.clear();
      this._fingerprints.clear();
      this.menu.destroy();
      super.destroy();
    }
  },
);
