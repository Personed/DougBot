import { inflateSync } from "node:zlib";
import type { PdfImage } from "../office/pdf-images";
import { escapePdfString } from "../pdf";

/**
 * A drawn signature put on a page of a PDF someone sent (docs/adr/doug-0171-draw-to-sign.md), in pure TypeScript, as
 * an incremental update: the original bytes stay as they were, byte for byte, and the signature, its caption and the
 * page that shows them are appended after them with a cross-reference section of their own, the way PDF editors save
 * an annotation. So whoever holds the original can check that nothing in it changed (its bytes are the signed file's
 * first bytes), and readers that show only the last state show the signature.
 *
 * It reads what it needs and nothing more: the cross-reference chain (tables, streams and hybrids, `/Prev` followed),
 * compressed object streams, the page tree with its inherited `/Resources`, `/MediaBox`, `/CropBox` and `/Rotate`.
 * A file whose cross-references are broken is read again by scanning its objects. An encrypted PDF is refused
 * (`SignPdfError`): writing into it would need its password.
 */

export class SignPdfError extends Error {
  constructor(
    readonly code: "not_pdf" | "encrypted" | "unreadable" | "no_page",
    message: string,
  ) {
    super(message);
  }
}

// ── Values ───────────────────────────────────────────────────────────────────

export type PdfValue =
  | { k: "num"; v: number; raw: string }
  | { k: "name"; v: string }
  | { k: "str"; bytes: Uint8Array }
  | { k: "bool"; v: boolean }
  | { k: "null" }
  | { k: "ref"; n: number; g: number }
  | { k: "arr"; v: PdfValue[] }
  | { k: "dict"; v: Map<string, PdfValue>; stream?: Uint8Array };

type Dict = Map<string, PdfValue>;

const WS = new Set([0, 9, 10, 12, 13, 32]);
const DELIM = new Set([40, 41, 60, 62, 91, 93, 123, 125, 47, 37]);
const isRegular = (c: number | undefined) => c !== undefined && !WS.has(c) && !DELIM.has(c);
const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)$/;
const INT = /^\d+$/;

/** Deepest nesting of arrays and dictionaries read (a hostile file can't take the stack). */
const MAX_DEPTH = 64;

class Lexer {
  constructor(
    readonly b: Uint8Array,
    public i: number,
  ) {}

  skip() {
    const b = this.b;
    while (this.i < b.length) {
      const c = b[this.i] as number;
      if (WS.has(c)) this.i++;
      else if (c === 37) {
        while (this.i < b.length && b[this.i] !== 10 && b[this.i] !== 13) this.i++;
      } else break;
    }
  }

  /** A run of regular characters (a keyword or a number) without moving past what follows it. */
  word(): string {
    this.skip();
    const start = this.i;
    while (isRegular(this.b[this.i])) this.i++;
    return latin1(this.b, start, this.i);
  }

  value(depth = 0): PdfValue {
    if (depth > MAX_DEPTH) throw new SignPdfError("unreadable", "nested too deep");
    this.skip();
    const b = this.b;
    const c = b[this.i];
    if (c === undefined) throw new SignPdfError("unreadable", "ended early");
    if (c === 47) {
      this.i++;
      const start = this.i;
      while (isRegular(b[this.i])) this.i++;
      return { k: "name", v: latin1(b, start, this.i) };
    }
    if (c === 60 && b[this.i + 1] === 60) {
      this.i += 2;
      const v: Dict = new Map();
      for (;;) {
        this.skip();
        if (b[this.i] === 62 && b[this.i + 1] === 62) {
          this.i += 2;
          return { k: "dict", v };
        }
        const key = this.value(depth + 1);
        if (key.k !== "name") throw new SignPdfError("unreadable", "a dictionary key isn't a name");
        v.set(key.v, this.value(depth + 1));
      }
    }
    if (c === 60) {
      const end = b.indexOf(62, this.i);
      if (end < 0) throw new SignPdfError("unreadable", "a hex string never ends");
      const hex = latin1(b, this.i + 1, end).replace(/[^0-9a-fA-F]/g, "");
      this.i = end + 1;
      const even = hex.length % 2 ? `${hex}0` : hex;
      const out = new Uint8Array(even.length / 2);
      for (let k = 0; k < out.length; k++) out[k] = Number.parseInt(even.slice(k * 2, k * 2 + 2), 16);
      return { k: "str", bytes: out };
    }
    if (c === 40) return { k: "str", bytes: this.literal() };
    if (c === 91) {
      this.i++;
      const v: PdfValue[] = [];
      for (;;) {
        this.skip();
        if (b[this.i] === 93) {
          this.i++;
          return { k: "arr", v };
        }
        if (this.i >= b.length) throw new SignPdfError("unreadable", "an array never ends");
        v.push(this.value(depth + 1));
      }
    }
    const word = this.word();
    if (NUMBER.test(word)) {
      if (INT.test(word)) {
        // `n g R`: two whole numbers and R.
        const back = this.i;
        const gen = this.word();
        if (INT.test(gen)) {
          const r = this.word();
          if (r === "R") return { k: "ref", n: Number(word), g: Number(gen) };
        }
        this.i = back;
      }
      return { k: "num", v: Number(word), raw: word };
    }
    if (word === "true" || word === "false") return { k: "bool", v: word === "true" };
    if (word === "null") return { k: "null" };
    throw new SignPdfError("unreadable", `unexpected ${word ? `"${word.slice(0, 20)}"` : "character"}`);
  }

