export interface LoadedMesh {
  positions: Float32Array;
  triTotal: number;
}

export interface MeshHandle {
  mesh: LoadedMesh;
  release: () => void;
}

interface Entry {
  mesh: LoadedMesh;
  bytes: number;
  holders: number;
}

export interface GeometryStoreOptions {
  maxBytes: number;
  fetchBuffer: (url: string) => Promise<ArrayBuffer>;
  parse: (buffer: ArrayBuffer) => Promise<Float32Array>;
}

export function storageKey(url: string): string {
  try {
    return new URL(url, 'http://local').pathname;
  } catch {
    return url.split('?')[0] ?? url;
  }
}

export class GeometryStore {
  private readonly entries = new Map<string, Entry>();
  private readonly loading = new Map<string, Promise<Entry>>();
  private bytes = 0;

  constructor(private readonly opts: GeometryStoreOptions) {}

  async acquire(url: string): Promise<MeshHandle> {
    const key = storageKey(url);
    let entry = this.entries.get(key);
    if (entry) {
      this.entries.delete(key);
      this.entries.set(key, entry);
    } else {
      let pending = this.loading.get(key);
      if (!pending) {
        pending = this.load(url).finally(() => {
          this.loading.delete(key);
        });
        this.loading.set(key, pending);
      }
      entry = await pending;
      if (!this.entries.has(key)) {
        this.entries.set(key, entry);
        this.bytes += entry.bytes;
      }
    }
    entry.holders += 1;
    this.evict(key);
    let released = false;
    const held = entry;
    return {
      mesh: held.mesh,
      release: () => {
        if (released) return;
        released = true;
        held.holders -= 1;
        this.evict();
      },
    };
  }

  private async load(url: string): Promise<Entry> {
    const buffer = await this.opts.fetchBuffer(url);
    const positions = await this.opts.parse(buffer);
    return {
      mesh: { positions, triTotal: positions.length / 9 },
      bytes: positions.byteLength,
      holders: 0,
    };
  }

  private evict(keep?: string): void {
    for (const [key, entry] of this.entries) {
      if (this.bytes <= this.opts.maxBytes) break;
      if (entry.holders > 0 || key === keep) continue;
      this.entries.delete(key);
      this.bytes -= entry.bytes;
    }
  }

  stats(): { entries: number; bytes: number } {
    return { entries: this.entries.size, bytes: this.bytes };
  }
}
