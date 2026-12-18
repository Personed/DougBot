import { createBudget, type Expr, evalExpr, parseExpr } from "./expr";

const MAX_SAMPLES = 24;
const MAX_MAGNITUDE = 1e9;
const UNITS = ["1", "cm", "cm²", "cm³"] as const;
type Unit = (typeof UNITS)[number];

export interface ScienceParameter {
  name: string;
  label: string;
  unit: Unit;
  min: number;
  max: number;
  step: number;
  value: number;
}

export interface ScienceSpec {
  summary: string;
  steps: string[];
  formula: string;
  domain: { min: number; max: number; step: number; label: string; unit: Unit };
  output: { label: string; unit: Unit; precision: number };
  parameters: ScienceParameter[];
}

type Range = { min: number; max: number; step: number };
type Point = { x: number; y: number | null };

const programs = new WeakMap<ScienceSpec, Expr>();
const fail = (message: string): never => {
  throw new Error(message);
};

export function scienceObject(raw: unknown, keys: string[]): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return fail("expected an object");
  const value = raw as Record<string, unknown>;
  if (Object.keys(value).some((key) => !keys.includes(key))) fail("unexpected property");
  return value;
}

export function scienceText(value: unknown, max = 120): string {
  if (typeof value !== "string" || !value.trim() || value.length > max || /[{}]/u.test(value))
    return fail("expected bounded literal text without braces");
  return value.trim();
}

function unit(value: unknown): Unit {
  return UNITS.find((u) => u === value) ?? fail("unit must be 1, cm, cm² or cm³");
}

function finite(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > MAX_MAGNITUDE)
    return fail("expected a finite number in ±1e9");
  return value;
}

function range(raw: Record<string, unknown>): Range {
  const min = finite(raw.min);
  const max = finite(raw.max);
  const step = finite(raw.step);
  if (min >= max || step <= 0 || min + step <= min || max - step >= max || step > max - min)
    fail("range must increase and have a positive, representable step");
  return { min, max, step };
}

export function parseScienceParameter(value: unknown): ScienceParameter {
  const raw = scienceObject(value, ["name", "label", "unit", "min", "max", "step", "value"]);
  const name = scienceText(raw.name, 24);
  if (!/^[a-z][a-z0-9_]*$/u.test(name) || name === "x") fail("invalid parameter name (x is reserved)");
  const r = range(raw);
  const initial = finite(raw.value);
  if (initial < r.min || initial > r.max) fail("parameter starts outside its range");
  const {
    integers: [start = 0n, stride = 1n, current = 0n],
  } = decimalGrid([r.min, r.step, initial]);
  if ((current - start) % stride !== 0n) fail("starting value must land on the parameter step");
  return { name, label: scienceText(raw.label), unit: unit(raw.unit), ...r, value: initial };
}

function dimension(expr: Expr, dimensions: ReadonlyMap<string, number>, depth = 0): number {
  if (depth > 12) fail("formula is too deep");
  const visit = (child: Expr) => dimension(child, dimensions, depth + 1);
  if (expr.t === "lit" && typeof expr.v === "number") {
    finite(expr.v);
    return 0;
  }
  if (expr.t === "name") return dimensions.get(expr.name) ?? fail("unknown variable");
  if (expr.t === "unary" && (expr.op === "+" || expr.op === "-")) return visit(expr.arg);
  if (expr.t === "binary") {
    const left = visit(expr.left);
    const right = visit(expr.right);
    switch (expr.op) {
      case "+":
      case "-":
        if (left !== right) fail("incompatible units");
        return left;
      case "*":
        return left + right;
      case "/":
        return left - right;
    }
  }
  return fail("formula only accepts numeric variables, parentheses and + − × ÷");
}

export function parseScience(raw: unknown): ScienceSpec {
  const s = scienceObject(raw, ["summary", "steps", "formula", "domain", "output", "parameters"]);
  const d = scienceObject(s.domain, ["min", "max", "step", "label", "unit"]);
  const o = scienceObject(s.output, ["label", "unit", "precision"]);
  const domain = { ...range(d), label: scienceText(d.label), unit: unit(d.unit) };
  if (sampleCount(domain) > MAX_SAMPLES) fail(`at most ${MAX_SAMPLES} samples`);
  const precision = finite(o.precision);
  if (!Number.isInteger(precision) || precision < 0 || precision > 6) fail("precision must be an integer from 0 to 6");
  if (!Array.isArray(s.parameters) || s.parameters.length > 4) return fail("expected up to four parameters");
  if (!Array.isArray(s.steps) || s.steps.length < 1 || s.steps.length > 6)
    return fail("expected one to six explanation steps");
  const parameters = s.parameters.map(parseScienceParameter);
  const dimensions = new Map([["x", UNITS.indexOf(domain.unit)]]);
  for (const p of parameters) {
    if (dimensions.has(p.name)) fail("duplicate parameter");
    dimensions.set(p.name, UNITS.indexOf(p.unit));
  }
  const output = { label: scienceText(o.label), unit: unit(o.unit), precision };
  const spec = {
    summary: scienceText(s.summary, 360),
    steps: s.steps.map((step) => scienceText(step, 200)),
    formula: scienceText(s.formula, 120),
    domain,
    output,
    parameters,
  };
  const expr = parseExpr(spec.formula);
  if (dimension(expr, dimensions) !== UNITS.indexOf(output.unit)) fail("incompatible output unit");
  programs.set(spec, expr);
  return spec;
}