  private literal(): Uint8Array {
    const b = this.b;
    const out: number[] = [];
    let depth = 0;
    this.i++;
    while (this.i < b.length) {
      const c = b[this.i++] as number;
      if (c === 92) {
        const e = b[this.i++];
        if (e === undefined) break;
        const simple: Record<number, number> = { 110: 10, 114: 13, 116: 9, 98: 8, 102: 12, 40: 40, 41: 41, 92: 92 };
        if (simple[e] !== undefined) out.push(simple[e] as number);
        else if (e >= 48 && e <= 55) {
          let code = e - 48;
          for (let k = 0; k < 2 && (b[this.i] ?? 0) >= 48 && (b[this.i] ?? 0) <= 55; k++) {
            code = code * 8 + ((b[this.i++] as number) - 48);
          }
          out.push(code & 0xff);
        } else if (e === 13) {
          if (b[this.i] === 10) this.i++;
        } else if (e !== 10) out.push(e);
      } else if (c === 40) {
        depth++;
        out.push(c);
      } else if (c === 41) {
        if (depth === 0) return Uint8Array.from(out);
        depth--;
        out.push(c);
      } else out.push(c);
    }
    throw new SignPdfError("unreadable", "a string never ends");
  }
}

function latin1(b: Uint8Array, start: number, end: number): string {
  let out = "";
  for (let i = start; i < end; i += 8192) out += String.fromCharCode(...b.subarray(i, Math.min(end, i + 8192)));
  return out;
}

const dictOf = (v: PdfValue | undefined): Dict | null => (v?.k === "dict" ? v.v : null);
const numOf = (v: PdfValue | undefined): number | null => (v?.k === "num" ? v.v : null);
const nameOf = (v: PdfValue | undefined): string | null => (v?.k === "name" ? v.v : null);

// ── Serializing ──────────────────────────────────────────────────────────────

const hex2 = (n: number) => n.toString(16).padStart(2, "0");

export function serialize(v: PdfValue): string {
  switch (v.k) {
    case "num":
      return v.raw;
    case "name":
      return `/${v.v}`;
    case "str":
      return `<${Array.from(v.bytes, hex2).join("")}>`;
    case "bool":
      return v.v ? "true" : "false";
    case "null":
      return "null";
    case "ref":
      return `${v.n} ${v.g} R`;
    case "arr":
      return `[${v.v.map(serialize).join(" ")}]`;
    case "dict":
      return `<< ${[...v.v].map(([key, val]) => `/${key} ${serialize(val)}`).join(" ")} >>`;
  }
}

const num = (n: number): PdfValue => {
  const raw = Number.isInteger(n) ? String(n) : n.toFixed(4).replace(/0+$/, "").replace(/\.$/, "");
  return { k: "num", v: n, raw };
};
const ref = (n: number, g = 0): PdfValue => ({ k: "ref", n, g });
const name = (v: string): PdfValue => ({ k: "name", v });

// ── Streams ──────────────────────────────────────────────────────────────────

/** The most bytes a cross-reference or object stream inflates to. */
const STREAM_BYTES = 64 * 1024 * 1024;

/** A stream's data with its filters undone: only Flate, with or without PNG predictors (what cross-reference streams use). */
function decodeStream(dict: Dict, data: Uint8Array): Uint8Array {
  const filter = dict.get("Filter");
  const filters = filter?.k === "arr" ? filter.v.map(nameOf) : filter ? [nameOf(filter)] : [];
  const parmsRaw = dict.get("DecodeParms");
  const parms = parmsRaw?.k === "arr" ? parmsRaw.v.map(dictOf) : [dictOf(parmsRaw)];
  let out = data;
  filters.forEach((f, k) => {
    if (f !== "FlateDecode" && f !== "Fl") throw new SignPdfError("unreadable", `stream filter ${f} isn't read here`);
    out = new Uint8Array(inflateSync(out, { maxOutputLength: STREAM_BYTES }));
    const p = parms[k] ?? null;
    const predictor = numOf(p?.get("Predictor")) ?? 1;
    if (predictor >= 10) out = unpredict(out, p as Dict);
  });
  return out;
}

