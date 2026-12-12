import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

class Actor {
  constructor(properties = {}) {
    this.children = []; this.visible = true; this.actor = this;
    this.signals = new Map(); this.states = new Set(); Object.assign(this, properties);
  }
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
  add_child(actor) { this.children.push(actor); actor.parent = this; }
  set_child_at_index(actor, index) {
    assert.equal(actor.parent, this);
    this.children.splice(this.children.indexOf(actor), 1);
    this.children.splice(index, 0, actor);
  }
  destroy() {
    this.destroyed = true;
    if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1);
  }
}
class Menu {
  constructor() { this.box = new Actor(); this.actor = this.box; this.isOpen = false; }
  addMenuItem(item) {
    this.box.add_child(item.actor);
    if (item instanceof SubMenu) this.box.add_child(item.menu.actor);
  }
  setHeader() {}
  open() { this.isOpen = true; }
  destroy() { for (const child of [...this.box.children]) child.destroy(); this.actor.destroy(); }
}
class Section extends Actor {
  constructor() { super(); this.box = this; }
  addMenuItem(item) { Menu.prototype.addMenuItem.call(this, item); }
  destroy() { for (const child of [...this.children]) child.destroy(); super.destroy(); }
}
class SubMenu extends Actor {
  constructor(label) { super(); this.label = { text: label }; this.menu = new Menu(); }
  destroy() { this.menu.destroy(); super.destroy(); }
}
class Row extends Actor {
  constructor(streams, control, identity) {
    super(); this.streams = Array.isArray(streams) ? streams : [streams];
    this.identity = identity;
  }
  setStreams(streams, identity = this.identity) { this.streams = streams; this.identity = identity; }
}
class Stream {
  constructor(id, appId = "", name = "Player") {
    Object.assign(this, { id, appId, name, _volume: 50, is_muted: false, listeners: new Map(), pushes: 0 });
  }
  get_id() { return this.id; }
  get_index() { return this.id + 1000; }
  get_application_id() { return this.appId; }
  get_name() { return this.name; }
  get_description() { return `Track ${this.id}`; }
  get volume() { return this._volume; }
  set volume(value) { this._volume = value; this.notify("notify::volume"); }
  change_is_muted(value) { this.is_muted = value; this.notify("notify::is-muted"); }
  push_volume() { this.pushes++; }
  connectObject(...args) { this.listeners.set(args.at(-1), args.slice(0, -1)); }
  disconnectObject(owner) { this.listeners.delete(owner); }
  notify(signal) {
    for (const callbacks of this.listeners.values())
      for (let index = 0; index < callbacks.length; index += 2)
        if (callbacks[index] === signal) callbacks[index + 1]();
  }
}
function createMixer(initial = [], nativeRows = false) {
  const streams = new Map(initial.map(stream => [stream.id, stream]));
  const listeners = new Map();
  let nextId = 0;
  const control = {
    get_vol_max_norm: () => 100,
    get_streams: () => [...streams.values()],
    lookup_stream_id: id => streams.get(id),
    connect: (signal, callback) => { listeners.set(++nextId, {signal, callback}); return nextId; },
    disconnect: id => listeners.delete(id),
  };
  class Toggle {
    constructor() { this.menu = new Menu(); this._box = { get_first_child: () => ({}) }; this._init(); }
    _init() {}
    destroy() { this.menu.destroy(); }
  }
  const context = vm.createContext({
    GObject: { registerClass: value => value }, Gvc: { MixerSinkInput: Stream },
    Volume: { getMixerControl: () => control }, QuickMenuToggle: Toggle,
    PopupMenu: { PopupMenuSection: Section, PopupMenuItem: Actor, PopupSubMenuMenuItem: SubMenu },
    AppVolumeSlider: Row,
    PactlIdentity: class {
      constructor(changed) { this.identities = new Map(); this.changed = changed; }
      invalidate() { this.identities.clear(); this.changed(); }
      refresh() {}
      destroy() { this.identities.clear(); }
    },
    resolveStreamIdentity: stream => ({ key: stream.appId ? `app:${stream.appId}` : `stream:${stream.id}`,
      name: stream.name, description: stream.get_description() }),
    compareAppIdentities: (a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key),
  });
  vm.runInContext(readFileSync(new URL("../src/streamLabels.js", import.meta.url), "utf8")
    .replace(/^export /gm, ""), context);
  if (nativeRows) {
    class MenuItem extends Actor {
      constructor(...args) { super(); this._init(...args); }
      _init(properties) { Object.assign(this, properties); }
    }
    class Slider extends Actor {
      constructor(value) { super(); this.value = value; }
      get value() { return this._value; }
      set value(value) {
        const next = Math.max(0, Math.min(this.maximum_value || 1, value));
        if (next === this._value) return;
        this._value = next;
        this.emit("notify::value");
      }
    }
    Object.assign(context, {
      GioUnix: { DesktopAppInfo: { new: () => null } },
      Atk: { Role: { TOGGLE_BUTTON: "toggle" }, StateType: { CHECKED: "checked", INDETERMINATE: "mixed" } },
      Clutter: { ActorAlign: { START: 0, CENTER: 1 }, Orientation: { VERTICAL: 1 } },
      St: { Icon: Actor, Button: Actor, BoxLayout: Actor, Label: Actor }, Slider,
    });
    context.PopupMenu.PopupBaseMenuItem = MenuItem;
    for (const module of ["appIdentity", "appVolumeSlider"]) {
      const moduleSource = readFileSync(new URL(`../src/${module}.js`, import.meta.url), "utf8")
        .replace(/^import .*;\n/gm, "").replace(/^export /gm, "");
      vm.runInContext(moduleSource + (module === "appVolumeSlider"
        ? "\nglobalThis.AppVolumeSlider = AppVolumeSlider;" : ""), context);
    }
  }
  const source = readFileSync(new URL("../src/mixerToggle.js", import.meta.url), "utf8")
    .replace(/^import .*;\n/gm, "").replace("export const MixerToggle", "globalThis.MixerToggle");
  vm.runInContext(source, context);
  const mixer = new context.MixerToggle();
  const emit = (signal, id) => {
    for (const listener of listeners.values())
      if (listener.signal === signal) listener.callback(control, id);
  };
  return { mixer, streams, listeners,
    add(stream) { streams.set(stream.id, stream); emit("stream-added", stream.id); },
    remove(id) { streams.delete(id); emit("stream-removed", id); },
    emit,
  };
}

