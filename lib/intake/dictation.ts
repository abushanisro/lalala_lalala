export interface HeardResults {
  readonly length: number;
  readonly [index: number]: {
    readonly isFinal: boolean;
    readonly 0: { readonly transcript: string };
  };
}

export function transcriptOf(results: HeardResults): string {
  return Array.from(results, (result) => result[0].transcript)
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
}

export function withDictation(before: string, heard: string): string {
  const said = heard.trim();
  if (said === '') return before;
  return before.trim() === '' ? said : `${before.replace(/\s+$/, '')} ${said}`;
}

export function dictationProblem(error: string): string | null {
  switch (error) {
    case 'aborted':
      return null;
    case 'not-allowed':
    case 'service-not-allowed':
      return "The microphone is blocked for this page. Allow it in the browser's site settings, then try again.";
    case 'audio-capture':
      return 'No microphone was found.';
    case 'no-speech':
      return 'Nothing was heard. Press the microphone and speak.';
    case 'network':
      return 'Speech recognition could not be reached. Check the connection, or type instead.';
    case 'language-not-supported':
      return "The browser's speech recognition does not take this language. Type instead.";
    default:
      return `Dictation stopped (${error}). Type instead, or try again.`;
  }
}