function decimalGrid(values: number[]) {
  const decimals = values.map((value) => {
    const [mantissa = "", exponent = "0"] = String(value).split("e");
    return {
      integer: BigInt(mantissa.replace(".", "")),
      exponent: Number(exponent) - (mantissa.split(".")[1]?.length ?? 0),
    };
  });
  const exponent = Math.min(...decimals.map((d) => d.exponent));
  return {
    integers: decimals.map((d) => d.integer * 10n ** BigInt(d.exponent - exponent)),
    number: (integer: bigint) => Number(`${integer}e${exponent}`),
  };
}

function sampleCount({ min, max, step }: Range) {
  const {
    integers: [start = 0n, end = 0n, stride = 1n],
  } = decimalGrid([min, max, step]);
  return Number((end - start) / stride + 1n);
}

export function scienceParameterValue(parameter: ScienceParameter, raw: number | undefined): number {
  if (raw === undefined || !Number.isFinite(raw)) return parameter.value;
  return Math.max(parameter.min, Math.min(parameter.max, raw));
}

export function sampleScience(spec: ScienceSpec, values: Readonly<Record<string, number>> = {}): Point[] {
  const expr = programs.get(spec) ?? parseExpr(spec.formula);
  const params = new Map(spec.parameters.map((p) => [p.name, scienceParameterValue(p, values[p.name])]));
  const budget = createBudget({ finiteNumbers: true });
  const { min, step } = spec.domain;
  const {
    integers: [start = 0n, stride = 1n],
    number,
  } = decimalGrid([min, step]);
  return Array.from({ length: sampleCount(spec.domain) }, (_, i) => {
    const x = number(start + BigInt(i) * stride);
    const y = evalExpr(expr, (name) => (name === "x" ? x : params.get(name)), budget);
    return { x, y: typeof y === "number" && Number.isFinite(y) ? y : null };
  });
}

export function scienceAxis(label: string, units: Unit): string {
  return units === "1" ? label : `${label} (${units})`;
}

export function scienceTableText(xLabel: string, yLabel: string, rows: readonly (readonly [string, string])[]) {
  return `${xLabel} → ${yLabel}: ${rows.map(([x, y]) => `${x} → ${y}`).join("; ")}`;
}

export function scienceFallback(s: ScienceSpec): string {
  const samples = sampleScience(s);
  const points = samples.map(({ x, y }) => `(${x}; ${y === null ? "—" : Number(y.toFixed(s.output.precision))})`);
  return [
    s.summary,
    `${scienceAxis(s.output.label, s.output.unit)} = ${s.formula}`,
    s.parameters.map((p) => `${scienceAxis(p.label, p.unit)} = ${p.value}`).join("; "),
    `${scienceAxis(s.domain.label, s.domain.unit)} → ${scienceAxis(s.output.label, s.output.unit)}: ${points.join(" ")}`,
    samples.some(({ y }) => y === null) ? "— : ∄ y ∈ ℝ" : "",
  ]
    .filter(Boolean)
    .join("\n");
}

export const SCIENCE_PLOT = { width: 240, height: 120, inset: 8 };

export function sciencePlotRange(points: Point[]) {
  const ys = points.flatMap(({ y }) => (y === null ? [] : [y]));
  return ys.length ? { low: Math.min(...ys), high: Math.max(...ys) } : null;
}

export function sciencePlot({ domain }: ScienceSpec, points: Point[]) {
  const range = sciencePlotRange(points);
  if (!range) return [];
  const { low, high } = range;
  const scale = Math.max(Math.abs(low), Math.abs(high), 1);
  const { width, height, inset } = SCIENCE_PLOT;
  return points.flatMap(({ x, y }) =>
    y === null
      ? []
      : [
          {
            x,
            cx: inset + ((x - domain.min) / (domain.max - domain.min)) * (width - 2 * inset),
            cy:
              low === high
                ? height / 2
                : inset + ((high / scale - y / scale) / (high / scale - low / scale)) * (height - 2 * inset),
          },
        ],
  );
}
