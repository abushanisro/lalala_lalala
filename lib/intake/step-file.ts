const ASSEMBLY_USE = 'NEXT_ASSEMBLY_USAGE_OCCURRENCE';
const PIECE_BYTES = 4 * 1024 * 1024;

export async function isOnePartStep(
  file: Pick<File, 'size' | 'slice'>,
): Promise<boolean> {
  try {
    let carried = '';
    for (let from = 0; from < file.size; from += PIECE_BYTES) {
      const text = carried + (await file.slice(from, from + PIECE_BYTES).text());
      if (text.toUpperCase().includes(ASSEMBLY_USE)) return false;
      carried = text.slice(-ASSEMBLY_USE.length);
    }
    return file.size > 0;
  } catch {
    return false;
  }
}

const MATERIAL_NAME = /REPRESENTATION\s*\(\s*'material name'\s*,\s*\(\s*(#\d+)/gi;
const TEXT_ITEM =
  /(#\d+)\s*=\s*DESCRIPTIVE_REPRESENTATION_ITEM\s*\(\s*'((?:[^']|'')*)'\s*,\s*'((?:[^']|'')*)'\s*\)/gi;
const MAX_TEXT_ITEMS = 5000;

export async function stepMaterial(
  file: Pick<File, 'size' | 'slice'>,
): Promise<string | null> {
  try {
    const named = new Set<string>(),
      items = new Map<string, string>();
    let carried = '';
    for (let from = 0; from < file.size; from += PIECE_BYTES) {
      const text = carried + (await file.slice(from, from + PIECE_BYTES).text());
      const whole =
        from + PIECE_BYTES >= file.size ? text.length : text.lastIndexOf(';') + 1;
      const read = text.slice(0, whole);
      carried = text.slice(whole);
      for (const match of read.matchAll(MATERIAL_NAME)) named.add(match[1] ?? '');
      for (const [, id = '', label = '', value = ''] of read.matchAll(TEXT_ITEM)) {
        if (items.size < MAX_TEXT_ITEMS)
          items.set(id, (value === '' ? label : value).replace(/''/g, "'").trim());
      }
    }
    const stated = new Set(
      [...named].flatMap((id) => {
        const value = items.get(id);
        return value ? [value] : [];
      }),
    );
    return stated.size === 1 ? ([...stated][0] ?? null) : null;
  } catch {
    return null;
  }
}
