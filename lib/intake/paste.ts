const EXTENSION_OF_TYPE: Readonly<Record<string, string>> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'application/pdf': 'pdf',
};

export function pasteIsOfFiles(fileNames: readonly string[], plainText: string): boolean {
  if (fileNames.length === 0) return false;
  const text = plainText.trim();
  if (text === '') return true;
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  return (
    lines.length === fileNames.length &&
    lines.every((line, i) => {
      const name = fileNames[i] ?? '';
      return line === name || line.endsWith(`/${name}`) || line.endsWith(`\\${name}`);
    })
  );
}

export function pastedName(name: string, type: string, taken: readonly string[]): string {
  const own = name.trim();
  const generic = own === '' || /^image\.[a-z0-9]+$/i.test(own);
  if (!generic && !taken.includes(own)) return own;
  const dot = own.lastIndexOf('.');
  const extension =
    EXTENSION_OF_TYPE[type] ?? (dot > 0 ? own.slice(dot + 1).toLowerCase() : '');
  const stem = generic ? 'Pasted image' : own.slice(0, dot > 0 ? dot : own.length);
  const stems = new Set(taken.map((have) => have.replace(/\.[^.]+$/, '')));
  for (let n = 1; ; n += 1) {
    if (!stems.has(`${stem} ${n}`))
      return `${stem} ${n}${extension ? `.${extension}` : ''}`;
  }
}

export function pastedNames(
  files: readonly { name: string; type: string }[],
  taken: readonly string[],
): string[] {
  const names: string[] = [];
  for (const file of files)
    names.push(pastedName(file.name, file.type, [...taken, ...names]));
  return names;
}
