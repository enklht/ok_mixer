import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

test("the extension and indicator keep the normal quick settings lifecycle", () => {
  const toggles = [];
  class MixerToggle {
    constructor() { toggles.push(this); }
    destroy() { this.destroyed = true; }
  }
  class SystemIndicator {
    constructor() { this.quickSettingsItems = []; this._init(); }
    _init() {}
    destroy() { this.destroyed = true; }
  }
  const context = vm.createContext({
    GObject: { registerClass: value => value }, SystemIndicator, MixerToggle,
    Extension: class {},
    Main: { panel: { statusArea: { quickSettings: {
      addExternalIndicator(indicator) { context.added = indicator; },
    } } } },
  });
  const indicatorSource = readFileSync(new URL("../src/mixerIndicator.js", import.meta.url), "utf8")
    .replace(/^import .*;\n/gm, "")
    .replace("export const MixerIndicator", "globalThis.MixerIndicator");
  vm.runInContext(indicatorSource, context);
  const extensionSource = readFileSync(new URL("../extension.js", import.meta.url), "utf8")
    .replace(/^import .*;\n/gm, "")
    .replace("export default class MixerExtension", "globalThis.MixerExtension = class MixerExtension");
  vm.runInContext(extensionSource, context);
  const extension = new context.MixerExtension();
  extension.enable();
  assert.equal(context.added, extension._indicator);
  assert.equal(context.added.quickSettingsItems[0], toggles[0]);
  extension.disable();
  assert.equal(toggles[0].destroyed, true);
  assert.equal(context.added.destroyed, true);
  assert.equal(extension._indicator, null);
  extension.enable();
  assert.equal(toggles.length, 2);
  assert.equal(context.added.quickSettingsItems[0], toggles[1]);
  extension.disable();
  assert.equal(toggles[1].destroyed, true);
});
