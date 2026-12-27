export function sentences(text: string, flush = false) {
  const ready = [];
  let end = 0;
  for (const m of text.matchAll(/[^.!?\n]+[.!?](?=\s|$)|[^\n]+\n/g)) {
    if (m.index !== end && text.slice(end, m.index).trim()) break;
    ready.push(m[0].trim());
    end = m.index + m[0].length;
  }
  let rest = text.slice(end);
  if (flush && rest.trim()) {
    ready.push(rest.trim());
    rest = "";
  }
  return { ready, rest };
}
const maxRecordingMs = 89000;
export class VoiceGate {
  spoke: boolean;
  last: number;
  first: number | undefined;
  frames: number;
  constructor() {
    this.spoke = false;
    this.last = 0;
    this.frames = 0;
  }
  sample(rms: number, now: number) {
    this.first ??= now;
    if (rms > 0.018) {
      this.frames++;
      if (this.frames >= 2) this.spoke = true;
      this.last = now;
    }
    return this.spoke && now - this.last > 900;
  }
  /** What to do with the recording now. Sending a silent one would only pay for an empty transcript. */
  decide(
    rms: number,
    now: number,
    handsFree: boolean,
  ): "continue" | "send" | "discard" {
    const paused = this.sample(rms, now);
    if (now - this.first! > maxRecordingMs)
      return this.spoke || !handsFree ? "send" : "discard";
    return paused && handsFree ? "send" : "continue";
  }
}

// Preserve every character while respecting the speech API's UTF-16 text limit.
export function speechChunks(text: string): string[] {
  const chunks: string[] = [];
  while (text.length > 12000) {
    let end = 12000;
    const prefix = text.slice(0, end);
    const whitespace = [...prefix.matchAll(/\s/g)].at(-1);
    if (whitespace && whitespace.index > 0) end = whitespace.index + 1;
    else if (
      /[\uD800-\uDBFF]/.test(text[end - 1]) &&
      /[\uDC00-\uDFFF]/.test(text[end])
    )
      end--;
    chunks.push(text.slice(0, end));
    text = text.slice(end);
  }
  if (text) chunks.push(text);
  return chunks;
}

/**
 * Turns one reply's sentences, in order, into what is worth hearing. Code blocks are announced once and
 * skipped, and markdown is reduced to its words. "" means say nothing. The transcript keeps everything.
 */
export class SpokenText {
  private fence = "";
  next(segment: string): string {
    const text = segment.trim();
    const marker = /^(`{3,}|~{3,})(.*)$/.exec(text);
    if (this.fence) {
      if (marker?.[1].startsWith(this.fence) && !marker[2].trim())
        this.fence = "";
      return "";
    }
    if (marker && !marker[2].includes("```")) {
      this.fence = marker[1];
      return "There is a code block in the transcript.";
    }
    // Rules, table separators and the number of a list item carry no words.
    if (
      /^(?:[-*_]\s*){3,}$|^\|?(?:\s*:?-+:?\s*\|)+\s*(?::?-+:?)?$|^\d+[.)]$/.test(
        text,
      )
    )
      return "";
    const row = /^\|(.+)\|$/.exec(text);
    return (
      row
        ? row[1]
            .split("|")
            .map((c) => c.trim())
            .join(", ")
        : text
    )
      .replace(/^(?:#{1,6}|[-*+]|>)\s+/, "")
      .replace(/!?\[([^\]]+)\]\([^)\s]*\)/g, "$1")
      .replace(/https?:\/\/[^\s<>)]*[^\s<>).,;:!?]/g, "a link")
      .replace(/`+([^`]+)`+/g, "$1")
      .replace(/(\*\*|__)(?=\S)(.+?)\1/g, "$2")
      .trim();
  }
}
