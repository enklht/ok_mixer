const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { test } = require("node:test");
const vm = require("node:vm");

class Actor {
  constructor(properties = {}) {
    this.children = [];
    this.signals = new Map();
    this.states = new Set();
    Object.assign(this, properties);
  }
  add_child(child) { this.children.push(child); }
  connect(signal, callback) {
    const id = this.signals.size + 1;
    this.signals.set(id, { signal, callback, blocked: false });
    return id;
  }
  emit(signal) {
    for (const handler of this.signals.values())
      if (handler.signal === signal && !handler.blocked) handler.callback(this);
  }
  block_signal_handler(id) { this.signals.get(id).blocked = true; }
  unblock_signal_handler(id) { this.signals.get(id).blocked = false; }
  add_accessible_state(state) { this.states.add(state); }
  remove_accessible_state(state) { this.states.delete(state); }
  get_accessible() { return { set_description: text => { this.description = text; } }; }
  grab_key_focus() { focusedActor = this; }
}

let focusedActor = null;
class MenuItem extends Actor {
  constructor(...args) { super(); this._init(...args); }
  _init(properties) { Object.assign(this, properties); }
  destroy() { this.destroyed = true; }
}
class Slider extends Actor {
  constructor(value) { super({ can_focus: true }); this.value = value; }
  get value() { return this._value; }
  set value(value) {
    const next = Math.max(0, Math.min(1, value));
    if (next === this._value) return;
    this._value = next;
    this.emit("notify::value");
  }
}

const source = readFileSync(`${__dirname}/../src/appVolumeSlider.js`, "utf8")
  .replace(/^import .*;\n/gm, "")
  .replace("export const AppVolumeSlider", "const AppVolumeSlider");
const AppVolumeSlider = vm.runInNewContext(`${source}\nAppVolumeSlider;`, {
  Atk: { Role: { TOGGLE_BUTTON: "toggle" }, StateType: { CHECKED: "checked", INDETERMINATE: "mixed" } },
  Clutter: { ActorAlign: { START: 0, CENTER: 1 }, Orientation: { VERTICAL: 1 } },
  GObject: { registerClass: type => type },
  St: { Icon: Actor, Button: Actor, BoxLayout: Actor, Label: Actor },
  Slider,
  PopupMenu: { PopupBaseMenuItem: MenuItem },
});

function stream(volume, muted = false, name = "Browser", description = "Video") {
  return {
    _volume: volume, is_muted: muted, listeners: new Map(), pushes: 0,
    get_name: () => name,
    get_description: () => description,
    get_icon_name: () => "browser-symbolic",
    get volume() { return this._volume; },
    set volume(value) { this._volume = value; this.notify("notify::volume"); },
    change_is_muted(value) { this.is_muted = value; this.notify("notify::is-muted"); },
    push_volume() { this.pushes++; },
    connectObject(...args) { this.listeners.set(args.at(-1), args.slice(0, -1)); },
    disconnectObject(owner) { this.listeners.delete(owner); },
    notify(signal) {
      for (const callbacks of this.listeners.values())
        for (let i = 0; i < callbacks.length; i += 2)
          if (callbacks[i] === signal) callbacks[i + 1]();
    },
  };
}
const control = { get_vol_max_norm: () => 100 };

test("single stream labels and accessible actions follow volume and mute", () => {
  const member = stream(60);
  const row = new AppVolumeSlider(member, control);
  assert.equal(row._label.text, "Browser: Video");
  assert.equal(row._slider.value, 0.6);
  assert.equal(row._slider.accessible_name, "Browser: Video volume");
  assert.equal(row._iconButton.accessible_name, "Unmuted. Mute Browser: Video");
  assert.equal(row._iconButton.can_focus, true);
  assert.equal(row._slider.can_focus, true);
  row._iconButton.emit("clicked");
  assert.equal(member.is_muted, true);
  assert.equal(row._slider.value, 0);
  assert.equal(member.volume, 60);
  assert.equal(row._iconButton.accessible_name, "Muted. Unmute Browser: Video");
  assert.equal(row._iconButton.states.has("checked"), true);
  row._slider.value = 0.35;
  assert.equal(member.volume, 35);
  assert.equal(member.is_muted, false);
  row._slider.value = 0;
  assert.equal(member.volume, 0);
  assert.equal(member.is_muted, true);
});

test("metadata supplies names and desktop icons without duplicate descriptions", () => {
  const gicon = {};
  const member = stream(20, false, "Raw title");
  const row = new AppVolumeSlider(member, control, { name: "Music", description: "music", gicon });
  assert.equal(row._label.text, "Music");
  assert.equal(row._iconButton.child.gicon, gicon);
  row._iconButton.emit("clicked");
  assert.equal(row._iconButton.child.gicon, gicon);
  const described = new AppVolumeSlider(member, control, { name: "Music", description: "Album" });
  assert.equal(described._label.text, "Music: Album");
});

