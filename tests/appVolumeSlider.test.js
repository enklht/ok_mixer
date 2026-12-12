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
    const next = Math.max(0, Math.min(this.maximum_value || 1, value));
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

test("main rows use the app name for every description", () => {
  for (const name of ["Vivaldi", "Discord"])
    for (const description of ["Playback", "playback", "  pLaYbAcK \n", "Song", "Live Playback", ""])
      for (const identity of [null, { name, description }]) {
        const row = new AppVolumeSlider(stream(60, false, name, description), control, identity);
        assert.equal(row._label.text, name);
        assert.equal(row._slider.accessible_name, `${name} volume`);
        assert.equal(row._iconButton.accessible_name, `Unmuted. Mute ${name}`);
        row._iconButton.emit("clicked");
        assert.equal(row._iconButton.accessible_name, `Muted. Unmute ${name}`);
      }
});

test("individual row accessibility includes app and stream context", () => {
  const row = new AppVolumeSlider(stream(60), control,
    { name: "Playback 2", accessibleName: "Browser: Playback 2" });
  assert.equal(row._label.text, "Playback 2");
  assert.equal(row._slider.accessible_name, "Browser: Playback 2 volume");
  assert.equal(row._iconButton.accessible_name, "Unmuted. Mute Browser: Playback 2");
  row._iconButton.emit("clicked");
  assert.equal(row._iconButton.accessible_name, "Muted. Unmute Browser: Playback 2");
});

test("single stream control preserves mute and reports retained volume", () => {
  const member = stream(60);
  const row = new AppVolumeSlider(member, control);
  assert.equal(row._slider.value, .6);
  row._iconButton.emit("clicked");
  assert.equal(row._slider.value, .6);
  row._slider.value = .35;
  assert.equal(member.volume, 35);
  assert.equal(member.is_muted, true);
  row._slider.value = 0;
  row._slider.value = .8;
  assert.equal(member.volume, 80);
  assert.equal(member.is_muted, true);
});

function group(volumes = [80, 20]) {
  const members = volumes.map(value => stream(value));
  const main = new AppVolumeSlider(members, control, { name: "Browser" });
  const children = members.map((member, i) => new AppVolumeSlider(member, control,
    { name: `Playback ${i + 1}`, accessibleName: `Browser: Playback ${i + 1}` }, main._volumeState));
  return { members, main, children };
}

test("master multiplies independent factors without initialization writes", () => {
  const { members, main, children } = group();
  assert.equal(main._slider.value, 1);
  assert.deepEqual(children.map(row => row._slider.value), [.8, .2]);
  assert.deepEqual(members.map(member => member.pushes), [0, 0]);
  main._slider.value = .5;
  assert.deepEqual(members.map(member => member.volume), [40, 10]);
  assert.deepEqual(children.map(row => row._slider.value), [.8, .2]);
  assert.equal(main._slider.accessible_name, "Browser master");
  assert.equal(children[0]._slider.accessible_name, "Browser: Playback 1 factor");
  assert.match(children[0]._statusLabel.text, /Factor 80%.*Effective 40%/);
  children[0]._slider.value = .6;
  assert.deepEqual(members.map(member => member.volume), [30, 10]);
  assert.equal(main._slider.value, .5);
  assert.equal(children[1]._slider.value, .2);
  const pushes = members.map(member => member.pushes);
  main._slider.emit("drag-end");
  assert.deepEqual(members.map(member => member.pushes), pushes);
});

test("zero master retains factors, permits silent edits, and preserves mute", () => {
  const { members, main, children } = group();
  members[1].change_is_muted(true);
  main._slider.value = 0;
  const pushes = members.map(member => member.pushes);
  children[0]._slider.value = .3;
  assert.deepEqual(members.map(member => member.pushes), pushes);
  assert.deepEqual(children.map(row => row._slider.value), [.3, .2]);
  assert.deepEqual(members.map(member => member.volume), [0, 0]);
  main._slider.value = .5;
  assert.deepEqual(members.map(member => member.volume), [15, 10]);
  assert.deepEqual(members.map(member => member.is_muted), [false, true]);
  main._iconButton.emit("clicked");
  assert.deepEqual(members.map(member => member.is_muted), [true, true]);
  assert.equal(main._slider.value, .5);
  main._iconButton.emit("clicked");
  assert.deepEqual(members.map(member => member.is_muted), [false, false]);
  assert.deepEqual(members.map(member => member.volume), [15, 10]);
});

