// The two number operations with no WebAssembly instruction, compiled into the modules
// that use them: `%` and `pow`. A host's own could differ in the last bit.

import { POW } from "../core/pow.ts";
import { Code, OP, type Func, type ValType } from "./encode.ts";

/** An instruction sequence that pushes one value. */
type X = (c: Code) => void;
const num = (v: number): X => (c) => void c.f64(v);
const int = (v: number): X => (c) => void c.i32(v);
const op = (o: number) => (...xs: X[]): X => (c) => { for (const x of xs) x(c); c.op(o); };
const add = op(OP.f64Add), sub = op(OP.f64Sub), mul = op(OP.f64Mul), div = op(OP.f64Div);
const eq = op(OP.f64Eq), ne = op(OP.f64Ne), lt = op(OP.f64Lt), gt = op(OP.f64Gt), le = op(OP.f64Le), ge = op(OP.f64Ge);
const abs = op(OP.f64Abs), trunc = op(OP.f64Trunc), floor = op(OP.f64Floor), sqrt = op(OP.f64Sqrt), sign = op(OP.f64Copysign);
const and = op(OP.i32And), or = op(OP.i32Or), not = op(OP.i32Eqz), same = op(OP.i32Eq), plus = op(OP.i32Add);
const convert = op(OP.f64ConvertI32S), toInt = op(OP.i32TruncF64S);
/** `a` if `cond`, else `b`; both are worked out. */
const pick = (cond: X, a: X, b: X): X => (c) => { a(c); b(c); cond(c); c.op(OP.select); };

const bitsOf: (x: X) => X = op(OP.i64ReinterpretF64), numberOf: (x: X) => X = op(OP.f64ReinterpretI64);
const long = (v: bigint): X => (c) => void c.i64(v);
/** As in core/pow.ts. */
const high = (x: X): X => op(OP.i32WrapI64)(op(OP.i64ShrU)(bitsOf(x), long(32n)));
const head = (x: X): X => numberOf(op(OP.i64And)(bitsOf(x), long(-(1n << 32n))));
const withHigh = (hi: X, x: X): X => numberOf(op(OP.i64Or)(op(OP.i64Shl)(op(OP.i64ExtendI32U)(hi), long(32n)), op(OP.i64And)(bitsOf(x), long(0xffffffffn))));
const two = (n: X): X => numberOf(op(OP.i64Shl)(op(OP.i64ExtendI32U)(plus(toInt(n), int(1023))), long(52n)));

/** A function of two numbers, with named locals. */
function binary(body: (f: { x: X; y: X; local: (type?: ValType) => { get: X; set: (x: X) => void }; when: (cond: X, then: () => void, otherwise?: () => void) => void; answer: (cond: X, x: X) => void; c: Code }) => void): Func {
  const c = new Code(), locals: ValType[] = [];
  const get = (i: number): X => (code) => void code.get(i);
  const when = (cond: X, then: () => void, otherwise?: () => void) => {
    cond(c); c.begin("if"); then();
    if (otherwise) { c.op(OP.else); otherwise(); }
    c.op(OP.end);
  };
  body({
    x: get(0), y: get(1), c, when,
    local: (type = "f64") => { const i = 2 + locals.push(type) - 1; return { get: get(i), set: (x) => { x(c); c.set(i); } }; },
    answer: (cond, x) => when(cond, () => { x(c); c.op(OP.return); }),
  });
  return { type: { params: ["f64", "f64"], results: ["f64"] }, locals, code: c };
}

/**
 * `x % y`, with the sign of y (core/divide.ts): |y| doubled while it fits in what is left of
 * |x|, then taken away at each size on the way back down. Every step is exact, since r is
 * less than twice t, up to the last, which goes to the side of 0 where y is.
 */