test("empty state, exclusions, missing streams, and duplicate additions", () => {
  const env = createMixer();
  assert.equal(env.mixer._emptyItem.visible, true);
  env.emit("stream-added", 999);
  env.add(Object.assign(new Stream(1), { is_event_stream: true }));
  env.add({ id: 2 });
  assert.equal(env.mixer._groups.size, 0);
  env.add(new Stream(3, "player"));
  env.emit("stream-added", 3);
  assert.equal(env.mixer._groups.size, 1);
  assert.equal(env.mixer._emptyItem.visible, false);
});

test("exact identities group, name collisions stay separate, and unidentified streams stay separate", () => {
  const env = createMixer([new Stream(1, "one"), new Stream(2, "two"), new Stream(3), new Stream(4)]);
  assert.equal(env.mixer._groups.size, 4);
  env.add(new Stream(5, "one"));
  assert.equal(env.mixer._groups.size, 4);
  const group = env.mixer._groups.get("app:one");
  assert.equal(group.item.streams.length, 2);
  assert.equal(group.details.menu.box.children.length, 2);
});

test("zero, one, many transitions remove stale controls and preserve detail access", () => {
  const env = createMixer([new Stream(1, "app")]);
  const group = env.mixer._groups.get("app:app");
  const single = group.item;
  env.add(new Stream(2, "app"));
  assert.equal(single.destroyed, undefined);
  assert.equal(group.item, single);
  assert.equal(group.item.streams.length, 2);
  group.details.menu.open();
  const master = group.item;
  env.add(new Stream(3, "app"));
  assert.equal(group.item, master);
  assert.equal(group.details.menu.isOpen, true);
  assert.equal(group.item.streams.length, 3);
  env.remove(1);
  env.remove(2);
  assert.equal(group.details, null);
  assert.equal(group.item.identity.description, "Track 3");
  assert.equal(master.destroyed, undefined);
  env.remove(3);
  env.remove(3);
  assert.equal(env.mixer._groups.size, 0);
  assert.equal(env.mixer._emptyItem.visible, true);
});

test("sorting keeps submenu actors with their app and preserves the menu header", () => {
  const env = createMixer([new Stream(5, "z", "Zulu"), new Stream(2, "a", "Alpha")]);
  env.add(new Stream(7, "a", "Alpha"));
  env.add(new Stream(1, "b", "Alpha"));
  const a = env.mixer._groups.get("app:a");
  const b = env.mixer._groups.get("app:b");
  const z = env.mixer._groups.get("app:z");
  const actors = env.mixer._appsSection.box.children;
  assert.equal(actors[0], a.item);
  assert.equal(actors[1], a.details);
  assert.equal(actors[2], a.details.menu.actor);
  assert.equal(actors[3], b.item);
  assert.equal(actors[4], z.item);
  assert.equal(env.mixer.menu.box.children.length, 1);
});

