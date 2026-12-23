// A small WebAssembly binary encoder: just what the function compiler needs.
//
// No dependencies, so a module can be built wherever Floor runs (Node, the browser
// playground, another JS host). The format is the WebAssembly core binary format
// (https://webassembly.github.io/spec/core/binary/): a magic number, a version, then
// sections of types, imports, functions, globals, exports and code. Constructors use
// two later features, both in WebAssembly 3.0: `externref` (reference types) and
// structs (garbage collection); a module without constructors uses neither.

/**
 * A value type. `ctor` is a reference to a constructor value: `(ref null 0)`, where
 * type 0 is the struct every constructor's struct extends (see `assemble`).
 */
export type ValType = "i32" | "i64" | "f64" | "externref" | "anyref" | "ctor" | `ref ${number}`;
type Plain = Exclude<ValType, "ctor" | `ref ${number}`>;
const VALTYPE: Record<Plain, number> = { i32: 0x7f, i64: 0x7e, f64: 0x7c, externref: 0x6f, anyref: 0x6e };

/** `ref N` is a nullable reference to type N. */
export const valtype = (t: ValType): number[] =>
  t === "ctor" ? [0x63, 0x00] : t.startsWith("ref ") ? [0x63, ...sleb(Number(t.slice(4)))] : [VALTYPE[t as Plain]];

export interface FuncType { params: ValType[]; results: ValType[] }

/** A struct type: immutable fields, extending the struct `extends` names (a type index). Two with the same shape are one type. */
export interface StructType { fields: ValType[]; extends?: number; final: boolean }

/** An array type, of mutable elements (so one can be filled once it is made; Floor never changes it after). `i16` is packed: UTF-16 code units. */
export interface ArrayType { array: ValType | "i16" }

/** A function type declared among the struct types, so a struct can hold a reference to such a function (a closure's code). */
export interface FuncTypeDef { func: FuncType }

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
  unreachable: 0x00, block: 0x02, loop: 0x03, if: 0x04, brIf: 0x0d, else: 0x05, end: 0x0b, br: 0x0c, return: 0x0f, call: 0x10, returnCall: 0x12, drop: 0x1a, select: 0x1b,
  localGet: 0x20, localSet: 0x21, localTee: 0x22, globalGet: 0x23, globalSet: 0x24,
  i32Const: 0x41, i64Const: 0x42, f64Const: 0x44,
  i32Eqz: 0x45, i32Eq: 0x46, i32Ne: 0x47, i32LtS: 0x48, i32LtU: 0x49, i32GtS: 0x4a, i32GeS: 0x4e, i32GeU: 0x4f,
  i64Eqz: 0x50, i64Ne: 0x52, i64LtS: 0x53,
  f64Eq: 0x61, f64Ne: 0x62, f64Lt: 0x63, f64Gt: 0x64, f64Le: 0x65, f64Ge: 0x66,
  i32Add: 0x6a, i32Sub: 0x6b, i32Mul: 0x6c, i32And: 0x71, i32Or: 0x72, i32Shl: 0x74, i32ShrS: 0x75, i32ShrU: 0x76,
  i64Sub: 0x7d, i64DivU: 0x80, i64RemU: 0x82, i64And: 0x83, i64Or: 0x84, i64Shl: 0x86, i64ShrU: 0x88,
  f64Abs: 0x99, f64Neg: 0x9a, f64Ceil: 0x9b, f64Floor: 0x9c, f64Trunc: 0x9d, f64Nearest: 0x9e, f64Sqrt: 0x9f,
  f64Add: 0xa0, f64Sub: 0xa1, f64Mul: 0xa2, f64Div: 0xa3, f64Min: 0xa4, f64Max: 0xa5, f64Copysign: 0xa6,
  callRef: 0x14, refFunc: 0xd2, refNull: 0xd0, refIsNull: 0xd1,
  i32WrapI64: 0xa7, i32TruncF64S: 0xaa, i64ExtendI32U: 0xad, i64TruncF64S: 0xb0,
  f64ConvertI32S: 0xb7, f64ConvertI32U: 0xb8, i64ReinterpretF64: 0xbd, f64ReinterpretI64: 0xbf,
} as const;

/** Garbage-collection instructions: 0xfb, then one of these. */
export const GC = {
  structNew: 0x00, structGet: 0x02, refTest: 0x14, refCast: 0x16, refCastNull: 0x17,
  arrayNewDefault: 0x07, arrayNewFixed: 0x08, arrayGet: 0x0b, arrayGetU: 0x0d, arraySet: 0x0e, arrayLen: 0x0f, arrayCopy: 0x11,
  anyConvertExtern: 0x1a, externConvertAny: 0x1b, refI31: 0x1c, i31GetU: 0x1e,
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
  /** `if`, `block` or `loop`, with an optional result type. */
  begin(kind: "if" | "block" | "loop", result?: ValType) {
    return this.op(kind === "if" ? OP.if : kind === "loop" ? OP.loop : OP.block, ...(result ? valtype(result) : [0x40]));
  }
  brIf(depth: number) { return this.op(OP.brIf, ...uleb(depth)); }
  /** A garbage-collection instruction and its immediates (type and field indices). */
  gc(op: number, ...imm: number[]) { return this.op(0xfb, ...uleb(op), ...imm.flatMap(uleb)); }
  /** `ref.test` or `ref.cast` to a heap type: a type index (a signed LEB), `i31`, or `array` (any array). */
  ref(op: number, heap: number | "i31" | "array") { return this.op(0xfb, ...uleb(op), ...(heap === "i31" ? [0x6c] : heap === "array" ? [0x6a] : sleb(heap))); }
}