export function remFunc(): Func {
  return binary(({ x, y, local, when, answer, c }) => {
    const r = local(), t = local(), ay = local();
    r.set(abs(x)); ay.set(abs(y));
    // an infinite x, a NaN, or y = 0 has no remainder
    answer(or(not(lt(r.get, num(Infinity))), not(gt(ay.get, num(0)))), num(NaN));
    when(ge(r.get, ay.get), () => {
      t.set(ay.get);
      c.begin("block").begin("loop");
      gt(t.get, mul(r.get, num(0.5)))(c); c.brIf(1);
      t.set(add(t.get, t.get));
      c.br(0).op(OP.end, OP.end);
      c.begin("loop");
      when(ge(r.get, t.get), () => r.set(sub(r.get, t.get)));
      t.set(mul(t.get, num(0.5)));
      ge(t.get, ay.get)(c); c.brIf(0).op(OP.end);
    });
    answer(eq(r.get, num(0)), num(0));
    r.set(sign(r.get, x));
    pick(same(lt(r.get, num(0)), lt(y, num(0))), r.get, add(r.get, y))(c);
  });
}

/** `pow(x, y)`: the steps of core/pow.ts, where they are explained. */
export function powFunc(): Func {
  return binary(({ x, y, local, when, answer, c }) => {
    const f = () => local();
    const ax = f(), ay = f(), s = f(), t1 = f(), t2 = f(), z = f(), n = f();
    const negative = local("i32"), near15 = local("i32");
    const zero = num(0), one = num(1), inf = num(Infinity);
    const { L, P } = POW;

    answer(eq(y, zero), one);
    answer(or(ne(x, x), ne(y, y)), num(NaN));
    ax.set(abs(x)); ay.set(abs(y)); negative.set(lt(sign(one, x), zero));
    answer(eq(ay.get, inf), pick(eq(ax.get, one), num(NaN), pick(same(gt(ax.get, one), gt(y, zero)), inf, zero)));
    answer(eq(y, one), x);
    answer(eq(y, num(-1)), div(one, x));
    answer(eq(y, num(2)), mul(x, x));
    answer(and(eq(y, num(0.5)), not(negative.get)), sqrt(x));
    s.set(one);
    const trivial = or(or(eq(ax.get, zero), eq(ax.get, inf)), eq(ax.get, one));
    when(negative.get, () => when(eq(trunc(y), y),
      () => s.set(pick(eq(trunc(mul(y, num(0.5))), mul(y, num(0.5))), one, num(-1))),
      () => answer(not(or(eq(ax.get, zero), eq(ax.get, inf))), num(NaN))));
    answer(trivial, mul(s.get, pick(lt(y, zero), div(one, ax.get), ax.get)));

    const u = f(), v = f();
    when(ge(ay.get, num(POW.hugeY)), () => {
      answer(ge(ay.get, num(POW.vastY)), pick(same(lt(ax.get, one), lt(y, zero)), inf, zero));
      answer(lt(ax.get, num(POW.belowOne)), mul(s.get, pick(lt(y, zero), inf, zero)));
      answer(ge(ax.get, num(POW.aboveOne)), mul(s.get, pick(gt(y, zero), inf, zero)));
      const t = f(), w = f();
      t.set(sub(ax.get, one));
      w.set(mul(mul(t.get, t.get), sub(num(0.5), mul(t.get, sub(num(POW.third), mul(t.get, num(0.25)))))));
      u.set(mul(num(POW.ivln2H), t.get));
      v.set(sub(mul(t.get, num(POW.ivln2L)), mul(w.get, num(POW.ivln2))));
      t1.set(head(add(u.get, v.get)));
      t2.set(sub(v.get, sub(t1.get, u.get)));
    }, () => {
      const m = f(), b = f(), q = f(), qH = f(), qL = f(), tH = f(), tL = f(), q2 = f(), h2 = f(), r = f();
      const wH = f(), wL = f(), p = f(), g = f(), pH = f(), pL = f(), zH = f(), zL = f(), dH = f();
      n.set(zero); m.set(ax.get);
      when(lt(m.get, num(2 ** -1022)), () => { m.set(mul(m.get, num(2 ** 53))); n.set(num(-53)); });
      n.set(add(n.get, convert(plus(op(OP.i32ShrS)(high(m.get), int(20)), int(-1023)))));
      m.set(withHigh(or(and(high(m.get), int(0xfffff)), int(0x3ff00000)), m.get));
      near15.set(and(ge(m.get, num(POW.to1)), lt(m.get, num(POW.to15))));
      when(ge(m.get, num(POW.to15)), () => { m.set(mul(m.get, num(0.5))); n.set(add(n.get, one)); });
      b.set(pick(near15.get, num(1.5), one));
      u.set(sub(m.get, b.get)); v.set(div(one, add(m.get, b.get)));
      q.set(mul(u.get, v.get)); qH.set(head(q.get));
      tH.set(withHigh(plus(plus(or(op(OP.i32ShrS)(high(m.get), int(1)), int(0x20000000)), int(0x80000)), pick(near15.get, int(0x40000), int(0))), zero));
      tL.set(sub(m.get, sub(tH.get, b.get)));
      qL.set(mul(v.get, sub(sub(u.get, mul(qH.get, tH.get)), mul(qH.get, tL.get))));
      q2.set(mul(q.get, q.get)); h2.set(mul(qH.get, qH.get));
      r.set(add(mul(mul(q2.get, q2.get), series(q2.get, L)), mul(qL.get, add(qH.get, q.get))));
      wH.set(head(add(add(num(3), h2.get), r.get)));
      wL.set(sub(r.get, sub(sub(wH.get, num(3)), h2.get)));
      p.set(mul(qH.get, wH.get)); g.set(add(mul(qL.get, wH.get), mul(wL.get, q.get)));
      pH.set(head(add(p.get, g.get))); pL.set(sub(g.get, sub(pH.get, p.get)));
      zH.set(mul(num(POW.cpH), pH.get));
      zL.set(add(add(mul(num(POW.cpL), pH.get), mul(pL.get, num(POW.cp))), pick(near15.get, num(POW.dpL), zero)));
      dH.set(pick(near15.get, num(POW.dpH), zero));
      t1.set(head(add(add(add(zH.get, zL.get), dH.get), n.get)));
      t2.set(sub(zL.get, sub(sub(sub(t1.get, n.get), dH.get), zH.get)));
    });

    const y1 = f(), pH = f(), pL = f(), t = f(), w = f(), zz = f(), k = f(), half = f();
    y1.set(head(y));
    pL.set(add(mul(sub(y, y1.get), t1.get), mul(y, t2.get)));
    pH.set(mul(y1.get, t1.get));
    z.set(add(pL.get, pH.get));
    answer(and(ge(z.get, num(1024)), or(gt(z.get, num(1024)), gt(add(pL.get, num(POW.over)), sub(z.get, pH.get)))), mul(s.get, inf));
    answer(and(le(z.get, num(-1075)), or(lt(z.get, num(-1075)), le(pL.get, sub(z.get, pH.get)))), mul(s.get, zero));
    n.set(zero);
    when(gt(abs(head(z.get)), num(0.5)), () => {
      n.set(trunc(add(head(z.get), sign(num(0.5), z.get))));
      pH.set(sub(pH.get, n.get));
    });
    t.set(head(add(pL.get, pH.get)));
    u.set(mul(t.get, num(POW.ln2H)));
    v.set(add(mul(sub(pL.get, sub(t.get, pH.get)), num(POW.ln2)), mul(t.get, num(POW.ln2L))));
    z.set(add(u.get, v.get));
    w.set(sub(v.get, sub(z.get, u.get))); zz.set(mul(z.get, z.get));
    k.set(sub(z.get, mul(zz.get, series(zz.get, P))));
    z.set(sub(one, sub(sub(div(mul(z.get, k.get), sub(k.get, num(2))), add(w.get, mul(z.get, w.get))), z.get)));
    half.set(floor(mul(n.get, num(0.5))));
    mul(mul(mul(s.get, z.get), two(half.get)), two(sub(n.get, half.get)))(c);
  });
}

/** `k[0] + x * (k[1] + x * …)`. */
const series = (x: X, k: number[]): X => (k.length === 1 ? num(k[0]) : add(num(k[0]), mul(x, series(x, k.slice(1)))));