function unpredict(data: Uint8Array, p: Dict): Uint8Array {
  const colors = numOf(p.get("Colors")) ?? 1;
  const bits = numOf(p.get("BitsPerComponent")) ?? 8;
  const columns = numOf(p.get("Columns")) ?? 1;
  const bpp = Math.max(1, Math.ceil((colors * bits) / 8));
  const row = Math.ceil((colors * bits * columns) / 8);
  const rows = Math.floor(data.length / (row + 1));
  const out = new Uint8Array(rows * row);
  for (let r = 0; r < rows; r++) {
    const type = data[r * (row + 1)];
    const src = r * (row + 1) + 1;
    const at = r * row;
    for (let x = 0; x < row; x++) {
      const raw = data[src + x] as number;
      const left = x >= bpp ? (out[at + x - bpp] as number) : 0;
      const up = r > 0 ? (out[at - row + x] as number) : 0;
      const upLeft = r > 0 && x >= bpp ? (out[at - row + x - bpp] as number) : 0;
      let v = raw;
      if (type === 1) v = raw + left;
      else if (type === 2) v = raw + up;
      else if (type === 3) v = raw + ((left + up) >> 1);
      else if (type === 4) {
        const pa = Math.abs(up - upLeft);
        const pb = Math.abs(left - upLeft);
        const pc = Math.abs(left + up - 2 * upLeft);
        v = raw + (pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft);
      }
      out[at + x] = v & 0xff;
    }
  }
  return out;
}

// ── The file ─────────────────────────────────────────────────────────────────

type Entry = { type: "at"; offset: number; gen: number } | { type: "in"; stream: number } | null;

/** The most objects a page-tree walk visits (a cycle or a hostile tree ends it). */
const MAX_TREE = 200_000;

class PdfFile {
  readonly entries = new Map<number, Entry>();
  trailer: Dict = new Map();
  /** Whether the newest cross-reference section is a stream (the update writes the same kind). */
  xrefStream = false;
  startxref = -1;
  private readonly cache = new Map<number, PdfValue>();
  private readonly objectStreams = new Map<number, { data: Uint8Array; offsets: Map<number, number> }>();

  constructor(readonly b: Uint8Array) {
    if (latin1(b, 0, Math.min(b.length, 1024)).indexOf("%PDF-") < 0) {
      throw new SignPdfError("not_pdf", "not a PDF");
    }
    try {
      this.readXrefChain();
      this.catalog();
    } catch (e) {
      if (e instanceof SignPdfError && e.code === "encrypted") throw e;
      this.rebuild();
    }
    if (this.trailer.get("Encrypt")) throw new SignPdfError("encrypted", "the PDF is encrypted");
  }

  private readXrefChain() {
    const tail = latin1(this.b, Math.max(0, this.b.length - 2048), this.b.length);
    const at = tail.lastIndexOf("startxref");
    if (at < 0) throw new SignPdfError("unreadable", "no startxref");
    const offset = Number(/startxref\s+(\d+)/.exec(tail.slice(at))?.[1] ?? Number.NaN);
    if (!Number.isFinite(offset)) throw new SignPdfError("unreadable", "bad startxref");
    this.startxref = offset;
    const seen = new Set<number>();
    let next: number | null = offset;
    let first = true;
    while (next !== null && !seen.has(next) && seen.size < 1000) {
      seen.add(next);
      const section = this.readXrefAt(next);
      if (first) {
        this.trailer = section.trailer;
        this.xrefStream = section.stream;
        first = false;
      }
      // A hybrid file's table names its stream of compressed objects too.
      const hybrid = numOf(section.trailer.get("XRefStm"));
      if (hybrid !== null && !seen.has(hybrid)) {
        seen.add(hybrid);
        this.readXrefAt(hybrid);
      }
      next = numOf(section.trailer.get("Prev"));
    }
  }