export interface Import { module: string; field: string; type: FuncType }
/** A global; `init` is a number, or the instructions of a constant expression (such as a string's `array.new_fixed`). */
export interface Global { type: ValType; mutable: boolean; init: number | bigint | Code; export?: string }
/** A defined function; `ref` if code takes a reference to it (`ref.func`), which the module must declare. */
export interface Func { type: FuncType; locals: ValType[]; code: Code; export?: string; ref?: boolean }

/**
 * Assemble a module. Imported functions are numbered first, then defined ones. Struct
 * types come first among types, so they keep the indices of `structs`; with any, the
 * first is the one a `ctor` value type refers to. A function whose type is one of the
 * function types among them has that type.
 */
export function assemble(imports: Import[], globals: Global[], funcs: Func[], structs: (StructType | ArrayType | FuncTypeDef)[] = []): Uint8Array {
  const types: FuncType[] = [];
  const declared = structs.map((t) => ("func" in t ? JSON.stringify(t.func) : null));
  const typeIndex = (t: FuncType) => {
    const k = JSON.stringify(t);
    const d = declared.indexOf(k);
    if (d >= 0) return d;
    let i = types.findIndex((x) => JSON.stringify(x) === k);
    if (i < 0) { i = types.length; types.push(t); }
    return structs.length + i;
  };
  const sig = (t: FuncType) => [0x60, ...vec(t.params.map(valtype)), ...vec(t.results.map(valtype))];
  const importEntries = imports.map((im) => [...name(im.module), ...name(im.field), 0x00, ...uleb(typeIndex(im.type))]);
  const funcEntries = funcs.map((f) => uleb(typeIndex(f.type)));
  const section = (id: number, body: number[]) => (body.length > 1 || body[0] !== 0 ? [id, ...uleb(body.length), ...body] : []);

  const structSec = structs.map((t) => ("func" in t ? sig(t.func) : "array" in t
    ? [0x4f, 0x00, 0x5e, ...(t.array === "i16" ? [0x77] : valtype(t.array)), 0x01] // final, no supertype; mutable elements
    : [
      t.final ? 0x4f : 0x50, ...vec(t.extends === undefined ? [] : [uleb(t.extends)]),
      0x5f, ...vec(t.fields.map((f) => [...valtype(f), 0x00])), // 0x00: immutable
    ]));
  const typeSec = vec([...structSec, ...types.map(sig)]);
  const globalSec = vec(globals.map((g) => {
    const init = g.init instanceof Code ? g.init : new Code();
    if (g.init instanceof Code) { /* given */ } else if (g.type === "i32") init.i32(Number(g.init));
    else if (g.type === "i64") init.i64(g.init);
    else init.f64(Number(g.init));
    return [...valtype(g.type), g.mutable ? 1 : 0, ...init.bytes, OP.end];
  }));
  const exports: number[][] = [];
  funcs.forEach((f, i) => { if (f.export) exports.push([...name(f.export), 0x00, ...uleb(imports.length + i)]); });
  globals.forEach((g, i) => { if (g.export) exports.push([...name(g.export), 0x03, ...uleb(i)]); });
  // functions code takes a reference to: one declarative segment (flags 3, of funcref, 0x00)
  const refs = funcs.flatMap((f, i) => (f.ref ? [uleb(imports.length + i)] : []));
  const elemSec = refs.length ? vec([[0x03, 0x00, ...vec(refs)]]) : [0];
  const codeSec = vec(funcs.map((f) => {
    // locals, run-length encoded by type
    const runs: { n: number; t: ValType }[] = [];
    for (const t of f.locals) {
      const last = runs[runs.length - 1];
      if (last && last.t === t) last.n++;
      else runs.push({ n: 1, t });
    }
    const body = [...vec(runs.map(({ n, t }) => [...uleb(n), ...valtype(t)])), ...f.code.bytes, OP.end];
    return [...uleb(body.length), ...body];
  }));

  return new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ...section(1, typeSec),
    ...section(2, vec(importEntries)),
    ...section(3, vec(funcEntries)),
    ...section(6, globalSec),
    ...section(7, vec(exports)),
    ...section(9, elemSec),
    ...section(10, codeSec),
  ]);
}
