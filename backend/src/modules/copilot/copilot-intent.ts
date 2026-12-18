const MEMORY_REQUEST =
  /\b(?:remember(?:s|ing)?|forget(?:s|ting)?|always|never|prefer(?:s|red)?|from\s+now\s+on)\b/i;

export function asksToChangeMemory(userText: string): boolean {
  return MEMORY_REQUEST.test(userText);
}

export function latestUserText(
  messages: ReadonlyArray<{ role: string; content: unknown }>,
): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === 'user') return typeof m.content === 'string' ? m.content : '';
  }
  return '';
}