test("external edits update only their factor including factors above 100%", () => {
  const { members, main, children } = group();
  main._slider.value = .5;
  members[0].volume = 90;
  assert.equal(main._slider.value, .5);
  assert.equal(children[0]._slider.value, 1.8);
  assert.equal(children[0]._slider.maximum_value, 1.8);
  assert.equal(children[1]._slider.value, .2);
  assert.equal(members[1].volume, 10);
  assert.deepEqual(members.map(member => member.pushes), [1, 1]);
  main._slider.value = 0;
  members[0].volume = 30;
  assert.equal(main._slider.value, 1);
  assert.deepEqual(children.map(row => row._slider.value), [.3, 0]);
  assert.equal(members[1].volume, 0);
  assert.deepEqual(members.map(member => member.pushes), [2, 2]);
});

test("late acknowledgements and integer rounding do not overwrite factors", () => {
  const { members, main, children } = group();
  main._slider.value = .5;
  main._slider.value = .25;
  members[0]._volume = 40;
  members[0].notify("notify::volume");
  assert.equal(children[0]._slider.value, .8);
  members[0]._volume = 20;
  members[0].notify("notify::volume");
  assert.equal(children[0]._slider.value, .8);
  children[0]._slider.value = .3333;
  assert.equal(members[0].volume, 8);
  members[0].notify("notify::volume");
  assert.equal(children[0]._slider.value, .3333);
});

test("membership transitions preserve audio and keep single controls usable", () => {
  const a = stream(80), b = stream(20);
  const row = new AppVolumeSlider(a, control);
  row.setStreams([a, b]);
  assert.equal(row._slider.value, 1);
  row._slider.value = .5;
  const c = stream(30);
  row.setStreams([a, b, c]);
  assert.equal(row._volumeState.members.get(c).factor, .6);
  assert.equal(c.pushes, 0);
  row.setStreams([b]);
  assert.equal(row._slider.value, .1);
  row._slider.value = .8;
  assert.equal(b.volume, 80);
  assert.equal(a.listeners.size, 0);
  assert.equal(c.listeners.size, 0);
  row.setStreams([a, b]);
  row._slider.value = 0;
  const d = stream(25);
  row.setStreams([a, b, d]);
  assert.equal(row._slider.value, 1);
  assert.equal(d.pushes, 0);
  row.destroy();
  assert.deepEqual([a, b, d].map(member => member.listeners.size), [0, 0, 0]);
});

test("attach at zero keeps the chosen mix when the new stream is also zero", () => {
  const { members, main } = group();
  main._slider.value = 0;
  const silent = stream(0);
  main.setStreams([...members, silent]);
  assert.equal(main._slider.value, 0);
  assert.equal(main._volumeState.members.get(members[0]).factor, .8);
  assert.equal(main._volumeState.members.get(silent).factor, 0);
});

test("child teardown unsubscribes without disconnecting the group", () => {
  const { members, main, children } = group();
  children[0].destroy();
  assert.equal(main._volumeState.observers.size, 2);
  assert.equal(members[0].listeners.size, 1);
  main.destroy();
  assert.deepEqual(members.map(member => member.listeners.size), [0, 0]);
  children[1].destroy();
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
  assert.equal(described._label.text, "Music");
});

test("membership keeps focused controls and empty controls stay disabled", () => {
  const { members, main } = group();
  const slider = main._slider;
  slider.grab_key_focus();
  main.setStreams([members[1]]);
  assert.equal(focusedActor, slider);
  assert.equal(main._slider, slider);
  main.setStreams([]);
  assert.equal(main._slider.reactive, false);
  assert.equal(main._iconButton.reactive, false);
  const next = stream(75);
  main.setStreams([next]);
  assert.equal(main._slider.value, .75);
  assert.equal(main._slider.reactive, true);
  assert.equal(next.pushes, 0);
});


test("live teardown releases streams and observers without audio writes", () => {
  const { members, main, children } = group();
  main._slider.value = .5;
  const state = main._volumeState;
  const pushes = members.map(member => member.pushes);
  main.destroy();
  for (const child of children) child.destroy();
  assert.equal(state.members.size, 0);
  assert.equal(state.observers.size, 0);
  assert.deepEqual(members.map(member => member.listeners.size), [0, 0]);
  members[0].volume = 90;
  assert.deepEqual(members.map(member => member.pushes), pushes);
});