  private readXrefAt(offset: number): { trailer: Dict; stream: boolean } {
    const lx = new Lexer(this.b, offset);
    lx.skip();
    if (latin1(this.b, lx.i, lx.i + 4) === "xref") {
      lx.i += 4;
      for (;;) {
        const word = lx.word();
        if (word === "trailer") break;
        if (!INT.test(word)) throw new SignPdfError("unreadable", "bad xref table");
        const start = Number(word);
        const count = Number(lx.word());
        // Each entry takes at least six bytes: a count past what the file holds is a broken table.
        if (!Number.isFinite(count) || count * 6 > this.b.length - lx.i) {
          throw new SignPdfError("unreadable", "bad xref table");
        }
        for (let k = 0; k < count; k++) {
          const off = Number(lx.word());
          const gen = Number(lx.word());
          const kind = lx.word();
          const n = start + k;
          if (this.entries.has(n)) continue;
          this.entries.set(n, kind === "n" && off > 0 ? { type: "at", offset: off, gen } : null);
        }
      }
      const trailer = dictOf(lx.value());
      if (!trailer) throw new SignPdfError("unreadable", "bad trailer");
      return { trailer, stream: false };
    }
    const obj = this.objectAt(offset);
    const dict = dictOf(obj.value);
    if (!dict || nameOf(dict.get("Type")) !== "XRef" || obj.value.k !== "dict" || !obj.value.stream) {
      throw new SignPdfError("unreadable", "startxref points at nothing");
    }
    if (dict.get("Encrypt")) throw new SignPdfError("encrypted", "the PDF is encrypted");
    const data = decodeStream(dict, obj.value.stream);
    const w = dict.get("W");
    const widths = w?.k === "arr" ? w.v.map((x) => numOf(x) ?? 0) : [];
    if (widths.length !== 3) throw new SignPdfError("unreadable", "bad xref stream");
    const size = numOf(dict.get("Size")) ?? 0;
    const index = dict.get("Index");
    const ranges = index?.k === "arr" ? index.v.map((x) => numOf(x) ?? 0) : [0, size];
    const [w0, w1, w2] = widths as [number, number, number];
    const step = w0 + w1 + w2;
    let pos = 0;
    const field = (width: number) => {
      let v = 0;
      for (let k = 0; k < width; k++) v = v * 256 + (data[pos++] ?? 0);
      return v;
    };
    for (let r = 0; r + 1 < ranges.length; r += 2) {
      const start = ranges[r] as number;
      const count = ranges[r + 1] as number;
      for (let k = 0; k < count && pos + step <= data.length; k++) {
        const type = w0 === 0 ? 1 : field(w0);
        const f1 = field(w1);
        const f2 = field(w2);
        const n = start + k;
        if (this.entries.has(n)) continue;
        if (type === 1) this.entries.set(n, { type: "at", offset: f1, gen: f2 });
        else if (type === 2) this.entries.set(n, { type: "in", stream: f1 });
        else this.entries.set(n, null);
      }
    }
    return { trailer: dict, stream: true };
  }

  /** The indirect object at `offset`: its number, generation and value (a stream's raw data on the dictionary). */
  objectAt(offset: number): { n: number; g: number; value: PdfValue } {
    const lx = new Lexer(this.b, offset);
    const n = Number(lx.word());
    const g = Number(lx.word());
    if (lx.word() !== "obj" || !Number.isFinite(n) || !Number.isFinite(g)) {
      throw new SignPdfError("unreadable", `no object at ${offset}`);
    }
    const value = lx.value();
    if (value.k === "dict") {
      const back = lx.i;
      if (lx.word() === "stream") {
        let start = lx.i;
        if (this.b[start] === 13) start++;
        if (this.b[start] === 10) start++;
        const length = this.lengthOf(value.v.get("Length"));
        let end = length !== null ? start + length : -1;
        const after = end >= 0 ? latin1(this.b, end, Math.min(this.b.length, end + 32)) : "";
        if (end < 0 || end > this.b.length || !/^\s*endstream/.test(after)) {
          const found = latin1(this.b, start, Math.min(this.b.length, start + STREAM_BYTES)).indexOf("endstream");
          if (found < 0) throw new SignPdfError("unreadable", "a stream never ends");
          end = start + found;
          while (end > start && (this.b[end - 1] === 10 || this.b[end - 1] === 13)) end--;
        }
        value.stream = this.b.subarray(start, end);
      } else lx.i = back;
    }
    return { n, g, value };
  }

  private lengthOf(v: PdfValue | undefined): number | null {
    if (v?.k === "num") return v.v;
    if (v?.k === "ref") {
      const e = this.entries.get(v.n);
      if (e?.type === "at") {
        try {
          return numOf(this.objectAt(e.offset).value);
        } catch {
          return null;
        }
      }
    }
    return null;
  }

  get(n: number): PdfValue {
    const hit = this.cache.get(n);
    if (hit) return hit;
    const e = this.entries.get(n);
    let value: PdfValue = { k: "null" };
    if (e?.type === "at") value = this.objectAt(e.offset).value;
    else if (e?.type === "in") value = this.fromObjectStream(e.stream, n);
    this.cache.set(n, value);
    return value;
  }

  resolve(v: PdfValue | undefined, depth = 0): PdfValue | undefined {
    if (v?.k !== "ref" || depth > 32) return v;
    return this.resolve(this.get(v.n), depth + 1);
  }

