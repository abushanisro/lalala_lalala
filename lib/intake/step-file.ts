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
