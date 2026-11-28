// Reading a stream of events (text/event-stream) as it arrives: the text so far is cut into complete frames, and what is left over
// waits for more. Pure.

/**
 * The events in the complete frames of `buffer`, and the rest that is not yet a whole frame. A frame ends at a blank line; its
 * `data:` line is JSON. A frame with no data line (a comment such as ": ping", sent so a quiet stream is not cut) carries nothing, and
 * a data line that is not JSON is left out: one bad frame does not lose the stream.
 */
export function sseFrames(buffer: string): { events: unknown[]; rest: string } {
  const events: unknown[] = [];
  let rest = buffer.replace(/\r\n/g, "\n");
  for (let end = rest.indexOf("\n\n"); end !== -1; end = rest.indexOf("\n\n")) {
    const frame = rest.slice(0, end);
    rest = rest.slice(end + 2);
    const data = frame.split("\n").filter(line => line.startsWith("data:")).map(line => line.slice(5).trimStart()).join("\n");
    if (data === "") continue;
    try { events.push(JSON.parse(data)); } catch { /* not an event of ours */ }
  }
  return { events, rest };
}