  genOf(n: number): number {
    const e = this.entries.get(n);
    return e?.type === "at" ? e.gen : 0;
  }

  private fromObjectStream(stream: number, n: number): PdfValue {
    let os = this.objectStreams.get(stream);
    if (!os) {
      const e = this.entries.get(stream);
      if (e?.type !== "at") throw new SignPdfError("unreadable", "an object stream is missing");
      const obj = this.objectAt(e.offset).value;
      if (obj.k !== "dict" || !obj.stream) throw new SignPdfError("unreadable", "an object stream isn't a stream");
      const data = decodeStream(obj.v, obj.stream);
      const count = numOf(obj.v.get("N")) ?? 0;
      const first = numOf(obj.v.get("First")) ?? 0;
      const lx = new Lexer(data, 0);
      const offsets = new Map<number, number>();
      for (let k = 0; k < count; k++) {
        const on = Number(lx.word());
        const off = Number(lx.word());
        if (!Number.isFinite(on) || !Number.isFinite(off)) break;
        offsets.set(on, first + off);
      }
      os = { data, offsets };
      this.objectStreams.set(stream, os);
    }
    const at = os.offsets.get(n);
    return at === undefined ? { k: "null" } : new Lexer(os.data, at).value();
  }

  catalog(): Dict {
    const root = dictOf(this.resolve(this.trailer.get("Root")));
    if (!root) throw new SignPdfError("unreadable", "no catalog");
    return root;
  }

  /** Cross-references read again from the objects themselves, for a file whose own are broken. */
  private rebuild() {
    this.entries.clear();
    this.cache.clear();
    this.objectStreams.clear();
    this.xrefStream = false;
    const text = latin1(this.b, 0, this.b.length);
    const objects = /(?:^|[\r\n\s])(\d{1,10})\s+(\d{1,5})\s+obj\b/g;
    for (let m = objects.exec(text); m; m = objects.exec(text)) {
      const offset = m.index + (m[0].length - m[0].trimStart().length);
      this.entries.set(Number(m[1]), { type: "at", offset, gen: Number(m[2]) });
    }
    // Objects inside object streams, unless a direct one says otherwise.
    for (const [n, e] of [...this.entries]) {
      if (e?.type !== "at") continue;
      try {
        const v = this.objectAt(e.offset).value;
        if (v.k === "dict" && nameOf(v.v.get("Type")) === "ObjStm" && v.stream) {
          const data = decodeStream(v.v, v.stream);
          const lx = new Lexer(data, 0);
          const count = numOf(v.v.get("N")) ?? 0;
          for (let k = 0; k < count; k++) {
            const on = Number(lx.word());
            lx.word();
            if (Number.isFinite(on) && !this.entries.has(on)) this.entries.set(on, { type: "in", stream: n });
          }
        }
        if (v.k === "dict" && nameOf(v.v.get("Type")) === "XRef" && v.v.get("Root")) this.trailer = v.v;
      } catch {
        // An object that doesn't read stays out.
      }
    }
    const trailers = [...text.matchAll(/trailer\s*<</g)];
    const last = trailers[trailers.length - 1];
    if (last) {
      try {
        const t = dictOf(new Lexer(this.b, (last.index ?? 0) + "trailer".length).value());
        if (t?.get("Root")) this.trailer = t;
      } catch {
        // Keep the stream's.
      }
    }
    if (!this.trailer.get("Root")) {
      for (const [n] of this.entries) {
        try {
          const d = dictOf(this.get(n));
          if (d && nameOf(d.get("Type")) === "Catalog") {
            this.trailer = new Map([["Root", ref(n, this.genOf(n))]]);
            break;
          }
        } catch {
          // Next.
        }
      }
    }
    if (!this.trailer.get("Root")) throw new SignPdfError("unreadable", "no catalog");
    const size = Math.max(0, ...this.entries.keys()) + 1;
    this.trailer.set("Size", num(Math.max(size, numOf(this.trailer.get("Size")) ?? 0)));
    // With no cross-references of its own to follow, the update points at none (a full table comes with it).
    this.startxref = -1;
  }

