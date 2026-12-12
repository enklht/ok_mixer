/** Keep stream labels distinct and retain assigned numbers for the group lifetime. */
export class StreamLabels {
  constructor() {
    this._entries = new Map();
    this._counts = new Map();
  }

  update(streams) {
    for (const stream of streams) {
      const id = stream.get_id();
      if (this._entries.has(id)) continue;
      const description = stream.get_description?.()?.trim() || "";
      const number = (this._counts.get(description) || 0) + 1;
      this._counts.set(description, number);
      this._entries.set(id, { description, number, label: null, numbered: false });
    }
    // Retain removed entries so their labels and numbers are never reassigned.
    for (const entry of this._entries.values()) {
      if (!entry.numbered && (!entry.description || this._counts.get(entry.description) > 1)) {
        entry.numbered = true;
        entry.label = null;
      }
    }
    const used = new Set([...this._entries.values()].map(entry => entry.label).filter(Boolean));
    const descriptions = new Set([...this._entries.values()].map(entry => entry.description));
    for (const entry of this._entries.values()) {
      if (entry.label) continue;
      const base = entry.description || "Stream";
      let label = base;
      if (entry.numbered || used.has(label)) {
        label = `${base} ${entry.number}`;
        while (used.has(label) || descriptions.has(label)) label = `${base} ${++entry.number}`;
        entry.numbered = true;
      }
      entry.label = label;
      used.add(label);
    }
    return new Map(streams.map(stream => [stream.get_id(), this._entries.get(stream.get_id()).label]));
  }
}