test("destroy disconnects the control and destroys every row", () => {
  const env = createMixer([new Stream(1, "app"), new Stream(2, "app")]);
  const group = env.mixer._groups.get("app:app");
  const rows = [group.item, ...group.details.menu.box.children];
  env.mixer.destroy();
  assert.equal(env.listeners.size, 0);
  assert.equal(env.mixer._groups.size, 0);
  assert.equal(env.mixer._streams.size, 0);
  assert.ok(rows.every(row => row.destroyed));
});

test("fallback names use the lowest stream ID and update when that stream disappears", () => {
  const env = createMixer([new Stream(8, "app", "Zulu")]);
  const group = env.mixer._groups.get("app:app");
  const master = group.item;
  env.add(new Stream(2, "app", "Alpha"));
  assert.equal(group.identity.name, "Alpha");
  assert.equal(group.item.identity.name, "Alpha");
  env.remove(2);
  assert.equal(group.identity.name, "Zulu");
  assert.equal(group.item.identity.name, "Zulu");
  assert.equal(group.item, master);
});

test("integrated real modules synchronize masters, children, external changes, and teardown", () => {
  const first = new Stream(1, "org.example.Player");
  const second = new Stream(2, "org.example.Player.desktop");
  const env = createMixer([first], true);
  const group = env.mixer._groups.get("app:org.example.Player");
  const master = group.item;
  env.add(second);
  assert.equal(group.item, master);
  assert.equal(first.listeners.size, 1);
  assert.equal(second.listeners.size, 1);
  first.volume = 20;
  second.volume = 80;
  second.change_is_muted(true);
  assert.equal(master._slider.value, 1);
  assert.match(master._statusLabel.text, /Master 100%.*Mixed mute/);
  assert.equal(first.pushes + second.pushes, 0);
  group.children.get(2)._slider.value = 0.7;
  assert.equal(master._slider.value, 1);
  assert.equal(first.volume, 20);
  master._slider.value = 0.4;
  assert.equal(first.volume, 8);
  assert.equal(second.volume, 28);
  assert.equal(group.children.get(1)._slider.value, 0.2);
  assert.equal(group.children.get(2)._slider.value, 0.7);
  master._iconButton.emit("clicked");
  assert.equal(first.is_muted, true);
  assert.equal(second.is_muted, true);
  assert.match(group.children.get(1)._iconButton.accessible_name, /Muted.*Unmute/);
  env.remove(1);
  assert.equal(first.listeners.size, 0);
  assert.equal(second.listeners.size, 1);
  assert.equal(group.item, master);
  assert.equal(group.details, null);
  assert.equal(master._label.text, "Player");
  first.volume = 100;
  assert.equal(master._slider.value, 0.28);
  env.remove(2);
  assert.equal(second.listeners.size, 0);
  assert.equal(env.mixer._emptyItem.visible, true);
  env.mixer.destroy();
});

test("expanded details retain every description and app context without changing identities", () => {
  for (const name of ["Vivaldi", "Discord"]) {
    const first = new Stream(1, "org.example.Browser", name);
    const second = new Stream(2, "org.example.Browser.desktop", name);
    const third = new Stream(3, "org.example.Browser", name);
    first.get_description = () => "  pLaYbAcK ";
    second.get_description = () => "Live Playback";
    third.get_description = () => "Playback Session";
    const env = createMixer([first], true);
    const group = env.mixer._groups.get("app:org.example.Browser");
    assert.equal(group.item._label.text, name);
    env.add(second);
    env.add(third);
    assert.equal(env.mixer._groups.size, 1);
    assert.equal(group.details.label.text, `${name}: Individual streams (3)`);
    for (const [id, label] of [[1, "pLaYbAcK"], [2, "Live Playback"], [3, "Playback Session"]]) {
      const child = group.children.get(id);
      assert.equal(child._label.text, label);
      assert.equal(child._slider.accessible_name, `${name}: ${label} factor`);
      assert.equal(child._iconButton.accessible_name, `Unmuted. Mute ${name}: ${label}`);
    }
    group.children.get(1)._iconButton.emit("clicked");
    assert.equal(first.is_muted, true);
    assert.equal(second.is_muted, false);
    env.remove(2);
    env.remove(3);
    assert.equal(group.item._label.text, name);
    assert.equal(group.details, null);
    assert.equal(group.identity.key, "app:org.example.Browser");
    env.mixer.destroy();
  }
});