  /** The page `index` (0-based; past the end: the last) with what it inherits, and how many pages there are. */
  page(index: number): {
    n: number;
    g: number;
    dict: Dict;
    inherited: { resources?: PdfValue; box?: number[]; rotate: number };
    count: number;
  } {
    const pagesRef = this.catalog().get("Pages");
    const leaves: { n: number; g: number; dict: Dict; inherited: Dict }[] = [];
    const seen = new Set<number>();
    const walk = (node: PdfValue | undefined, inherited: Dict, visits: { left: number }) => {
      if (visits.left-- <= 0) return;
      if (node?.k !== "ref" || seen.has(node.n)) return;
      seen.add(node.n);
      const dict = dictOf(this.resolve(node));
      if (!dict) return;
      const next = new Map(inherited);
      for (const key of ["Resources", "MediaBox", "CropBox", "Rotate"]) {
        const v = dict.get(key);
        if (v) next.set(key, v);
      }
      const kids = this.resolve(dict.get("Kids"));
      if (nameOf(dict.get("Type")) === "Pages" || kids?.k === "arr") {
        if (kids?.k === "arr") for (const kid of kids.v) walk(kid, next, visits);
        return;
      }
      leaves.push({ n: node.n, g: node.g, dict, inherited: next });
    };
    walk(pagesRef, new Map(), { left: MAX_TREE });
    if (leaves.length === 0) throw new SignPdfError("no_page", "the PDF has no pages");
    const leaf = leaves[Math.max(0, Math.min(index, leaves.length - 1))] as (typeof leaves)[number];
    const boxOf = (v: PdfValue | undefined) => {
      const arr = this.resolve(v);
      if (arr?.k !== "arr" || arr.v.length !== 4) return undefined;
      const nums = arr.v.map((x) => numOf(this.resolve(x)));
      return nums.every((x) => x !== null) ? (nums as number[]) : undefined;
    };
    const box = boxOf(leaf.inherited.get("CropBox")) ?? boxOf(leaf.inherited.get("MediaBox"));
    const rotate = numOf(this.resolve(leaf.inherited.get("Rotate"))) ?? 0;
    return {
      n: leaf.n,
      g: leaf.g,
      dict: leaf.dict,
      inherited: { resources: leaf.inherited.get("Resources"), box, rotate },
      count: leaves.length,
    };
  }
}

/** How many pages a PDF has, as the stamper reads it (null when it can't). */
export function pdfPageCount(bytes: Uint8Array): number | null {
  try {
    return new PdfFile(bytes).page(0).count;
  } catch {
    return null;
  }
}

// ── Stamping ─────────────────────────────────────────────────────────────────

/** Where the signature goes, as the page is seen (upright, after its `/Rotate`): fractions of its width and height from its top-left corner. */
export interface SignatureBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface StampInput {
  image: PdfImage;
  /** 1-based; past the last page, or absent: the last page. */
  page?: number;
  box: SignatureBox;
  /** Lines under the signature (the signer's name, the date), in a small font. */
  caption?: string[];
}

const fmt = (n: number) => {
  const s = n.toFixed(3);
  return s.includes(".") ? s.replace(/0+$/, "").replace(/\.$/, "") : s;
};

/** A matrix from the page as seen (x right, y down, in points) to its user space, for each `/Rotate`. */
function seenToUser(box: number[], rotate: number) {
  const [x0, y0, x1, y1] = [
    Math.min(box[0] as number, box[2] as number),
    Math.min(box[1] as number, box[3] as number),
    Math.max(box[0] as number, box[2] as number),
    Math.max(box[1] as number, box[3] as number),
  ];
  const w = x1 - x0;
  const h = y1 - y0;
  const turn = (((Math.round(rotate / 90) * 90) % 360) + 360) % 360;
  switch (turn) {
    case 90:
      return { m: [0, 1, 1, 0, x0, y0], seenW: h, seenH: w };
    case 180:
      return { m: [-1, 0, 0, 1, x1, y0], seenW: w, seenH: h };
    case 270:
      return { m: [0, -1, -1, 0, x1, y1], seenW: h, seenH: w };
    default:
      return { m: [1, 0, 0, -1, x0, y1], seenW: w, seenH: h };
  }
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Number.isFinite(v) ? v : lo));

/** A name for a resource that the dictionary doesn't use yet. */
function freeName(dict: Dict | null, base: string) {
  let k = 1;
  while (dict?.has(k === 1 ? base : `${base}${k}`)) k++;
  return k === 1 ? base : `${base}${k}`;
}

const enc = new TextEncoder();
const bytesOf = (s: string) => {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
};

/**
 * The PDF with the signature drawn on the page, as an incremental update after its original bytes. Throws
 * `SignPdfError` for a file it can't write into.
 */
