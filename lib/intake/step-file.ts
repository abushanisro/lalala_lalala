// What a STEP file is, read from the file itself in the browser, before anything is sent anywhere.

/** The entity a STEP file places one part inside another with. A file of one part has none. */
const ASSEMBLY_USE = "NEXT_ASSEMBLY_USAGE_OCCURRENCE";
/** A STEP file is read a piece at a time: a large assembly is tens of megabytes, and its first use of a part is found early. */
const PIECE_BYTES = 4 * 1024 * 1024;

/**
 * Whether a STEP file holds one part and not an assembly of several. An assembly says where each part sits in it; a file with no
 * such placing is one part (of one body or of several). A file that cannot be read is not taken as one part: it is then imported
 * as it is, and the import says what it holds.
 */
export async function isOnePartStep(file: Pick<File, "size" | "slice">): Promise<boolean> {
  try {
    let carried = "";
    for (let from = 0; from < file.size; from += PIECE_BYTES) {
      const text = carried + await file.slice(from, from + PIECE_BYTES).text();
      if (text.toUpperCase().includes(ASSEMBLY_USE)) return false;
      carried = text.slice(-ASSEMBLY_USE.length);            // the word may be cut in two between one piece and the next
    }
    return file.size > 0;
  } catch {
    return false;
  }
}

/** The property a CAD system writes a part's material under, and the text entries a property's value can be. */
const MATERIAL_NAME = /REPRESENTATION\s*\(\s*'material name'\s*,\s*\(\s*(#\d+)/gi;
const TEXT_ITEM = /(#\d+)\s*=\s*DESCRIPTIVE_REPRESENTATION_ITEM\s*\(\s*'((?:[^']|'')*)'\s*,\s*'((?:[^']|'')*)'\s*\)/gi;
/** The most text entries kept while a file is read: a part has a handful of properties, and a file is not held in memory for them. */
const MAX_TEXT_ITEMS = 5000;

/**
 * The material a STEP file states for its part: the value of its "material name" property, as the CAD system wrote it ("Aluminum 6061
 * T6"). Null when the file states none, states more than one (a file of several parts: which is whose is not read here), or cannot be
 * read. It is what the file says, not a grade of the database: it is looked up there like a drawing's material.
 */
export async function stepMaterial(file: Pick<File, "size" | "slice">): Promise<string | null> {
  try {
    const named = new Set<string>(), items = new Map<string, string>();
    let carried = "";
    for (let from = 0; from < file.size; from += PIECE_BYTES) {
      const text = carried + await file.slice(from, from + PIECE_BYTES).text();
      // An entity ends at a semicolon: what follows the last one is read with the next piece.
      const whole = from + PIECE_BYTES >= file.size ? text.length : text.lastIndexOf(";") + 1;
      const read = text.slice(0, whole);
      carried = text.slice(whole);
      for (const match of read.matchAll(MATERIAL_NAME)) named.add(match[1] ?? "");
      for (const [, id = "", label = "", value = ""] of read.matchAll(TEXT_ITEM)) {
        // The entry's value, or its name where the value is left empty.
        if (items.size < MAX_TEXT_ITEMS) items.set(id, (value === "" ? label : value).replace(/''/g, "'").trim());
      }
    }
    const stated = new Set([...named].flatMap(id => { const value = items.get(id); return value ? [value] : []; }));
    return stated.size === 1 ? [...stated][0] ?? null : null;
  } catch {
    return null;
  }
}