test("observed Vivaldi streams without application IDs keep separate app-only rows", () => {
  const first = new Stream(1, "", "Vivaldi");
  const second = new Stream(2, "", "Vivaldi");
  first.get_index = () => 55;
  second.get_index = () => 61;
  for (const stream of [first, second]) {
    stream.get_description = () => "Playback";
    stream.get_icon_name = () => "vivaldi";
  }
  const env = createMixer([first, second], true);
  assert.equal(env.mixer._groups.size, 2);
  for (const key of ["stream:1", "stream:2"]) {
    const group = env.mixer._groups.get(key);
    assert.equal(group.item._label.text, "Vivaldi");
    assert.equal(group.item._slider.accessible_name, "Vivaldi volume");
    assert.equal(group.item._iconButton.accessible_name, "Unmuted. Mute Vivaldi");
    assert.equal(group.details, null);
  }
  env.mixer.destroy();
});

test("duplicate and missing descriptions keep distinct numbers through membership changes", () => {
  const make = (id, description) => {
    const stream = new Stream(id, "org.example.Player", "Player");
    stream.get_description = () => description;
    return stream;
  };
  const env = createMixer([make(10, "Playback")], true);
  const group = env.mixer._groups.get("app:org.example.Player");
  env.add(make(20, "Playback"));
  const first = group.children.get(10);
  const second = group.children.get(20);
  assert.equal(first._label.text, "Playback 1");
  assert.equal(second._label.text, "Playback 2");
  env.add(make(30, ""));
  env.add(make(40, null));
  assert.equal(group.children.get(30)._label.text, "Stream 1");
  assert.equal(group.children.get(40)._label.text, "Stream 2");
  env.remove(10);
  assert.equal(group.children.get(20), second);
  assert.equal(second._label.text, "Playback 2");
  env.add(make(50, "Playback"));
  assert.equal(group.children.get(50)._label.text, "Playback 3");
  env.remove(30);
  env.remove(40);
  env.remove(50);
  assert.equal(group.details, null);
  assert.equal(group.item._label.text, "Player");
  env.add(make(60, "Playback"));
  assert.equal(group.children.get(20)._label.text, "Playback 2");
  assert.equal(group.children.get(60)._label.text, "Playback 4");
  assert.equal(group.children.get(20)._slider.accessible_name, "Player: Playback 2 factor");
  env.mixer.destroy();
});

test("numbered labels do not collide with literal stream descriptions", () => {
  const streams = ["Playback", "Playback", "Playback 1", "", "Stream 1"].map((description, index) => {
    const stream = new Stream(index + 1, "org.example.Player");
    stream.get_description = () => description;
    return stream;
  });
  const env = createMixer(streams, true);
  const group = env.mixer._groups.get("app:org.example.Player");
  const labels = [...group.children.values()].map(child => child._label.text);
  assert.equal(new Set(labels).size, streams.length);
  const before = [...labels];
  env.add(Object.assign(new Stream(8, "org.example.Player"), { get_description: () => "Playback" }));
  assert.deepEqual([...group.children.values()].slice(0, 5).map(child => child._label.text), before);
  env.mixer.destroy();
});

test('server state and stream metadata changes discard process associations', () => {
  const first=new Stream(10), second=new Stream(11);
  const env=createMixer([first,second],true);
  const associate=()=>{
    for(const stream of [first,second])
      env.mixer._pactl.identities.set(stream.get_index(),{key:'process:server-a',name:stream.name,description:stream.get_description()});
    env.mixer._regroup();
  };
  associate();
  assert.equal(env.mixer._groups.size,1);
  env.emit('state-changed');
  assert.equal(env.mixer._groups.size,2);
  associate();
  first.name='Changed client';
  env.emit('stream-changed',first.id);
  assert.equal(env.mixer._groups.size,2);
  assert.equal(env.mixer._groups.get('stream:10').identity.name,'Changed client');
  assert.equal(env.mixer._pactl.identities.size,0);
  env.mixer.destroy();
});

test('pactl fallback maps Pulse indexes, preserves explicit IDs and handles removal', () => {
  const first=new Stream(1), second=new Stream(2), explicit=new Stream(3,'explicit');
  const env=createMixer([first,second,explicit],true);
  const process={key:'process:shared',name:'Player',description:'Track 1'};
  env.mixer._pactl.identities.set(first.get_id(),process);
  env.mixer._regroup();
  assert.equal(env.mixer._groups.size,3);
  for(const stream of [first,second,explicit])
    env.mixer._pactl.identities.set(stream.get_index(),{...process,description:stream.get_description()});
  env.mixer._regroup();
  assert.equal(env.mixer._groups.size,2);
  assert.equal(env.mixer._groups.get('process:shared').streams.size,2);
  assert.ok(env.mixer._groups.has('app:explicit'));
  const master=env.mixer._groups.get('process:shared').item;
  first.volume=25;
  env.emit('stream-changed',first.id);
  assert.equal(env.mixer._groups.get('process:shared').item,master);
  assert.equal(env.mixer._groups.get('process:shared').children.size,2);
  env.remove(1);
  assert.equal(env.mixer._groups.has('process:shared'),false);
  assert.ok(env.mixer._groups.has('stream:2'));
  env.mixer.destroy();
});