export function stampPdf(original: Uint8Array, input: StampInput): Uint8Array {
  const file = new PdfFile(original);
  const page = file.page(input.page ? input.page - 1 : Number.MAX_SAFE_INTEGER);
  const pageBox = page.inherited.box ?? [0, 0, 612, 792];
  const { m, seenW, seenH } = seenToUser(pageBox, page.inherited.rotate);

  // The box on the page as seen, in points; the picture fits it, sitting on its bottom-left (on the line).
  const bx = clamp(input.box.x, 0, 1) * seenW;
  const by = clamp(input.box.y, 0, 1) * seenH;
  const bw = clamp(input.box.width, 0.02, 1) * seenW;
  const bh = clamp(input.box.height, 0.01, 1) * seenH;
  const img = input.image;
  const turned = img.turn === 90 || img.turn === 270;
  const iw = turned ? img.height : img.width;
  const ih = turned ? img.width : img.height;
  const scale = Math.min(bw / iw, bh / ih);
  const w = iw * scale;
  const h = ih * scale;
  const ix = bx;
  const iy = by + bh - h;

  // Objects added: numbered from the trailer's size on.
  let next = Math.max(numOf(file.trailer.get("Size")) ?? 0, Math.max(0, ...file.entries.keys()) + 1);
  const added: { n: number; g: number; body: Uint8Array }[] = [];
  const addStream = (dict: string, data: Uint8Array, n = next++) => {
    const head = enc.encode(`${n} 0 obj\n<< ${dict} /Length ${data.byteLength} >>\nstream\n`);
    const tail = enc.encode("\nendstream\nendobj\n");
    const body = new Uint8Array(head.length + data.length + tail.length);
    body.set(head, 0);
    body.set(data, head.length);
    body.set(tail, head.length + data.length);
    added.push({ n, g: 0, body });
    return n;
  };
  const addObject = (text: string, n = next++, g = 0) => {
    added.push({ n, g, body: bytesOf(`${n} ${g} obj\n${text}\nendobj\n`) });
    return n;
  };

  const mask = img.mask
    ? addStream(
        `/Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode`,
        img.mask,
      )
    : null;
  const imageId = addStream(
    `/Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} ${img.dict}${mask ? ` /SMask ${mask} 0 R` : ""}`,
    img.data,
  );
  const caption = (input.caption ?? []).map((line) => line.replace(/\s+/g, " ").trim()).filter(Boolean);
  const fontId = caption.length
    ? addObject("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>")
    : null;

  // Resources: the page's own or inherited, with the picture (and the caption's font) added under free names.
  const resources = new Map(dictOf(file.resolve(page.inherited.resources)) ?? []);
  const xobjects = new Map(dictOf(file.resolve(resources.get("XObject"))) ?? []);
  const imageName = freeName(xobjects, "DougSig");
  xobjects.set(imageName, ref(imageId));
  resources.set("XObject", { k: "dict", v: xobjects });
  let fontName = "";
  if (fontId !== null) {
    const fonts = new Map(dictOf(file.resolve(resources.get("Font"))) ?? []);
    fontName = freeName(fonts, "DougSigF");
    fonts.set(fontName, ref(fontId));
    resources.set("Font", { k: "dict", v: fonts });
  }

  // The drawing, in the page as seen; whatever the page's own content leaves on the graphics state is undone first.
  const ops = ["Q", "q", `${m.map(fmt).join(" ")} cm`, "q"];
  ops.push(`1 0 0 1 ${fmt(ix + w / 2)} ${fmt(iy + h / 2)} cm`);
  if (img.turn) {
    const r = (img.turn * Math.PI) / 180;
    ops.push(`${fmt(Math.cos(r))} ${fmt(Math.sin(r))} ${fmt(-Math.sin(r))} ${fmt(Math.cos(r))} 0 0 cm`);
  }
  const sw = turned ? h : w;
  const sh = turned ? w : h;
  ops.push(`${fmt(sw)} 0 0 ${fmt(-sh)} ${fmt(-sw / 2)} ${fmt(sh / 2)} cm /${imageName} Do`, "Q");
  if (fontId !== null) {
    const size = clamp(Math.min(9, seenH / 70), 6, 9);
    caption.forEach((line, k) => {
      const baseline = by + bh + size * 1.3 * (k + 1);
      ops.push(
        `BT 0.35 g /${fontName} ${fmt(size)} Tf 1 0 0 -1 ${fmt(bx)} ${fmt(baseline)} Tm (${escapePdfString(line)}) Tj ET`,
      );
    });
  }
  ops.push("Q");
  const before = addStream("", bytesOf("q\n"));
  const drawing = addStream("", bytesOf(ops.join("\n")));

  // The page again, same number: its contents wrapped, its resources with the picture.
  const contents: PdfValue[] = [ref(before)];
  const own = page.dict.get("Contents");
  const resolved = own?.k === "ref" ? file.resolve(own) : own;
  if (resolved?.k === "arr") contents.push(...resolved.v.filter((v) => v.k === "ref"));
  else if (own?.k === "ref") contents.push(own);
  contents.push(ref(drawing));
  const pageDict = new Map(page.dict);
  pageDict.set("Contents", { k: "arr", v: contents });
  pageDict.set("Resources", { k: "dict", v: resources });
  addObject(serialize({ k: "dict", v: pageDict }), page.n, page.g);

  return appendUpdate(original, file, added, next);
}

