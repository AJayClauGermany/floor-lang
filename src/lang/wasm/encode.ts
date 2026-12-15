// A small WebAssembly binary encoder: just what the function compiler needs.
//
// No dependencies, so a module can be built wherever Floor runs (Node, the browser
// playground, another JS host). The format is the WebAssembly 1.0 core binary
// format (https://webassembly.github.io/spec/core/binary/): a magic number, a
// version, then sections of types, imports, functions, globals, exports and code.

export type ValType = "i32" | "i64" | "f64";
const VALTYPE: Record<ValType, number> = { i32: 0x7f, i64: 0x7e, f64: 0x7c };

export interface FuncType { params: ValType[]; results: ValType[] }

/** Unsigned LEB128. */
export function uleb(n: number): number[] {
  const out: number[] = [];
  do {
    let b = n & 0x7f;
    n = Math.floor(n / 128);
    if (n) b |= 0x80;
    out.push(b);
  } while (n);
  return out;
}

/** Signed LEB128, for i32 and i64 constants that fit in a JS number. */
export function sleb(n: number | bigint): number[] {
  let v = BigInt(n);
  const out: number[] = [];
  for (;;) {
    const b = Number(v & 0x7fn);
    v >>= 7n;
    const done = (v === 0n && (b & 0x40) === 0) || (v === -1n && (b & 0x40) !== 0);
    out.push(done ? b : b | 0x80);
    if (done) return out;
  }
}

const utf8 = (s: string) => [...new TextEncoder().encode(s)];
const name = (s: string) => { const b = utf8(s); return [...uleb(b.length), ...b]; };
const vec = (items: number[][]) => [...uleb(items.length), ...items.flat()];

/** Opcodes used by the compiler. */
export const OP = {
  unreachable: 0x00, block: 0x02, if: 0x04, else: 0x05, end: 0x0b, br: 0x0c, call: 0x10, drop: 0x1a,
  localGet: 0x20, localSet: 0x21, localTee: 0x22, globalGet: 0x23, globalSet: 0x24,
  i32Const: 0x41, i64Const: 0x42, f64Const: 0x44,
  i32Eqz: 0x45, i32Eq: 0x46, i32Ne: 0x47, i32LtS: 0x48, i32GtS: 0x4a, i32GeS: 0x4e,
  i64LtS: 0x53,
  f64Eq: 0x61, f64Ne: 0x62, f64Lt: 0x63, f64Gt: 0x64, f64Ge: 0x66,
  i32Add: 0x6a, i32Sub: 0x6b, i32And: 0x71, i32Or: 0x72,
  i64Sub: 0x7d,
  f64Abs: 0x99, f64Neg: 0x9a, f64Ceil: 0x9b, f64Floor: 0x9c, f64Sqrt: 0x9f,
  f64Add: 0xa0, f64Sub: 0xa1, f64Mul: 0xa2, f64Div: 0xa3, f64Min: 0xa4, f64Max: 0xa5,
  f64ConvertI32S: 0xb7,
} as const;

/** Instructions for one function body. */
export class Code {
  readonly bytes: number[] = [];
  op(...ops: number[]) { this.bytes.push(...ops); return this; }
  i32(n: number) { return this.op(OP.i32Const, ...sleb(n)); }
  i64(n: number | bigint) { return this.op(OP.i64Const, ...sleb(n)); }
  f64(x: number) {
    const b = new Uint8Array(8);
    new DataView(b.buffer).setFloat64(0, x, true);
    return this.op(OP.f64Const, ...b);
  }
  get(local: number) { return this.op(OP.localGet, ...uleb(local)); }
  set(local: number) { return this.op(OP.localSet, ...uleb(local)); }
  tee(local: number) { return this.op(OP.localTee, ...uleb(local)); }
  gget(g: number) { return this.op(OP.globalGet, ...uleb(g)); }
  gset(g: number) { return this.op(OP.globalSet, ...uleb(g)); }
  call(f: number) { return this.op(OP.call, ...uleb(f)); }
  br(depth: number) { return this.op(OP.br, ...uleb(depth)); }
  /** `if` or `block` with an optional result type. */
  begin(kind: "if" | "block", result?: ValType) { return this.op(kind === "if" ? OP.if : OP.block, result ? VALTYPE[result] : 0x40); }
}

export interface Import { module: string; field: string; type: FuncType }
export interface Global { type: ValType; mutable: boolean; init: number | bigint; export?: string }
export interface Func { type: FuncType; locals: ValType[]; code: Code; export?: string }

/** Assemble a module. Imported functions are numbered first, then defined ones. */
export function assemble(imports: Import[], globals: Global[], funcs: Func[]): Uint8Array {
  const types: FuncType[] = [];
  const typeIndex = (t: FuncType) => {
    const k = JSON.stringify(t);
    let i = types.findIndex((x) => JSON.stringify(x) === k);
    if (i < 0) { i = types.length; types.push(t); }
    return i;
  };
  const importEntries = imports.map((im) => [...name(im.module), ...name(im.field), 0x00, ...uleb(typeIndex(im.type))]);
  const funcEntries = funcs.map((f) => uleb(typeIndex(f.type)));
  const section = (id: number, body: number[]) => (body.length > 1 || body[0] !== 0 ? [id, ...uleb(body.length), ...body] : []);

  const typeSec = vec(types.map((t) => [0x60, ...vec(t.params.map((p) => [VALTYPE[p]])), ...vec(t.results.map((r) => [VALTYPE[r]]))]));
  const globalSec = vec(globals.map((g) => {
    const init = new Code();
    if (g.type === "i32") init.i32(Number(g.init));
    else if (g.type === "i64") init.i64(g.init);
    else init.f64(Number(g.init));
    return [VALTYPE[g.type], g.mutable ? 1 : 0, ...init.bytes, OP.end];
  }));
  const exports: number[][] = [];
  funcs.forEach((f, i) => { if (f.export) exports.push([...name(f.export), 0x00, ...uleb(imports.length + i)]); });
  globals.forEach((g, i) => { if (g.export) exports.push([...name(g.export), 0x03, ...uleb(i)]); });
  const codeSec = vec(funcs.map((f) => {
    // locals, run-length encoded by type
    const runs: number[][] = [];
    for (const t of f.locals) {
      const last = runs[runs.length - 1];
      if (last && last[1] === VALTYPE[t]) last[0]++;
      else runs.push([1, VALTYPE[t]]);
    }
    const body = [...vec(runs.map(([n, t]) => [...uleb(n), t])), ...f.code.bytes, OP.end];
    return [...uleb(body.length), ...body];
  }));

  return new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ...section(1, typeSec),
    ...section(2, vec(importEntries)),
    ...section(3, vec(funcEntries)),
    ...section(6, globalSec),
    ...section(7, vec(exports)),
    ...section(10, codeSec),
  ]);
}
