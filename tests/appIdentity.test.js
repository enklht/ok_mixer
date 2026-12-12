import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

function loadIdentityModule(desktopLookup = () => null) {
  const source = readFileSync(
    new URL("../src/appIdentity.js", import.meta.url),
    "utf8",
  );
  const context = vm.createContext({
    GioUnix: { DesktopAppInfo: { new: desktopLookup } },
  });
  vm.runInContext(
    source
      .replace(/^import GioUnix from "gi:\/\/GioUnix";\n/m, "")
      .replace(/^export /gm, ""),
    context,
  );
  return context;
}

const { resolveStreamIdentity, compareAppIdentities } = loadIdentityModule();

function stream({
  id = 17,
  appId = "org.example.Player",
  name = "Player",
  description = "Track",
  iconName = "player",
} = {}) {
  return {
    get_id: () => id,
    get_application_id: () => appId,
    get_name: () => name,
    get_description: () => description,
    get_icon_name: () => iconName,
  };
}

test("desktop display name and GIcon win while stream description stays distinct", () => {
  const gicon = { themed: "desktop-player" };
  const identity = resolveStreamIdentity(stream(), () => ({
    get_display_name: () => "Desktop Player",
    get_description: () => "Desktop description",
    get_icon: () => gicon,
  }));
  assert.deepEqual({ ...identity }, {
    key: "app:org.example.Player",
    appId: "org.example.Player",
    name: "Desktop Player",
    description: "Track",
    iconName: "player",
    gicon,
  });
});

test("the default Gio resolver looks up only the exact desktop ID", () => {
  const requestedIds = [];
  const module = loadIdentityModule((id) => {
    requestedIds.push(id);
    return id === "org.example.Player.desktop"
      ? { get_display_name: () => "Exact player" }
      : null;
  });
  const identity = module.resolveStreamIdentity(stream());
  assert.equal(identity.name, "Exact player");
  assert.deepEqual(requestedIds, ["org.example.Player.desktop"]);
});

test("an optional desktop suffix produces the same app identity and exact lookup", () => {
  const requestedIds = [];
  const resolver = (id) => {
    requestedIds.push(id);
    return null;
  };
  const bare = resolveStreamIdentity(stream(), resolver);
  const suffixed = resolveStreamIdentity(
    stream({ appId: "org.example.Player.desktop" }), resolver,
  );
  assert.deepEqual({ ...bare }, { ...suffixed });
  assert.deepEqual(requestedIds, [
    "org.example.Player.desktop", "org.example.Player.desktop",
  ]);
});

test("distinct exact IDs never group by their common display name", () => {
  const resolver = () => ({ get_display_name: () => "Player" });
  const first = resolveStreamIdentity(
    stream({ appId: "org.example.Player" }), resolver,
  );
  const second = resolveStreamIdentity(
    stream({ appId: "org.other.Player" }), resolver,
  );
  assert.equal(first.name, second.name);
  assert.notEqual(first.key, second.key);
});

test("ID case, punctuation, and whitespace remain exact", () => {
  for (const appId of [
    "Org.Example.Player", "org-example-player", " org.example.Player ",
  ]) {
    const identity = resolveStreamIdentity(stream({ appId }), () => null);
    assert.equal(identity.key, `app:${appId}`);
    assert.equal(identity.appId, appId);
  }
});

test("a missing desktop ID keeps stream metadata without fuzzy lookup", () => {
  const requestedIds = [];
  const identity = resolveStreamIdentity(stream({ appId: "missing.Player" }), (id) => {
    requestedIds.push(id);
    return null;
  });
  assert.deepEqual(requestedIds, ["missing.Player.desktop"]);
  assert.deepEqual({ ...identity }, {
    key: "app:missing.Player",
    appId: "missing.Player",
    name: "Player",
    description: "Track",
    iconName: "player",
    gicon: null,
  });
});

test("a failed desktop lookup falls back without losing identity", () => {
  const identity = resolveStreamIdentity(stream(), () => {
    throw new Error("Unavailable");
  });
  assert.equal(identity.key, "app:org.example.Player");
  assert.equal(identity.name, "Player");
  assert.equal(identity.description, "Track");
  assert.equal(identity.iconName, "player");
  assert.equal(identity.gicon, null);
});

test("streams without app IDs stay separate despite matching names", () => {
  for (const appId of [null, undefined, ""]) {
    const requestedIds = [];
    const resolver = (id) => {
      requestedIds.push(id);
      return null;
    };
    const first = resolveStreamIdentity(
      { ...stream({ id: 0 }), get_application_id: () => appId }, resolver,
    );
    const second = resolveStreamIdentity(
      { ...stream({ id: 19 }), get_application_id: () => appId }, resolver,
    );
    assert.equal(first.key, "stream:0");
    assert.equal(second.key, "stream:19");
    assert.equal(first.appId, null);
    assert.equal(first.name, second.name);
    assert.deepEqual(requestedIds, []);
  }
});

test("missing optional stream methods use safe metadata defaults", () => {
  const identity = resolveStreamIdentity({ get_id: () => 32 });
  assert.deepEqual({ ...identity }, {
    key: "stream:32",
    appId: null,
    name: "Audio application",
    description: "",
    iconName: "audio-volume-high-symbolic",
    gicon: null,
  });
});

test("empty metadata uses defaults and preserves description as a separate field", () => {
  const identity = resolveStreamIdentity(
    stream({ name: "", description: "Podcast episode", iconName: "" }),
    () => ({ get_display_name: () => "", get_icon: () => null }),
  );
  assert.equal(identity.name, "Audio application");
  assert.equal(identity.description, "Podcast episode");
  assert.equal(identity.iconName, "audio-volume-high-symbolic");
  assert.equal(identity.gicon, null);
});

test("null metadata uses defaults", () => {
  const identity = resolveStreamIdentity(
    stream({ name: null, description: null, iconName: null }), () => null,
  );
  assert.equal(identity.name, "Audio application");
  assert.equal(identity.description, "");
  assert.equal(identity.iconName, "audio-volume-high-symbolic");
});

test("sorting ignores name case and uses exact keys for equal names", () => {
  const identities = [
    { name: "zebra", key: "app:z" },
    { name: "PLAYER", key: "app:b" },
    { name: "alpha", key: "app:c" },
    { name: "player", key: "app:a" },
  ];
  assert.deepEqual(identities.sort(compareAppIdentities).map((item) => item.key), [
    "app:c", "app:a", "app:b", "app:z",
  ]);
});

test("ordering is deterministic for different stream arrival orders", () => {
  const identities = [
    { name: "Player", key: "stream:2" },
    { name: "player", key: "app:B" },
    { name: "PLAYER", key: "app:a" },
    { name: "Other", key: "app:other" },
  ];
  const expected = ["app:other", "app:B", "app:a", "stream:2"];
  for (let offset = 0; offset < identities.length; offset++) {
    const reordered = identities.slice(offset).concat(identities.slice(0, offset));
    assert.deepEqual(reordered.sort(compareAppIdentities).map((item) => item.key), expected);
    assert.deepEqual(reordered.reverse().sort(compareAppIdentities).map((item) => item.key), expected);
  }
});

test("comparison returns zero for equal lowercase names and keys", () => {
  assert.equal(compareAppIdentities(
    { name: "PLAYER", key: "app:a" },
    { name: "player", key: "app:a" },
  ), 0);
});