/** Appends the objects and a cross-reference section for them (the same kind as the file's newest one). */
function appendUpdate(
  original: Uint8Array,
  file: PdfFile,
  added: { n: number; g: number; body: Uint8Array }[],
  nextNumber: number,
): Uint8Array {
  const parts: Uint8Array[] = [original];
  let length = original.length;
  const last = original[original.length - 1];
  if (last !== 10 && last !== 13) {
    parts.push(bytesOf("\n"));
    length++;
  }
  const offsets = new Map<number, { offset: number; g: number }>();
  for (const o of added) {
    offsets.set(o.n, { offset: length, g: o.g });
    parts.push(o.body);
    length += o.body.length;
  }
  const keep = new Map<string, PdfValue>();
  for (const key of ["Root", "Info", "ID"]) {
    const v = file.trailer.get(key);
    if (v) keep.set(key, v);
  }
  const rebuilt = file.startxref < 0;
  if (rebuilt) {
    // Cross-references read by scanning: a full table of everything that reads, plus what was added.
    for (const [n, e] of file.entries) {
      if (e?.type === "at" && !offsets.has(n)) offsets.set(n, { offset: e.offset, g: e.gen });
    }
  }
  const xrefAt = length;
  let tail: string;
  if (file.xrefStream && !rebuilt) {
    const self = nextNumber;
    offsets.set(self, { offset: xrefAt, g: 0 });
    const nums = [...offsets.keys()].sort((a, b) => a - b);
    const index: number[] = [];
    const rows: number[] = [];
    for (const n of nums) {
      const lastStart = index.length - 2;
      if (index.length && (index[lastStart] as number) + (index[lastStart + 1] as number) === n) {
        index[lastStart + 1] = (index[lastStart + 1] as number) + 1;
      } else index.push(n, 1);
      const e = offsets.get(n) as { offset: number; g: number };
      rows.push(1, (e.offset >>> 24) & 0xff, (e.offset >>> 16) & 0xff, (e.offset >>> 8) & 0xff, e.offset & 0xff);
      rows.push((e.g >> 8) & 0xff, e.g & 0xff);
    }
    const data = Uint8Array.from(rows);
    const dict = new Map<string, PdfValue>([
      ["Type", name("XRef")],
      ["Size", num(self + 1)],
      ["W", { k: "arr", v: [num(1), num(4), num(2)] }],
      ["Index", { k: "arr", v: index.map(num) }],
      ...keep,
      ["Prev", num(file.startxref)],
      ["Length", num(data.length)],
    ]);
    const head = bytesOf(`${self} 0 obj\n${serialize({ k: "dict", v: dict })}\nstream\n`);
    const end = bytesOf("\nendstream\nendobj\n");
    parts.push(head, data, end);
    tail = `startxref\n${xrefAt}\n%%EOF\n`;
  } else {
    const nums = [...offsets.keys()].sort((a, b) => a - b);
    // The free list's head first, as editors write it in an update too (some readers expect a table to start at 0).
    const lines: string[] = ["xref", "0 1", "0000000000 65535 f "];
    let k = 0;
    while (k < nums.length) {
      let end = k;
      while (end + 1 < nums.length && (nums[end + 1] as number) === (nums[end] as number) + 1) end++;
      lines.push(`${nums[k]} ${end - k + 1}`);
      for (let j = k; j <= end; j++) {
        const e = offsets.get(nums[j] as number) as { offset: number; g: number };
        lines.push(`${String(e.offset).padStart(10, "0")} ${String(e.g).padStart(5, "0")} n `);
      }
      k = end + 1;
    }
    const dict = new Map<string, PdfValue>([["Size", num(nextNumber)], ...keep]);
    if (!rebuilt) dict.set("Prev", num(file.startxref));
    tail = `${lines.join("\n")}\ntrailer\n${serialize({ k: "dict", v: dict })}\nstartxref\n${xrefAt}\n%%EOF\n`;
  }
  parts.push(bytesOf(tail));
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** For tests: a PDF read the way the stamper reads it. */
export function readPdfForTest(bytes: Uint8Array) {
  const file = new PdfFile(bytes);
  return {
    trailer: file.trailer,
    page: (index: number) => file.page(index),
    resolve: (v: PdfValue | undefined) => file.resolve(v),
    stream: (v: PdfValue | undefined) => {
      const s = file.resolve(v);
      return s?.k === "dict" && s.stream ? decodeOrRaw(s.v, s.stream) : null;
    },
  };
}

function decodeOrRaw(dict: Dict, data: Uint8Array) {
  return dict.get("Filter") ? decodeStream(dict, data) : data;
}