test("group displays peak audible volume and mixed state without changing streams", () => {
  const members = [stream(20), stream(80), stream(100, true)];
  const row = new AppVolumeSlider(members, control, { name: "Browser" });
  assert.equal(row._slider.value, 0.8);
  assert.equal(row._label.text, "Browser");
  assert.equal(row._statusLabel.visible, true);
  assert.match(row._statusLabel.text, /Mixed volume.*Mixed mute/);
  assert.match(row._slider.description, /Mixed volume, mixed mute/);
  assert.equal(row._iconButton.description, "Mixed mute");
  assert.equal(row._iconButton.states.has("mixed"), true);
  assert.equal(row._iconButton.accessible_name, "Mixed mute. Mute Browser (all streams)");
  members[1].volume = 10;
  assert.equal(row._slider.value, 0.2);
  assert.deepEqual(members.map(member => member.pushes), [0, 0, 0]);
  assert.deepEqual(members.map(member => member.volume), [20, 10, 100]);
});

test("group slider applies one absolute volume despite synchronous notifications", () => {
  const members = [stream(80), stream(20, true), stream(0, true)];
  const row = new AppVolumeSlider(members, control);
  row._slider.value = 0.45;
  assert.deepEqual(members.map(member => member.volume), [45, 45, 45]);
  assert.deepEqual(members.map(member => member.is_muted), [false, false, false]);
  assert.deepEqual(members.map(member => member.pushes), [1, 1, 1]);
  assert.equal(row._slider.value, 0.45);
  assert.match(row._statusLabel.text, /45%.*Unmuted/);
  row._slider.value = 0;
  assert.deepEqual(members.map(member => member.volume), [0, 0, 0]);
  assert.deepEqual(members.map(member => member.is_muted), [true, true, true]);
  row._slider.value = 0.001;
  assert.deepEqual(members.map(member => member.is_muted), [false, false, false]);
});

test("group mute mutes mixed membership then unmutes all at retained volumes", () => {
  const members = [stream(30), stream(70, true)];
  const row = new AppVolumeSlider(members, control);
  row._iconButton.emit("clicked");
  assert.deepEqual(members.map(member => member.is_muted), [true, true]);
  assert.equal(row._slider.value, 0);
  assert.equal(row._iconButton.states.has("mixed"), false);
  assert.equal(row._iconButton.states.has("checked"), true);
  row._iconButton.emit("clicked");
  assert.deepEqual(members.map(member => member.is_muted), [false, false]);
  assert.deepEqual(members.map(member => member.volume), [30, 70]);
  assert.equal(row._slider.value, 0.7);
  row.destroy();
  assert.deepEqual(members.map(member => member.listeners.size), [0, 0]);
});

test("explicit pointer edits apply the displayed peak even when the value stays equal", () => {
  const members = [stream(20), stream(80)];
  const row = new AppVolumeSlider(members, control);
  row._slider.value = 0.8;
  assert.deepEqual(members.map(member => member.volume), [20, 80]);
  row._slider.emit("drag-end");
  assert.deepEqual(members.map(member => member.volume), [80, 80]);
  assert.deepEqual(members.map(member => member.pushes), [1, 1]);
});

test("replacement retains actors and focus and disconnects every old member", () => {
  const oldMembers = [stream(10), stream(40)];
  const replacement = stream(90, false, "Music", "Song");
  const row = new AppVolumeSlider(oldMembers, control);
  const slider = row._slider;
  const button = row._iconButton;
  slider.grab_key_focus();
  row.setStreams([replacement, replacement]);
  assert.equal(row._slider, slider);
  assert.equal(row._iconButton, button);
  assert.equal(focusedActor, slider);
  assert.equal(row._slider.value, 0.9);
  assert.equal(row._label.text, "Music: Song");
  assert.equal(row._statusLabel.visible, false);
  assert.deepEqual(oldMembers.map(member => member.listeners.size), [0, 0]);
  oldMembers[0].volume = 100;
  assert.equal(row._slider.value, 0.9);
  replacement.change_is_muted(true);
  assert.equal(row._slider.value, 0);
  assert.equal(replacement.pushes, 0);
  row.destroy();
  assert.equal(replacement.listeners.size, 0);
  assert.equal(row.destroyed, true);
});

test("an empty membership disables controls and can receive streams later", () => {
  const row = new AppVolumeSlider([], control);
  assert.equal(row._slider.value, 0);
  assert.equal(row._slider.reactive, false);
  assert.equal(row._iconButton.reactive, false);
  const member = stream(25);
  row.setStreams([member]);
  assert.equal(row._slider.reactive, true);
  assert.equal(row._iconButton.reactive, true);
  assert.equal(row._slider.value, 0.25);
  row.setStreams([]);
  assert.equal(member.listeners.size, 0);
});