test("process regroup retains master, independent factors, pending writes, and zero restore", () => {
  const first = new Stream(1), second = new Stream(2);
  const env = createMixer([first, second], true);
  const associate = () => {
    for (const stream of [first, second])
      env.mixer._pactl.identities.set(stream.get_index(), {
        key: "process:shared", name: stream.name, description: stream.get_description(),
      });
    env.mixer._regroup();
    return env.mixer._groups.get("process:shared");
  };
  let group = associate();
  group.children.get(1)._slider.value = .8;
  group.children.get(2)._slider.value = .2;
  group.item._slider.value = .5;
  const pushes = [first.pushes, second.pushes];
  env.mixer._pactl.invalidate();
  group = associate();
  assert.equal(group.item._slider.value, .5);
  assert.equal(group.children.get(1)._slider.value, .8);
  assert.equal(group.children.get(2)._slider.value, .2);
  assert.deepEqual([first.volume, second.volume], [40, 10]);
  assert.deepEqual([first.pushes, second.pushes], pushes);
  first.volume = 80; // A delayed acknowledgement of the earlier factor write.
  assert.equal(group.children.get(1)._slider.value, .8);
  first.volume = 40;
  group.children.get(1)._slider.value = .6;
  assert.deepEqual([first.volume, second.volume], [30, 10]);
  assert.equal(group.item._slider.value, .5);
  group.item._slider.value = 0;
  second.change_is_muted(true);
  env.mixer._pactl.invalidate();
  group = associate();
  assert.equal(group.item._slider.value, 0);
  assert.equal(group.children.get(1)._slider.value, .6);
  group.item._slider.value = .5;
  assert.deepEqual([first.volume, second.volume], [30, 10]);
  assert.equal(second.is_muted, true);
  env.mixer.destroy();
});

test("external fallback edits replace stale factors without writing sibling streams", () => {
  const first = new Stream(1), second = new Stream(2);
  const env = createMixer([first, second], true);
  const associate = () => {
    for (const stream of [first, second])
      env.mixer._pactl.identities.set(stream.get_index(), {
        key: "process:shared", name: stream.name, description: stream.get_description(),
      });
    env.mixer._regroup();
    return env.mixer._groups.get("process:shared");
  };
  let group = associate();
  group.item._slider.value = .5;
  env.mixer._pactl.invalidate();
  first.volume = 17;
  group = associate();
  assert.equal(group.item._slider.value, .5);
  assert.equal(group.children.get(1)._slider.value, .34);
  assert.equal(group.children.get(2)._slider.value, .5);
  assert.deepEqual([first.volume, second.volume], [17, 25]);
  env.mixer.destroy();
});


test("real process membership changes retain grouped factors and reset single controls", () => {
  const first = new Stream(1), second = new Stream(2), third = new Stream(3);
  const env = createMixer([first, second], true);
  const associate = members => {
    for (const stream of members)
      env.mixer._pactl.identities.set(stream.get_index(), {
        key: "process:shared", name: stream.name, description: stream.get_description(),
      });
    env.mixer._regroup();
    return env.mixer._groups.get("process:shared");
  };
  let group = associate([first, second]);
  group.children.get(1)._slider.value = .8;
  group.children.get(2)._slider.value = .2;
  group.item._slider.value = .5;
  env.add(third);
  group = associate([first, second, third]);
  assert.equal(group.item._slider.value, .5);
  assert.deepEqual([first.volume, second.volume, third.volume], [40, 10, 50]);
  assert.equal(group.children.get(3)._slider.value, 1);
  env.remove(3);
  group = associate([first, second]);
  assert.equal(group.item._slider.value, .5);
  assert.equal(group.children.get(1)._slider.value, .8);
  env.remove(2);
  group = associate([first]);
  assert.equal(group.item._slider.value, .4);
  env.add(second);
  group = associate([first, second]);
  assert.equal(group.item._slider.value, 1);
  assert.equal(group.children.get(1)._slider.value, .4);
  assert.equal(group.children.get(2)._slider.value, .1);
  env.mixer.destroy();
});
