import Gio from "gi://Gio";
import GLib from "gi://GLib";

// Metadata only. All volume and mute operations stay in Gvc.
export function processIdentities(inputs, info, local) {
  const result = new Map();
  if (!Array.isArray(inputs) || inputs.length > 4096 ||
      info.server_string !== `unix:${local.runtime}/pulse/native` ||
      info.server_name === undefined || !info.cookie ||
      info.host_name !== local.host || info.user_name !== local.user)
    return result;
  const seen = new Set();
  for (const input of inputs) {
    const p = input.properties;
    const index = input.index;
    if (!Number.isInteger(index) || index < 0 || !p) continue;
    if (seen.has(index)) { result.delete(index); continue; }
    seen.add(index);
    const pid = p['application.process.id'];
    const binary = p['application.process.binary'];
    if (!/^[1-9][0-9]*$/.test(pid) || typeof binary !== 'string' || !binary ||
        p['application.process.host'] !== local.host ||
        p['application.process.user'] !== local.user ||
        p['application.process.machine_id'] !== local.machine)
      continue;
    result.set(index, {
      key: `process:${JSON.stringify([info.server_string, info.cookie, local.machine, local.user, pid, binary])}`,
      name: p['application.name'] || '',
      description: p['media.name'] || '',
    });
  }
  return result;
}

export function readPactl(args, pending, program) {
  return new Promise((resolve, reject) => {
    let process;
    try {
      process = Gio.Subprocess.new([program, '--format=json', ...args],
        Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
    } catch (error) { reject(error); return; }
    const cancellable = new Gio.Cancellable();
    const cancel = () => { cancellable.cancel(); process.force_exit(); };
    pending.add(cancel);
    let timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1500, () => {
      timeout = 0;
      cancel();
      return GLib.SOURCE_REMOVE;
    });
    const chunks = [];
    let size = 0;
    const finish = (error = null) => {
      if (timeout) GLib.Source.remove(timeout);
      pending.delete(cancel);
      if (error) { cancel(); reject(error); return; }
      try {
        const data = new Uint8Array(size);
        let offset = 0;
        for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.length; }
        resolve(JSON.parse(new TextDecoder().decode(data)));
      } catch (parseError) { reject(parseError); }
    };
    const read = () => process.get_stdout_pipe().read_bytes_async(65536,
      GLib.PRIORITY_DEFAULT, cancellable, (pipe, result) => {
        try {
          const bytes = pipe.read_bytes_finish(result).get_data();
          if (bytes.length === 0) {
            process.wait_check_async(cancellable, (child, waitResult) => {
              try { child.wait_check_finish(waitResult); finish(); }
              catch (error) { finish(error); }
            });
          } else {
            size += bytes.length;
            if (size > 1024 * 1024) throw new Error('pactl snapshot exceeds limit');
            chunks.push(bytes);
            read();
          }
        } catch (error) { finish(error); }
      });
    read();
  });
}

export class PactlIdentity {
  constructor(changed, read = readPactl) {
    this._changed = changed;
    this._read = read;
    this._pending = new Set();
    this._generation = 0;
    this._busy = false;
    this._destroyed = false;
    this.identities = new Map();
    this._timer = 0;
    try {
      this._program = GLib.find_program_in_path('pactl');
      if (!this._program) return;
      const [, bytes] = GLib.file_get_contents('/etc/machine-id');
      this._local = { runtime: GLib.get_user_runtime_dir(), host: GLib.get_host_name(),
        user: GLib.get_user_name(), machine: new TextDecoder().decode(bytes).trim() };
      if (!this._local.machine) return;
      this._timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 5000, () => {
        this.refresh();
        return GLib.SOURCE_CONTINUE;
      });
    } catch { return; }
  }

  invalidate() {
    this._generation++;
    this.identities = new Map();
    this._changed();
  }

  async refresh() {
    if (!this._timer || this._busy || this._destroyed) return;
    this._busy = true;
    const generation = this._generation;
    let identities = new Map();
    try {
      const before = await this._read(['info'], this._pending, this._program);
      const inputs = await this._read(['list', 'sink-inputs'], this._pending, this._program);
      const after = await this._read(['info'], this._pending, this._program);
      if (['server_string', 'cookie', 'host_name', 'user_name', 'server_name', 'server_version']
        .every(key => before[key] === after[key]))
        identities = processIdentities(inputs, after, this._local);
    } catch { /* Missing CLI, old pactl, timeout, and invalid JSON use baseline rows. */ }
    this._busy = false;
    if (this._destroyed || generation !== this._generation) return;
    this.identities = identities;
    this._changed();
  }

  destroy() {
    this._destroyed = true;
    this._generation++;
    if (this._timer) GLib.Source.remove(this._timer);
    this._timer = 0;
    for (const cancel of this._pending) cancel();
    this.identities.clear();
  }
}
