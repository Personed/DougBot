/**
 * Translates the PostgreSQL SQL fragments embedded in the application into the
 * SQLite dialect. Drizzle's own query builder already emits SQLite SQL; this
 * pass is only for raw `sql` fragments and for the checked-in baseline DDL.
 */

function isIdent(char: string | undefined) {
  return char !== undefined && /\w/.test(char);
}

function skipSpaceBack(sql: string, pos: number) {
  while (pos > 0 && /\s/.test(sql[pos - 1]!)) pos--;
  return pos;
}

function skipSpace(sql: string, pos: number) {
  while (pos < sql.length && /\s/.test(sql[pos]!)) pos++;
  return pos;
}

function scanQuoted(sql: string, pos: number) {
  const quote = sql[pos];
  if (quote !== "'" && quote !== '"' && quote !== "`") return pos;
  pos++;
  while (pos < sql.length) {
    if (sql[pos] === quote) {
      if (sql[pos + 1] === quote) pos += 2;
      else return pos + 1;
    } else pos++;
  }
  return pos;
}

function scanBalanced(sql: string, pos: number, open = "(", close = ")") {
  let depth = 0;
  let i = pos;
  while (i < sql.length) {
    const c = sql[i];
    if (c === "'" || c === '"' || c === "`") {
      i = scanQuoted(sql, i);
      continue;
    }
    if (c === open) depth++;
    if (c === close) {
      depth--;
      if (depth === 0) return i + 1;
    }
    i++;
  }
  return pos;
}

function scanQuotedBack(sql: string, end: number) {
  const quote = sql[end - 1];
  let start = end - 2;
  while (start >= 0) {
    if (sql[start] === quote) break;
    start--;
  }
  return Math.max(0, start);
}

function extendLeftQualifier(sql: string, start: number) {
  for (;;) {
    if (sql[start - 1] !== ".") return start;
    const end = start - 1;
    let next = end;
    if (sql[end - 1] === '"' || sql[end - 1] === "'") next = scanQuotedBack(sql, end);
    else while (next > 0 && isIdent(sql[next - 1])) next--;
    if (next === end) return start;
    start = next;
  }
}

function extendRightQualifier(sql: string, end: number) {
  for (;;) {
    if (sql[end] !== ".") return end;
    const pos = end + 1;
    if (sql[pos] === '"' || sql[pos] === "'") end = scanQuoted(sql, pos);
    else {
      if (!isIdent(sql[pos])) return end;
      end = pos;
      while (end < sql.length && isIdent(sql[end])) end++;
    }
  }
}

function leftOperand(sql: string, operatorAt: number): [number, number] | null {
  const end = skipSpaceBack(sql, operatorAt);
  if (end <= 0) return null;
  let start = end;
  const last = sql[end - 1];
  if (last === ")") {
    let depth = 1;
    start = end - 2;
    while (start >= 0 && depth) {
      const c = sql[start]!;
      if (c === ")") depth++;
      else if (c === "(") depth--;
      start--;
    }
    if (depth) return null;
    start++;
    let prefix = start;
    while (prefix > 0 && isIdent(sql[prefix - 1])) prefix--;
    start = prefix;
  } else if (last === "'" || last === '"') {
    const quote = last;
    start = end - 2;
    while (start >= 0) {
      if (sql[start] === quote) {
        if (sql[start - 1] === quote) start -= 2;
        else break;
      }
      start--;
    }
    if (start < 0) return null;
  } else if (last === "?") {
    start = end - 1;
  } else {
    while (start > 0 && isIdent(sql[start - 1])) start--;
    if (start === end) return null;
    if (sql[start - 1] === "$" && /^\d+$/.test(sql.slice(start, end))) start--;
  }
  start = extendLeftQualifier(sql, start);
  return [start, end];
}

function rightOperand(sql: string, operatorEnd: number): [number, number] | null {
  const start = skipSpace(sql, operatorEnd);
  if (start >= sql.length) return null;
  const c = sql[start];
  let end: number;
  if (c === "(") end = scanBalanced(sql, start);
  else if (c === "'" || c === '"') end = scanQuoted(sql, start);
  else if (c === "?") end = start + 1;
  else if (/[\d]/.test(c!)) {
    end = start + 1;
    while (end < sql.length && /[\d.]/.test(sql[end]!)) end++;
  } else if (/[\w$]/.test(c!)) {
    end = start + 1;
    while (end < sql.length && isIdent(sql[end])) end++;
    if (sql[end] === "(") end = scanBalanced(sql, end);
  } else return null;
  end = extendRightQualifier(sql, end);
  return [start, end];
}

function replaceInfix(
  sql: string,
  operator: string,
  replacement: (left: string, right: string) => string | null,
  requireSpace = false,
) {
  let out = sql;
  for (let guard = 0; guard < 20000; guard++) {
    let found = -1;
    let i = 0;
    while (i < out.length) {
      const c = out[i]!;
      if (c === "\uE100") {
        i += operator.length + 2;
        continue;
      }
      if (c === "'" || c === '"' || c === "`") {
        i = scanQuoted(out, i);
        continue;
      }
      if (out.slice(i, i + operator.length).toLowerCase() === operator) {
        if (operator === "?") {
          let before = i - 1;
          while (before >= 0 && /\s/.test(out[before]!)) before--;
          // A bind placeholder normally follows a comparison, arithmetic operator, comma or opening
          // parenthesis. A JSON key operator follows the JSON value itself.
          const beforeWordMatch = /[A-Za-z_]\w*$/.exec(out.slice(0, before + 1));
          const beforeWord = beforeWordMatch?.[0]?.toLowerCase();
          if (
            (before >= 0 && ["=", "<", ">", "+", "-", "*", "/", "(", ","].includes(out[before]!)) ||
            beforeWord === "like" ||
            beforeWord === "ilike"
          ) {
            i++;
            continue;
          }
          const next = skipSpace(out, i + operator.length);
          // SQL clause keywords after a question mark mean it is a SQLite bind
          // placeholder in context (for example `like ?`), never a JSON key operator.
          const word = /^[A-Za-z_]\w*/.exec(out.slice(next))?.[0]?.toLowerCase();
          if (
            word &&
            [
              "and",
              "or",
              "where",
              "when",
              "then",
              "else",
              "end",
              "limit",
              "offset",
              "returning",
              "on",
              "order",
              "group",
              "having",
              "union",
              "except",
              "intersect",
              "as",
              "is",
              "in",
              "like",
              "not",
              "between",
              "glob",
              "regexp",
              "match",
            ].includes(word)
          ) {
            i++;
            continue;
          }
        }
        if ((operator === "->" || operator === "#>") && out[i + operator.length] === ">") {
          i++;
          continue;
        }
        if (!requireSpace || (/\s/.test(out[i - 1] ?? " ") && /\s/.test(out[i + operator.length] ?? " "))) {
          found = i;
          break;
        }
      }
      i++;
    }
    if (found < 0) return out.replaceAll("\uE100", "");
    const left = leftOperand(out, found);
    const right = rightOperand(out, found + operator.length);
    if (!left || !right) {
      // A unary/sign '-' (and similar edge spellings) has no infix operands. Mark only the operator
      // and keep scanning: one unparseable sign must not stop every later operator in the statement.
      out = `${out.slice(0, found)}\uE100${operator}\uE100${out.slice(found + operator.length)}`;
      continue;
    }
    const replaced = replacement(out.slice(left[0], left[1]), out.slice(right[0], right[1]));
    const fallback = `${out.slice(left[0], left[1])}\uE100${operator}\uE100${out.slice(right[0], right[1])}`;
    out = out.slice(0, left[0]) + (replaced ?? fallback) + out.slice(right[1]);
  }
  return out.replaceAll("\uE100", "");
}

function stripSqlComments(sql: string) {
  let out = "";
  let i = 0;
  while (i < sql.length) {
    const c = sql[i]!;
    if (c === "'" || c === '"' || c === "`") {
      const end = scanQuoted(sql, i);
      out += sql.slice(i, end);
      i = end;
      continue;
    }
    if (c === "-" && sql[i + 1] === "-") {
      while (i < sql.length && sql[i] !== "\n") i++;
      if (i < sql.length) out += "\n";
      i++;
      continue;
    }
    if (c === "/" && sql[i + 1] === "*") {
      const end = sql.indexOf("*/", i + 2);
      i = end < 0 ? sql.length : end + 2;
      out += " ";
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

function splitTopLevel(input: string) {
  const parts: string[] = [];
  let start = 0;
  let i = 0;
  let depth = 0;
  while (i < input.length) {
    const c = input[i]!;
    if (c === "'" || c === '"' || c === "`") {
      i = scanQuoted(input, i);
      continue;
    }
    if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    else if (c === "," && depth === 0) {
      parts.push(input.slice(start, i).trim());
      start = i + 1;
    }
    i++;
  }
  parts.push(input.slice(start).trim());
  return parts;
}

function findTopLevelKeyword(sql: string, keyword: string, start = 0) {
  let depth = 0;
  let i = start;
  while (i < sql.length) {
    const c = sql[i]!;
    if (c === "'" || c === '"' || c === "`") {
      i = scanQuoted(sql, i);
      continue;
    }
    if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (depth === 0 && sql.slice(i, i + keyword.length).toLowerCase() === keyword) {
      const before = sql[i - 1];
      const after = sql[i + keyword.length];
      if (!isIdent(before) && !isIdent(after)) return i;
    }
    i++;
  }
  return -1;
}

/**
 * PostgreSQL returns each DISTINCT ON key's first row in the query's order. SQLite has no
 * equivalent spelling; express it as row_number() over the key and keep the first row. The outer
 * ordering is deliberately dropped: every current use consumes one row per key or maps by key, and
 * the partition ordering is what defines which row PostgreSQL would have chosen.
 */
const distinctOnRotations = new Map<string, number>();
const parameterRepeats = new Map<string, number>();
let distinctOnMoved = 0;

/** How many trailing input parameters the DISTINCT ON rewrite moves ahead of the rest. */
export function sqliteParamRotation(translated: string) {
  return distinctOnRotations.get(translated) ?? 0;
}

export function sqliteParameterRepeat(translated: string) {
  return parameterRepeats.get(translated) ?? 1;
}

function countParameters(text: string) {
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === "'" || c === '"' || c === "`") {
      i = scanQuoted(text, i) - 1;
      continue;
    }
    if (c === "?" && text[i + 1] !== "|" && text[i + 1] !== "&") count++;
  }
  return count;
}

function rewriteDistinctOn(input: string) {
  const rewriteAt = (sql: string, at: number, direct: boolean) => {
    const match = /select\s+distinct\s+on\s*\(/i.exec(sql.slice(at));
    if (!match || match.index !== 0) return null;
    const open = sql.indexOf("(", at + match[0].length - 1);
    const close = scanBalanced(sql, open);
    if (close <= open) return null;
    let end = sql.length;
    if (!direct) {
      let depth = 0;
      for (let i = 0; i < at; i++) {
        const c = sql[i]!;
        if (c === "'" || c === '"' || c === "`") {
          i = scanQuoted(sql, i) - 1;
          continue;
        }
        if (c === "(") depth++;
        else if (c === ")") depth--;
      }
      let current = depth;
      for (let i = close; i < sql.length; i++) {
        const c = sql[i]!;
        if (c === "'" || c === '"' || c === "`") {
          i = scanQuoted(sql, i) - 1;
          continue;
        }
        if (c === "(") current++;
        else if (c === ")") {
          current--;
          if (current < depth) {
            end = i;
            break;
          }
        }
      }
    }
    const body = sql.slice(at, end);
    const keys = sql.slice(open + 1, close - 1).trim();
    const fromAt = findTopLevelKeyword(body, "from", close - at);
    const orderAt = fromAt >= 0 ? findTopLevelKeyword(body, "order by", fromAt) : -1;
    if (fromAt < 0 || orderAt < 0) return null;
    const limitAt = findTopLevelKeyword(body, "limit", orderAt);
    const endOrder = limitAt >= 0 ? limitAt : body.length;
    const selection = body.slice(close - at, fromAt).trim();
    const fromWhere = body.slice(fromAt, orderAt).trim();
    const order = body.slice(orderAt + "order by".length, endOrder).trim();
    const trailing = limitAt >= 0 ? body.slice(limitAt) : "";
    const moved = countParameters(order);
    // Nested rewrites move ORDER BY parameters ahead of the statement's other placeholders. Only a
    // parameterless ordering is safe there; the direct statement carries a rotation for its driver.
    if (!direct && moved > 0) return null;
    const rewritten = `${sql.slice(0, at)}select * from (select ${selection}, row_number() over (partition by ${keys} order by ${order}) as __dougbot_distinct_on_rn ${fromWhere}) __dougbot_distinct_on where __dougbot_distinct_on_rn = 1 ${trailing}${sql.slice(end)}`;
    return { rewritten, moved };
  };

  const direct = /select\s+distinct\s+on\s*\(/i.exec(input);
  if (direct && input.slice(0, direct.index).trim() === "") {
    const rewritten = rewriteAt(input, direct.index, true);
    if (!rewritten) return input;
    distinctOnMoved = rewritten.moved;
    return rewritten.rewritten;
  }

  let out = input;
  for (let guard = 0; guard < 100; guard++) {
    const match = /select\s+distinct\s+on\s*\(/i.exec(out);
    if (!match) return out;
    const rewritten = rewriteAt(out, match.index, false);
    if (!rewritten) return out;
    out = rewritten.rewritten;
  }
  return out;
}

function replaceArrayConstructors(sql: string) {
  let out = sql;
  for (let guard = 0; guard < 20000; guard++) {
    const at = out.toLowerCase().search(/\barray\s*\[/);
    if (at < 0) return out;
    const open = out.indexOf("[", at);
    const close = scanBalanced(out, open, "[", "]");
    if (close <= open) return out;
    const inner = out.slice(open + 1, close - 1);
    out = `${out.slice(0, at)}pg_array_build(${inner})${out.slice(close)}`;
  }
  return out;
}

function postgresArrayLiteral(value: string) {
  const inner = value.slice(1, -1);
  if (!inner.trim()) return "[]";
  const parts: string[] = [];
  let cur = "";
  let quoted = false;
  let wasQuoted = false;
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i]!;
    if (quoted) {
      if (c === "\\" && i + 1 < inner.length) {
        cur += inner[++i];
      } else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"') {
      quoted = true;
      wasQuoted = true;
    } else if (c === ",") {
      parts.push(cur);
      cur = "";
      wasQuoted = false;
    } else cur += c;
  }
  parts.push(cur);
  return JSON.stringify(parts.map((part) => (wasQuoted || part === "" ? part : part)));
}

function jsonbLiteral(literal: string) {
  const text = literal.replace(/''/g, "'");
  try {
    const parsed = JSON.parse(text);
    if (typeof parsed === "string") return `'${parsed.replace(/'/g, "''")}'`;
    // SQLite has no JSON type: scalar jsonb literals must stay text so the compatibility
    // functions parse them back as JSON instead of reading TRUE as integer 1.
    if (typeof parsed === "number" || typeof parsed === "boolean" || parsed === null)
      return `'${text.replace(/'/g, "''")}'`;
  } catch {}
  return `'${literal}'`;
}

/** Numeric PostgreSQL casts change SQLite's type ordering in comparisons, so they survive as SQLite casts. */
function preserveNumericCasts(sql: string) {
  const typePattern = /^\s*(numeric|decimal|bigint|integer|int|smallint|real|float8?|double\s+precision)\b/i;
  let out = sql;
  for (let guard = 0; guard < 1000; guard++) {
    let found = -1;
    let typeEnd = -1;
    let type = "";
    let i = 0;
    while (i < out.length) {
      const c = out[i]!;
      if (c === "'" || c === '"' || c === "`") {
        i = scanQuoted(out, i);
        continue;
      }
      if (c === ":" && out[i + 1] === ":") {
        const match = typePattern.exec(out.slice(i + 2));
        if (match) {
          found = i;
          type = match[1]!.replace(/\s+/g, " ").toLowerCase();
          typeEnd = i + 2 + match[0].length;
          break;
        }
      }
      i++;
    }
    if (found < 0) return out;
    let left = leftOperand(out, found);
    if (!left) return out;
    // An aggregate FILTER clause ends in a parenthesized WHERE. PostgreSQL's cast applies to the
    // aggregate, not to that parenthesis: count(*) filter (where …)::int.
    if (/^\(\s*where\b/i.test(out.slice(left[0], left[1]))) {
      const filter = /\bfilter\s*$/i.exec(out.slice(0, left[0]));
      if (filter) {
        const aggregateEnd = filter.index;
        const aggregate = leftOperand(out, aggregateEnd);
        if (aggregate) left = [aggregate[0], left[1]];
      }
    }
    const affinity = ["bigint", "integer", "int", "smallint"].includes(type) ? "integer" : "numeric";
    out = `${out.slice(0, left[0])}cast(${out.slice(left[0], left[1])} as ${affinity})${out.slice(typeEnd)}`;
  }
  return out;
}

/** PostgreSQL uuid casts canonicalize 32 hexadecimal digits with hyphens; SQLite compares uuid text. */
function replaceUuidCasts(sql: string) {
  let out = sql;
  for (let guard = 0; guard < 20000; guard++) {
    const match = /::\s*uuid\b(?!\s*\[)/i.exec(out);
    if (!match) return out.replace(/\bcast\s*\(([^()]+)\s+as\s+uuid\s*\)/gi, "pg_uuid($1)");
    const left = leftOperand(out, match.index);
    if (!left) return out;
    out = `${out.slice(0, left[0])}pg_uuid(${out.slice(left[0], left[1])})${out.slice(match.index + match[0].length)}`;
  }
  return out.replace(/\bcast\s*\(([^()]+)\s+as\s+uuid\s*\)/gi, "pg_uuid($1)");
}

/** PostgreSQL date casts yield the ISO day text that the reports group and return. */
function replaceDateCasts(sql: string) {
  let out = sql;
  for (let guard = 0; guard < 20000; guard++) {
    const match = /::\s*date\b/i.exec(out);
    if (!match) return out.replace(/\bcast\s*\(([^()]+)\s+as\s+date\s*\)/gi, "pg_date($1)");
    const left = leftOperand(out, match.index);
    if (!left) return out;
    out = `${out.slice(0, left[0])}pg_date(${out.slice(left[0], left[1])})${out.slice(match.index + match[0].length)}`;
  }
  return out.replace(/\bcast\s*\(([^()]+)\s+as\s+date\s*\)/gi, "pg_date($1)");
}

/** PostgreSQL timestamptz input is epoch milliseconds here, whether the value is a column, expression or parameter. */
function replaceTimestampCasts(sql: string) {
  let out = sql;
  for (let guard = 0; guard < 20000; guard++) {
    const match = /::\s*(?:timestamptz|timestamp(?:\s+with\s+time\s+zone)?)\b(?!\s*\[)/i.exec(out);
    if (!match) return out;
    const left = leftOperand(out, match.index);
    if (!left) return out;
    out = `${out.slice(0, left[0])}pg_timestamp(${out.slice(left[0], left[1])})${out.slice(match.index + match[0].length)}`;
  }
  return out;
}

function stripCasts(sql: string) {
  let out = sql;
  out = out.replace(/'(infinity)'::(?:timestamptz|timestamp(?:\s+with\s+time\s+zone)?)/gi, "1e999");
  out = out.replace(/'(-infinity)'::(?:timestamptz|timestamp(?:\s+with\s+time\s+zone)?)/gi, "-1e999");
  out = out.replace(/\?::xid8/gi, "pg_xid(?)");
  out = out.replace(/'(\d+)'::xid8/gi, "pg_xid('$1')");
  out = out.replace(/\?::(?:timestamptz|timestamp(?:\s+with\s+time\s+zone)?)/gi, "pg_timestamp(?)");
  out = replaceTimestampCasts(out);
  out = out.replace(/\?::interval/gi, "pg_interval_ms(?)");
  out = out.replace(/\?::(?:text|uuid|integer|bigint|smallint|float8|timestamptz)\[\]/gi, "pg_array_json(?)");
  out = out.replace(/(\([^()]*->>[^()]*\))::boolean/gi, "pg_boolean($1)");
  out = out.replace(/'((?:(?:''|[^']))*)'::jsonb/gi, (_m, literal) => jsonbLiteral(String(literal)));
  out = out.replace(
    /'(\{(?:[^{}"]|"(?:[^"\\]|\\.)*")*\})'::(?:text|uuid|integer|bigint|smallint|float8|timestamptz)\[\]/gi,
    (_m, lit) => `'${postgresArrayLiteral(lit).replace(/'/g, "''")}'`,
  );
  let result = "";
  let i = 0;
  while (i < out.length) {
    const c = out[i]!;
    if (c === "'" || c === '"' || c === "`") {
      const end = scanQuoted(out, i);
      result += out.slice(i, end);
      i = end;
      continue;
    }
    if (c === ":" && out[i + 1] === ":") {
      i += 2;
      while (/\s/.test(out[i] ?? "")) i++;
      while (/[\w]/.test(out[i] ?? "")) i++;
      if (out.slice(i, i + 2) === "[]") i += 2;
      const rest = out.slice(i).toLowerCase();
      if (rest.startsWith(" with time zone")) i += " with time zone".length;
      else if (rest.startsWith(" without time zone")) i += " without time zone".length;
      else if (rest.startsWith(" precision")) i += " precision".length;
      continue;
    }
    result += c;
    i++;
  }
  return result;
}

/** PostgreSQL SUBSTRING(x FROM a [FOR b]) is SQLite SUBSTR(x, a[, b]). */
function replaceSubstring(sql: string) {
  let out = sql;
  for (let guard = 0; guard < 20000; guard++) {
    const match = /\bsubstring\s*\(/i.exec(out);
    if (!match) return out;
    const open = out.indexOf("(", match.index);
    const end = scanBalanced(out, open);
    if (end === open) return out;
    const inner = out.slice(open + 1, end - 1);
    const fromAt = findTopLevelKeyword(inner, "from");
    if (fromAt < 0) return out;
    const value = inner.slice(0, fromAt).trim();
    const rest = inner.slice(fromAt + "from".length).trim();
    const forAt = findTopLevelKeyword(rest, "for");
    const args =
      forAt >= 0
        ? `${value}, ${rest.slice(0, forAt).trim()}, ${rest.slice(forAt + "for".length).trim()}`
        : `${value}, ${rest}`;
    out = `${out.slice(0, match.index)}substr(${args})${out.slice(end)}`;
  }
  return out;
}

/** PostgreSQL's numbered row generator as a recursive SQLite subquery. */
function replaceGenerateSeries(sql: string) {
  let out = sql;
  for (let guard = 0; guard < 20000; guard++) {
    const match = /\bgenerate_series\s*\(/i.exec(out);
    if (!match) return out;
    const open = out.indexOf("(", match.index);
    const close = scanBalanced(out, open);
    if (close === open) return out;
    const rest = out.slice(close);
    const aliasMatch = /^\s+(?:as\s+)?([a-z_]\w*)/i.exec(rest);
    if (!aliasMatch) return out;
    const [start = "1", end = "0"] = splitTopLevel(out.slice(open + 1, close - 1));
    const alias = aliasMatch[1]!;
    const replacement = `(with recursive __dougbot_generate_series(value) as (
      select ${start} union all select value + 1 from __dougbot_generate_series where value < ${end}
    ) select value as ${alias} from __dougbot_generate_series)`;
    out = out.slice(0, match.index) + replacement + out.slice(close + aliasMatch[0].length);
  }
  return out;
}

/** A direct db.execute whose whole text is one SELECT in parentheses is valid input SQL but not SQLite. */
function unwrapWholeParenthesizedSelect(sql: string) {
  const start = skipSpace(sql, 0);
  if (!/^\(\s*select\b/i.test(sql.slice(start))) return sql;
  const end = scanBalanced(sql, start);
  if (end === start || sql.slice(end).trim() !== "") return sql;
  return sql.slice(0, start) + sql.slice(start + 1, end - 1);
}

/** PostgreSQL date subtraction is integer days. ISO strings cannot subtract in SQLite. */
function replaceDateSubtraction(sql: string) {
  const readDate = (text: string, at: number) => {
    if (!/^pg_date\s*\(/i.test(text.slice(at))) return null;
    const open = text.indexOf("(", at);
    const close = scanBalanced(text, open);
    if (close === open) return null;
    return { arg: text.slice(open + 1, close - 1), end: close };
  };
  let out = sql;
  for (let guard = 0; guard < 20000; guard++) {
    const at = out.search(/pg_date\s*\(/i);
    if (at < 0) return out;
    const left = readDate(out, at);
    if (!left) return out;
    let pos = skipSpace(out, left.end);
    if (out[pos] !== "-") return out;
    pos = skipSpace(out, pos + 1);
    const right = readDate(out, pos);
    if (!right) return out;
    const replacement = `(cast(julianday(pg_date(${left.arg})) as integer) - cast(julianday(pg_date(${right.arg})) as integer))`;
    out = out.slice(0, at) + replacement + out.slice(right.end);
  }
  return out;
}

/** PostgreSQL POSITION(needle IN haystack) is SQLite INSTR(haystack, needle). */
function replacePosition(sql: string) {
  let out = sql;
  for (let guard = 0; guard < 20000; guard++) {
    const match = /\bposition\s*\(/i.exec(out);
    if (!match) return out;
    const open = out.indexOf("(", match.index);
    const end = scanBalanced(out, open);
    if (end === open) return out;
    const inner = out.slice(open + 1, end - 1);
    const at = findTopLevelKeyword(inner, "in");
    if (at < 0) return out;
    out = `${out.slice(0, match.index)}instr(${inner.slice(at + 2).trim()}, ${inner.slice(0, at).trim()})${out.slice(end)}`;
  }
  return out;
}

function replaceExtract(sql: string) {
  let out = sql;
  for (let guard = 0; guard < 20000; guard++) {
    const match = /\bextract\s*\(/i.exec(out);
    if (!match) return out;
    const open = out.indexOf("(", match.index);
    const close = scanBalanced(out, open);
    const inner = out.slice(open + 1, close - 1);
    const parts = /^(\w+)\s+from\s+([\s\S]+)$/i.exec(inner.trim());
    if (!parts) return out;
    out = `${out.slice(0, match.index)}pg_extract('${parts[1]!.toLowerCase()}', ${parts[2]!})${out.slice(close)}`;
  }
  return out;
}

function replaceIntervals(sql: string) {
  return sql.replace(/\binterval\s+('(?:''|[^'])*'|\?)/gi, "pg_interval_ms($1)");
}

function replaceNamedMakeInterval(sql: string) {
  let out = sql;
  for (let guard = 0; guard < 20000; guard++) {
    const match = /\bmake_interval\s*\(/i.exec(out);
    if (!match) return out;
    const open = out.indexOf("(", match.index);
    const close = scanBalanced(out, open);
    const inner = out.slice(open + 1, close - 1);
    if (!inner.includes("=>")) return out;
    const args = splitTopLevel(inner).flatMap((part) => {
      const named = /^(\w+)\s*=>\s*([\s\S]+)$/.exec(part);
      return named ? [`'${named[1]!.toLowerCase()}'`, named[2]!] : [part];
    });
    out = `${out.slice(0, match.index)}pg_make_interval_named(${args.join(", ")})${out.slice(close)}`;
  }
  return out;
}

function replaceAnyAll(sql: string) {
  let out = sql;
  for (let guard = 0; guard < 20000; guard++) {
    const match = /\b(any|all)\s*\(/i.exec(out);
    if (!match) return out;
    const before = skipSpaceBack(out, match.index);
    let op = "";
    let opStart = before;
    if (out.slice(Math.max(0, before - 2), before) === "<>") {
      op = "<>";
      opStart = before - 2;
    } else if (out.slice(Math.max(0, before - 2), before) === "!=") {
      op = "!=";
      opStart = before - 2;
    } else if (out[before - 1] === "=") {
      op = "=";
      opStart = before - 1;
    } else {
      // Not an ANY/ALL predicate (for example a function argument named any); leave it alone by
      // replacing this occurrence with a markerless copy is unsafe, so stop here.
      return out;
    }
    const left = leftOperand(out, opStart);
    const open = out.indexOf("(", match.index);
    const close = scanBalanced(out, open);
    if (!left || close <= open) return out;
    const array = out.slice(open + 1, close - 1);
    const positive = op === "=";
    const call = `${positive ? "" : "not "}pg_in_array(${out.slice(left[0], left[1])}, ${array})`;
    out = out.slice(0, left[0]) + call + out.slice(close);
  }
  return out;
}

function replaceJsonArrayElements(sql: string) {
  let out = sql;
  const pattern = /\b(?:jsonb_array_elements(?:_text)?|json_array_elements(?:_text)?)\s*\(/i;
  for (let guard = 0; guard < 20000; guard++) {
    const match = pattern.exec(out);
    if (!match) return out;
    const open = out.indexOf("(", match.index);
    const close = scanBalanced(out, open);
    const expr = out.slice(open + 1, close - 1);
    let pos = skipSpace(out, close);
    let alias = "";
    let column = "value";
    let ordinalColumn = "";
    const withOrdinality = /^with\s+ordinality\s+/i.exec(out.slice(pos));
    if (withOrdinality) pos += withOrdinality[0].length;
    const asMatch = /^(?:as\s+)?([A-Za-z_]\w*)/i.exec(out.slice(pos));
    if (asMatch && !/^(where|on|group|order|limit|union|returning)\b/i.test(out.slice(pos))) {
      alias = asMatch[1]!;
      pos += asMatch[0].length;
      const afterAlias = skipSpace(out, pos);
      if (out[afterAlias] === "(") {
        const colsEnd = scanBalanced(out, afterAlias);
        const columns = splitTopLevel(out.slice(afterAlias + 1, colsEnd - 1));
        column = columns[0] ?? "value";
        ordinalColumn = columns[1] ?? "";
        pos = colsEnd;
      }
    }
    const stack: number[] = [];
    for (let i = 0; i < match.index; i++) {
      const c = out[i]!;
      if (c === "'" || c === '"' || c === "`") {
        i = scanQuoted(out, i) - 1;
        continue;
      }
      if (c === "(") stack.push(i);
      else if (c === ")") stack.pop();
    }
    const scopeStart = stack.length ? stack[stack.length - 1]! : 0;
    const scopeEnd = stack.length ? scanBalanced(out, scopeStart) : out.length;
    let before = out.slice(scopeStart, match.index);
    let after = out.slice(pos, scopeEnd);
    const escapeIdent = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const replaceBare = (text: string, name: string, replacement: string) =>
      text.replace(new RegExp(`(^|[^\\w."])${escapeIdent(name)}(?![\\w".])`, "gi"), `$1${replacement}`);
    const escapedAlias = escapeIdent(alias);
    if (alias && column !== "value") {
      const reference = new RegExp(`\\b${escapedAlias}\\s*\\.\\s*${escapeIdent(column)}\\b`, "gi");
      before = before.replace(reference, `${alias}.value`);
      after = after.replace(reference, `${alias}.value`);
    } else if (alias) {
      before = replaceBare(before, alias, `${alias}.value`);
      after = replaceBare(after, alias, `${alias}.value`);
    }
    if (alias && ordinalColumn) {
      const ordinalReference = new RegExp(`\\b${escapedAlias}\\s*\\.\\s*${escapeIdent(ordinalColumn)}\\b`, "gi");
      before = before.replace(ordinalReference, `(${alias}.key + 1)`);
      after = after.replace(ordinalReference, `(${alias}.key + 1)`);
      before = replaceBare(before, ordinalColumn, `(${alias}.key + 1)`);
      after = replaceBare(after, ordinalColumn, `(${alias}.key + 1)`);
    }
    out = `${out.slice(0, scopeStart)}${before}json_each(pg_array_json(${expr}))${alias ? ` as ${alias}` : ""}${after}${out.slice(scopeEnd)}`;
  }
  return out;
}

function replaceUnnest(sql: string) {
  let out = sql;
  for (let guard = 0; guard < 20000; guard++) {
    const match = /\bunnest\s*\(/i.exec(out);
    if (!match) return out;
    const open = out.indexOf("(", match.index);
    const close = scanBalanced(out, open);
    const args = splitTopLevel(out.slice(open + 1, close - 1));
    if (args.length !== 1) return out;
    let pos = skipSpace(out, close);
    let alias = "";
    let column = "value";
    let ordinalColumn = "";
    const withOrdinality = /^with\s+ordinality\s+/i.exec(out.slice(pos));
    if (withOrdinality) pos += withOrdinality[0].length;
    const asMatch = /^(?:as\s+)?([A-Za-z_]\w*)/i.exec(out.slice(pos));
    if (asMatch) {
      alias = asMatch[1]!;
      pos += asMatch[0].length;
      const afterAlias = skipSpace(out, pos);
      if (out[afterAlias] === "(") {
        const colsEnd = scanBalanced(out, afterAlias);
        const columns = splitTopLevel(out.slice(afterAlias + 1, colsEnd - 1));
        column = columns[0] ?? "value";
        ordinalColumn = columns[1] ?? "";
        pos = colsEnd;
      }
    }
    const expr = args[0];

    // References to the function's output columns can occur before the FROM clause as well as after it.
    // Limit their renaming to the innermost parenthesized query that contains the unnest call.
    const stack: number[] = [];
    for (let i = 0; i < match.index; i++) {
      const c = out[i]!;
      if (c === "'" || c === '"' || c === "`") {
        i = scanQuoted(out, i) - 1;
        continue;
      }
      if (c === "(") stack.push(i);
      else if (c === ")") stack.pop();
    }
    const scopeStart = stack.length ? stack[stack.length - 1]! : 0;
    const scopeEnd = stack.length ? scanBalanced(out, scopeStart) : out.length;
    let before = out.slice(scopeStart, match.index);
    let after = out.slice(pos, scopeEnd);
    const escapeIdent = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const replaceBare = (text: string, name: string, replacement: string) =>
      text.replace(new RegExp(`(^|[^\\w."])${escapeIdent(name)}(?![\\w".])`, "gi"), `$1${replacement}`);
    if (alias) {
      const escapedAlias = escapeIdent(alias);
      if (ordinalColumn) {
        const ordinalReference = new RegExp(`\\b${escapedAlias}\\s*\\.\\s*${escapeIdent(ordinalColumn)}\\b`, "gi");
        before = before.replace(ordinalReference, `(${alias}.key + 1)`);
        after = after.replace(ordinalReference, `(${alias}.key + 1)`);
        before = replaceBare(before, ordinalColumn, `(${alias}.key + 1)`);
        after = replaceBare(after, ordinalColumn, `(${alias}.key + 1)`);
      }
      if (column !== "value") {
        const reference = new RegExp(`\\b${escapedAlias}\\s*\\.\\s*${escapeIdent(column)}\\b`, "gi");
        before = before.replace(reference, `${alias}.value`);
        after = after.replace(reference, `${alias}.value`);
        if (ordinalColumn) {
          before = replaceBare(before, column, `${alias}.value`);
          after = replaceBare(after, column, `${alias}.value`);
        }
      } else {
        before = replaceBare(before, alias, `${alias}.value`);
        after = replaceBare(after, alias, `${alias}.value`);
      }
    }
    out = `${out.slice(0, scopeStart)}${before}json_each(pg_array_json(${expr}))${alias ? ` as ${alias}` : ""}${after}${out.slice(scopeEnd)}`;
  }
  return out;
}

function replacePostgresStringFunctions(sql: string) {
  let out = sql;
  for (let guard = 0; guard < 20000; guard++) {
    const match = /\btrim\s*\(/i.exec(out);
    if (!match) break;
    const open = out.indexOf("(", match.index);
    const close = scanBalanced(out, open);
    if (close <= open) break;
    const inner = out.slice(open + 1, close - 1);
    const form = /^(both|leading|trailing)\s+('(?:[^']|'')*')\s+from\s+([\s\S]+)$/i.exec(inner.trim());
    if (!form) break;
    const fn =
      form[1]!.toLowerCase() === "leading" ? "ltrim" : form[1]!.toLowerCase() === "trailing" ? "rtrim" : "trim";
    out = `${out.slice(0, match.index)}${fn}(${form[3]}, ${form[2]})${out.slice(close)}`;
  }
  for (let guard = 0; guard < 20000; guard++) {
    const match = /\bleft\s*\(/i.exec(out);
    if (!match) return out;
    const open = out.indexOf("(", match.index);
    const close = scanBalanced(out, open);
    if (close <= open) return out;
    const args = splitTopLevel(out.slice(open + 1, close - 1));
    if (args.length !== 2) return out;
    out = `${out.slice(0, match.index)}substr(${args[0]}, 1, ${args[1]})${out.slice(close)}`;
  }
  return out;
}

function replaceLocking(sql: string) {
  return sql
    .replace(
      /\bfor\s+(?:no\s+key\s+)?update(?:\s+of\s+(?:"?\w+"?\.)?"?\w+"?(?:\s*,\s*"?\w+"?)*)?(?:\s+skip\s+locked)?\b/gi,
      "",
    )
    .replace(/\bfor\s+key\s+share(?:\s+of\s+(?:"?\w+"?\.)?"?\w+"?)?\b/gi, "");
}

function replaceAtTimeZone(sql: string) {
  return replaceInfix(sql, " at time zone ", (left, right) => `pg_at_time_zone(${left}, ${right})`);
}

/** PostgreSQL's ARRAY(SELECT …) row collection is SQLite's JSON aggregate over the same rows. */
function replaceArrayConstructorQueries(sql: string) {
  let out = sql;
  for (let guard = 0; guard < 20000; guard++) {
    const match = /\barray\s*\(\s*select\b/i.exec(out);
    if (!match) return out;
    const open = out.indexOf("(", match.index);
    const close = scanBalanced(out, open);
    if (close === open) return out;
    const inner = out.slice(open + 1, close - 1);
    const selectMatch = /^\s*select\b/i.exec(inner);
    if (!selectMatch) return out;
    const fromAt = findTopLevelKeyword(inner, "from", selectMatch[0].length);
    if (fromAt < 0) return out;
    const expression = inner.slice(selectMatch[0].length, fromAt).trim();
    let rest = inner.slice(fromAt).trim();
    const orderAt = findTopLevelKeyword(rest, "order by");
    let ordering = "";
    if (orderAt >= 0) {
      ordering = rest.slice(orderAt + "order by".length).trim();
      rest = rest.slice(0, orderAt).trim();
    }
    const aggregate = ordering
      ? `json_group_array(${expression} order by ${ordering})`
      : `json_group_array(${expression})`;
    out = `${out.slice(0, match.index)}(select ${aggregate} ${rest})${out.slice(close)}`;
  }
  return out;
}

function keywordAt(sql: string, keyword: string, at: number) {
  if (sql.slice(at, at + keyword.length).toLowerCase() !== keyword) return false;
  const before = at === 0 ? " " : sql[at - 1]!;
  const after = sql[at + keyword.length] ?? " ";
  return !/[\w"]/.test(before) && !/[\w"]/.test(after);
}

function lastTopLevelKeyword(sql: string, keyword: string, before: number) {
  let depth = 0;
  let found = -1;
  for (let i = 0; i < before; i++) {
    const c = sql[i]!;
    if (c === "'" || c === '"' || c === "`") {
      i = scanQuoted(sql, i) - 1;
      continue;
    }
    if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (depth === 0 && /\s/.test(c) && keywordAt(sql, keyword, i + 1)) found = i + 1;
    else if (depth === 0 && i === 0 && keywordAt(sql, keyword, i)) found = i;
  }
  return found;
}

/**
 * PostgreSQL grouping sets become one UNION ALL branch per set. Repeating the query repeats its placeholders in
 * the same order, which the driver mirrors through sqliteParameterRepeat.
 */
function rewriteGroupingSets(sql: string) {
  const groupMatch = /\bgroup\s+by\s+grouping\s+sets\s*/i.exec(sql);
  if (!groupMatch) return { sql, repeat: 1 };
  const pos = skipSpace(sql, groupMatch.index + groupMatch[0].length);
  if (sql[pos] !== "(") return { sql, repeat: 1 };
  const setsEnd = scanBalanced(sql, pos);
  if (setsEnd === pos) return { sql, repeat: 1 };
  const setsText = sql.slice(pos + 1, setsEnd - 1);
  const sets = splitTopLevel(setsText).map((part) => {
    const inner = part.trim().replace(/^\(/, "").replace(/\)$/, "");
    return inner.trim() ? splitTopLevel(inner).map((column) => column.trim().replace(/^"|"$/g, "")) : [];
  });
  if (!sets.length) return { sql, repeat: 1 };
  const fromAt = lastTopLevelKeyword(sql, "from", groupMatch.index);
  const selectAt = fromAt >= 0 ? lastTopLevelKeyword(sql, "select", fromAt) : -1;
  if (fromAt < 0 || selectAt < 0) return { sql, repeat: 1 };
  const prefix = sql.slice(0, selectAt);
  const selectList = sql.slice(selectAt + "select".length, fromAt).trim();
  const fromWhere = sql.slice(fromAt, groupMatch.index).trim();
  const suffix = sql.slice(setsEnd).trim();
  const columns = [...new Set(sets.flat())];
  const escapeRe = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const branches = sets.map((set) => {
    const items = splitTopLevel(selectList).map((item) => {
      let out = item.trim();
      for (const column of columns) {
        const grouped = set.includes(column) ? 0 : 1;
        out = out.replace(new RegExp(`\\bgrouping\\s*\\(\\s*"?${escapeRe(column)}"?\\s*\\)`, "gi"), String(grouped));
        const bare = new RegExp(`^"?${escapeRe(column)}"?(\\s+as\\s+(?:"[^"]+"|[a-z_]\\w*))?$`, "i");
        if (!set.includes(column) && bare.test(out)) out = out.replace(bare, `null as "${column}"`);
      }
      return out;
    });
    const groupBy = set.length ? ` group by ${set.map((column) => `"${column}"`).join(", ")}` : "";
    return `select * from (${prefix}select ${items.join(", ")} ${fromWhere}${groupBy})`;
  });
  return { sql: `${branches.join(" union all ")}${suffix ? ` ${suffix}` : ""}`, repeat: sets.length };
}

/** SQLite takes VALUES in FROM but not PostgreSQL's column aliases after its table alias. */
function replaceValuesColumnAliases(sql: string) {
  let out = sql;
  for (let guard = 0; guard < 20000; guard++) {
    const match = /\(\s*values\s*\(/i.exec(out);
    if (!match) return out;
    const open = out.indexOf("(", match.index);
    const close = scanBalanced(out, open);
    if (close === open) return out;
    const pos = skipSpace(out, close);
    const aliasMatch = /^(?:as\s+)?([a-z_]\w*)\s*\(/i.exec(out.slice(pos));
    if (!aliasMatch) return out;
    const alias = aliasMatch[1]!;
    const colsOpen = pos + aliasMatch[0].length - 1;
    const colsEnd = scanBalanced(out, colsOpen);
    if (colsEnd === colsOpen) return out;
    const columns = splitTopLevel(out.slice(colsOpen + 1, colsEnd - 1)).map((column) => column.trim());
    const values = out.slice(open, close);
    const selections = columns
      .map((column, index) => `column${index + 1} as "${column.replace(/^"|"$/g, "")}"`)
      .join(", ");
    out = `${out.slice(0, match.index)}(select ${selections} from ${values}) as ${alias}${out.slice(colsEnd)}`;
  }
  return out;
}

/** PostgreSQL can project unnest as a row-producing SELECT item; SQLite needs json_each in FROM. */
function replaceProjectedUnnest(sql: string) {
  for (;;) {
    const match = /\bselect\s+(distinct\s+)?unnest\s*\(/i.exec(sql);
    if (!match) break;
    const open = sql.indexOf("(", match.index);
    const close = scanBalanced(sql, open);
    if (close === open) break;
    const args = splitTopLevel(sql.slice(open + 1, close - 1));
    if (args.length !== 1) break;
    let pos = skipSpace(sql, close);
    let alias = "";
    const asMatch = /^(?:as\s+)?([A-Za-z_]\w*)/i.exec(sql.slice(pos));
    if (asMatch && !/^(from|where|group|order|limit|union|returning)\b/i.test(asMatch[1]!)) {
      alias = asMatch[1]!;
      pos += asMatch[0].length;
    }
    // A set-returning function cannot be a SQLite projection. The one-statement form has no
    // source of its own, so json_each itself becomes the source and its value keeps the alias.
    if (!/^\s*from\b/i.test(sql.slice(pos))) {
      sql = `${sql.slice(0, match.index)}select ${match[1] ?? ""}value${alias ? ` as ${alias}` : ""} from json_each(pg_array_json(${args[0]}))${sql.slice(pos)}`;
      continue;
    }
    break;
  }
  let out = sql.replace(
    /\bselect\s+unnest\s*\(\s*pg_array_json\((\?)\)\s*\)(?!\s+from\b)/gi,
    "select value from json_each(pg_array_json($1))",
  );
  out = out.replace(
    /\bselect\s+unnest\s*\(([^()]+)\)\s+from\s+((?:"[^"]+"|[a-z_]\w*))/gi,
    "select u.value from $2, json_each(pg_array_json($1)) as u",
  );
  out = out.replace(
    /\bselect\s+unnest\s*\(([^()]+)\)(?!\s+from\b)/gi,
    "select value from json_each(pg_array_json($1))",
  );
  return out;
}

/** SQLite writes TRUE as the number 1; inside JSON builders it must remain a JSON boolean. */
function quoteJsonBooleanArguments(sql: string) {
  let out = sql;
  const pattern = /\bjsonb?_(?:build_object|build_array)\s*\(/gi;
  for (;;) {
    const match = pattern.exec(out);
    if (!match) return out;
    const open = out.indexOf("(", match.index);
    const close = scanBalanced(out, open);
    if (close === open) return out;
    const inner = out.slice(open + 1, close - 1);
    const quoted = splitTopLevel(inner)
      .map((part) => {
        const text = part.trim();
        if (/^\?\s*::\s*boolean$/i.test(text)) return "pg_boolean_json_text(?)";
        return /^(true|false)$/i.test(text) ? `'${text.toLowerCase()}'` : part;
      })
      .join(",");
    out = `${out.slice(0, open + 1)}${quoted}${out.slice(close - 1)}`;
    pattern.lastIndex = close;
  }
}

function stripOuterParens(text: string) {
  let out = text.trim();
  for (;;) {
    if (!out.startsWith("(")) return out;
    const close = scanBalanced(out, 0);
    if (close !== out.length) return out;
    out = out.slice(1, -1).trim();
  }
}

function hasTopLevelBooleanOperator(text: string) {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === "'" || c === '"' || c === "`") {
      i = scanQuoted(text, i) - 1;
      continue;
    }
    if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (depth === 0) {
      if (["=", "<", ">"].includes(c)) return true;
      if (/[a-z]/i.test(c)) {
        const word = /^[a-z_]+/i.exec(text.slice(i))?.[0]?.toLowerCase();
        if (word && ["is", "in", "like", "ilike", "exists", "between"].includes(word)) return true;
      }
    }
  }
  return false;
}

/** Whether a SQL expression's PostgreSQL type is boolean, as far as the compatibility rewrites can tell. */
function looksBooleanExpression(input: string): boolean {
  const text = stripOuterParens(input);
  if (/^(?:true|false)$/i.test(text) || /^not\b/i.test(text)) return true;
  const call = /^([a-z_]\w*)\s*\(/i.exec(text)?.[1]?.toLowerCase();
  if (
    call &&
    [
      "pg_in_array",
      "pg_json_key",
      "pg_json_any_key",
      "pg_json_all_keys",
      "pg_json_or_array_contains",
      "pg_array_overlap",
      "pg_regex_match",
      "pg_ilike",
      "pg_ts_match",
      "starts_with",
    ].includes(call)
  )
    return true;
  if (/^case\b/i.test(text)) {
    const branches: string[] = [];
    for (const match of text.matchAll(/\bthen\b([\s\S]*?)(?=\bwhen\b|\belse\b|\bend\b|$)/gi)) branches.push(match[1]!);
    const otherwise = /\belse\b([\s\S]*?)\bend\s*$/i.exec(text)?.[1];
    if (otherwise) branches.push(otherwise);
    return branches.length > 0 && branches.every((branch) => looksBooleanExpression(branch));
  }
  return hasTopLevelBooleanOperator(text);
}

/** SQLite writes boolean SQL as 1/0; jsonb_object_agg must carry PostgreSQL's JSON true/false instead. */
function quoteJsonObjectAggBooleans(sql: string) {
  let out = sql;
  const pattern = /\bjsonb_object_agg\s*\(/gi;
  for (;;) {
    const match = pattern.exec(out);
    if (!match) return out;
    const open = out.indexOf("(", match.index);
    const close = scanBalanced(out, open);
    if (close === open) return out;
    const args = splitTopLevel(out.slice(open + 1, close - 1));
    if (args.length === 2 && looksBooleanExpression(args[1]!) && !/^\s*pg_boolean_json_text\s*\(/i.test(args[1]!)) {
      const inner = `${args[0]},pg_boolean_json_text(${args[1]})`;
      out = `${out.slice(0, open + 1)}${inner}${out.slice(close - 1)}`;
      pattern.lastIndex = open + inner.length + 2;
    }
  }
}

/** PostgreSQL jsonb_each rows expose jsonb values; SQLite json_each rows expose unwrapped scalars. */
function replaceJsonbEach(sql: string) {
  let out = sql;
  for (let guard = 0; guard < 20000; guard++) {
    const match = /\bjsonb_each\s*\(/i.exec(out);
    if (!match) return out;
    const open = out.indexOf("(", match.index);
    const close = scanBalanced(out, open);
    if (close === open) return out;
    const expr = out.slice(open + 1, close - 1);
    let pos = skipSpace(out, close);
    const asMatch = /^(?:as\s+)?([A-Za-z_]\w*)/i.exec(out.slice(pos));
    const reserved = new Set([
      "on",
      "where",
      "join",
      "left",
      "right",
      "inner",
      "full",
      "cross",
      "group",
      "order",
      "limit",
      "offset",
      "returning",
      "union",
      "except",
      "intersect",
    ]);
    let alias = asMatch && !reserved.has(asMatch[1]!.toLowerCase()) ? asMatch[1]! : "";
    if (alias) pos += asMatch![0].length;
    else alias = `pg_each_${guard}`;

    const stack: number[] = [];
    for (let i = 0; i < match.index; i++) {
      const c = out[i]!;
      if (c === "'" || c === '"' || c === "`") {
        i = scanQuoted(out, i) - 1;
        continue;
      }
      if (c === "(") stack.push(i);
      else if (c === ")") stack.pop();
    }
    const scopeStart = stack.length ? stack[stack.length - 1]! : 0;
    const scopeEnd = stack.length ? scanBalanced(out, scopeStart) : out.length;
    let before = out.slice(scopeStart, match.index);
    let after = out.slice(pos, scopeEnd);
    const escapedAlias = alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const jsonValue = `pg_jsonb_each_value(${alias}.type, ${alias}.value)`;
    const directItem = (source: string, start: number, end: number) =>
      /(?:\bselect(?:\s+distinct)?|,)\s*$/i.test(source.slice(0, start)) &&
      /^\s*(?=,|\bfrom\b|$)/i.test(source.slice(end));
    const replaceReferences = (source: string) => {
      const qualified = new RegExp(`\\b${escapedAlias}\\s*\\.\\s*value\\b`, "gi");
      let replaced = source.replace(qualified, (whole, offset: number, full: string) =>
        directItem(full, offset, offset + whole.length) ? `${jsonValue} as value` : jsonValue,
      );
      const bare = /(^|[^\w."])value(?![\w".])/gi;
      replaced = replaced.replace(bare, (whole, prefix: string, offset: number, full: string) => {
        const start = offset + prefix.length;
        const end = start + "value".length;
        const expression = directItem(full, start, end) ? `${jsonValue} as value` : jsonValue;
        return `${prefix}${expression}`;
      });
      return replaced;
    };
    before = replaceReferences(before);
    after = replaceReferences(after);
    out = `${out.slice(0, scopeStart)}${before}json_each(${expr}) as ${alias} ${after}${out.slice(scopeEnd)}`;
  }
  return out;
}

/** PostgreSQL object-key rows are SQLite json_each keys. */
function replaceJsonObjectKeys(sql: string) {
  return sql.replace(
    /\bjsonb_object_keys\s*\(([^()]+)\)\s+(?:as\s+)?([a-z_]\w*)/gi,
    "(select key as $2 from json_each($1))",
  );
}

/** PostgreSQL's rowset JSON functions become SQLite's correlated json_each rows. */
function replaceJsonToRecordset(sql: string) {
  return sql.replace(
    /\bjsonb?_to_recordset\s*\(([^()]+)\)\s+as\s+([a-z_]\w*)\s*\(([^)]*)\)/gi,
    (_whole, expr, alias, columnsText) => {
      const columns = String(columnsText)
        .split(",")
        .map((part) => part.trim().split(/\s+/)[0])
        .filter(Boolean);
      const selections = columns.map((column) => `json_extract(j.value, '$.${column}') as "${column}"`).join(", ");
      return `(select ${selections || "j.value"} from json_each(${expr}) as j) as ${alias}`;
    },
  );
}

/** PostgreSQL DELETE ... USING becomes an EXISTS join, which SQLite supports. */
function rewriteDeleteUsing(sql: string) {
  const pattern =
    /\bdelete\s+from\s+((?:"[^"]+"|[a-z_]\w*))\s+(?:as\s+)?([a-z_]\w*)\s+using\s+((?:"[^"]+"|[a-z_]\w*))\s+(?:as\s+)?([a-z_]\w*)\s+where\s+/i;
  const match = pattern.exec(sql);
  if (!match) return sql;
  const target = match[1] ?? "";
  const targetAlias = match[2] ?? "";
  const source = match[3] ?? "";
  const sourceAlias = match[4] ?? "";
  let rest = sql.slice(match.index + match[0].length);
  let returning = "";
  const returningMatch = /\breturning\b/i.exec(rest);
  if (returningMatch) {
    returning = rest.slice(returningMatch.index);
    rest = rest.slice(0, returningMatch.index);
  }
  rest = rest.replace(/;\s*$/, "");
  const alias = new RegExp(`\\b${targetAlias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\.`, "gi");
  rest = rest.replace(alias, `${target}.`);
  returning = returning.replace(alias, `${target}.`);
  return `${sql.slice(0, match.index)}delete from ${target} where exists (select 1 from ${source} ${sourceAlias} where ${rest}) ${returning}`;
}

/** SQLite conflict targets name bare indexed columns, not PostgreSQL's table-qualified references. */
function rewriteConflictTargets(sql: string) {
  return sql.replace(/\bon\s+conflict\s*\(([^)]*)\)/gi, (_whole, columns) => {
    const bare = String(columns).replace(/"[^"]+"\s*\.\s*("[^"]+")/g, "$1");
    return `on conflict (${bare})`;
  });
}

/** SQLite takes no alias on a plain DELETE target; rewrite its references to the target table. */
function rewriteDeleteAliases(sql: string) {
  let out = sql;
  const pattern = /\bdelete\s+from\s+((?:"[^"]+"|[a-z_]\w*))\s+(?:as\s+)?([a-z_]\w*)\s+where\b/gi;
  for (let guard = 0; guard < 100; guard++) {
    const match = pattern.exec(out);
    if (!match) return out;
    const [whole, target = "", alias = ""] = match;
    const start = match.index;
    const bodyAt = start + whole.length;
    let end = out.length;
    let depth = 0;
    for (let i = bodyAt; i < out.length; i++) {
      const c = out[i]!;
      if (c === "'" || c === '"' || c === "`") {
        i = scanQuoted(out, i) - 1;
        continue;
      }
      if (c === "(") depth++;
      else if (c === ")") depth--;
      else if (c === ";" && depth === 0) {
        end = i;
        break;
      }
    }
    const reference = new RegExp(`\\b${alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\.`, "gi");
    const body = out.slice(bodyAt, end).replace(reference, `${target}.`);
    out = `${out.slice(0, start)}delete from ${target} where${body}${out.slice(end)}`;
    pattern.lastIndex = 0;
  }
  return out;
}

/** PostgreSQL target aliases are rewritten to the target name inside the update statement only. */
function rewriteUpdateAliases(sql: string) {
  let out = sql;
  const pattern = /\bupdate\s+((?:"[^"]+"|[a-z_]\w*))\s+(?:as\s+)?([a-z_]\w*)\s+set\b/gi;
  for (let guard = 0; guard < 100; guard++) {
    const match = pattern.exec(out);
    if (!match) return out;
    const [whole, target = "", alias = ""] = match;
    const start = match.index;
    const suffixAt = start + whole.length;
    let depth = 0;
    for (let i = 0; i < start; i++) {
      const c = out[i]!;
      if (c === "'" || c === '"' || c === "`") i = scanQuoted(out, i) - 1;
      else if (c === "(") depth++;
      else if (c === ")") depth--;
    }
    const initialDepth = depth;
    let end = out.length;
    for (let i = suffixAt; i < out.length; i++) {
      const c = out[i]!;
      if (c === "'" || c === '"' || c === "`") {
        i = scanQuoted(out, i) - 1;
        continue;
      }
      if (c === "(") depth++;
      else if (c === ")") {
        depth--;
        if (depth < initialDepth) {
          end = i;
          break;
        }
      }
    }
    const reference = new RegExp(`\\b${alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\.`, "gi");
    const body = out.slice(suffixAt, end).replace(reference, `${target}.`);
    out = `${out.slice(0, start)}update ${target} set${body}${out.slice(end)}`;
    pattern.lastIndex = 0;
  }
  return out;
}

// SQLite refuses `INSERT … SELECT … ON CONFLICT` unless the SELECT has a WHERE: without one,
// ON is parsed as a join operator. PostgreSQL accepts it, so give the SELECT a tautological WHERE.
function rewriteInsertSelectUpsert(sql: string) {
  return sql.replace(
    /\bfrom\s+([^\s)]+)\s+on\s+conflict\s*\(/gi,
    (_m, source) => `from ${source} where true on conflict (`,
  );
}

/** Aggregate input ORDER BY is PostgreSQL syntax; ordered compatibility aggregates carry it as arguments. */
function replaceAggregateOrder(sql: string) {
  const pattern = /\b(jsonb?_agg|array_agg)\s*\(/gi;
  let out = "";
  let last = 0;
  for (;;) {
    const match = pattern.exec(sql);
    if (!match) break;
    const open = match.index + match[0].length - 1;
    const end = scanBalanced(sql, open);
    if (end === open) break;
    const inner = sql.slice(open + 1, end - 1);
    const orderAt = findTopLevelKeyword(inner, "order by");
    if (orderAt < 0) continue;
    const expression = inner.slice(0, orderAt).trim();
    const ordering = inner.slice(orderAt + "order by".length).trim();
    const firstOrder = ordering.split(",")[0]?.trim() ?? ordering;
    const descending = /\bdesc(?:\s+nulls\s+(?:first|last))?\s*$/i.test(firstOrder);
    const orderExpression = firstOrder.replace(/\s+(?:asc|desc)(?:\s+nulls\s+(?:first|last))?\s*$/i, "").trim();
    const distinct = /^distinct\b/i.test(expression);
    const valueExpression = expression.replace(/^distinct\b/i, "").trim();
    const fn = match[1]!.toLowerCase().startsWith("array") ? "pg_array_agg_ordered" : "pg_json_agg_ordered";
    out += sql.slice(last, match.index);
    out += `${fn}(${valueExpression}, ${orderExpression || "null"}, ${descending ? 1 : 0}, ${distinct ? 1 : 0})`;
    last = end;
  }
  return out + sql.slice(last);
}

/** Ordered-set percentile syntax becomes the compatibility aggregate's ordinary two-argument call. */
function replacePercentileCont(sql: string) {
  const pattern = /\bpercentile_cont\s*\(/gi;
  let out = "";
  let last = 0;
  for (;;) {
    const match = pattern.exec(sql);
    if (!match) break;
    const open = match.index + match[0].length - 1;
    const close = scanBalanced(sql, open);
    if (close === open) break;
    let pos = skipSpace(sql, close);
    const within = /^within\s+group\s*/i.exec(sql.slice(pos));
    if (!within) continue;
    pos = skipSpace(sql, pos + within[0].length);
    if (sql[pos] !== "(") continue;
    const groupEnd = scanBalanced(sql, pos);
    if (groupEnd === pos) continue;
    const group = sql.slice(pos + 1, groupEnd - 1).trim();
    const order = /^order\s+by\s+([\s\S]+)$/i.exec(group)?.[1]?.trim();
    if (!order) continue;
    const expression = order.replace(/\s+(?:asc|desc)(?:\s+nulls\s+(?:first|last))?\s*$/i, "");
    out += sql.slice(last, match.index);
    out += `pg_percentile_cont(${sql.slice(open + 1, close - 1)}, ${expression})`;
    last = groupEnd;
  }
  return out + sql.slice(last);
}

/** The first 48 bits of a UUIDv7, as PostgreSQL's bit-cast clock comparison reads them. */
function replaceUuidBitClock(sql: string) {
  return sql.replace(
    /\(\s*'x'\s*\|\|\s*left\(\s*replace\(\s*((?:\?(?:::[a-z]+)?|"(?:[^"]+)"|[a-z_]\w*(?:\.[a-z_]\w*)?(?:::[a-z]+)?))\s*,\s*'-'\s*,\s*''\s*\)\s*,\s*12\s*\)\s*\)::bit\(48\)::bigint/gi,
    "pg_uuid_bit_clock($1)",
  );
}

/** PostgreSQL accepts an extra pair around the SELECT of EXISTS; SQLite does not. */
function replaceExistsDoubleParens(sql: string) {
  let out = sql;
  for (;;) {
    const match = /\bexists\s*\(\s*\(\s*select\b/i.exec(out);
    if (!match) return out;
    const first = out.indexOf("(", match.index);
    const second = out.indexOf("(", first + 1);
    const close = scanBalanced(out, second);
    if (close === second) return out;
    out = out.slice(0, close) + out.slice(close + 1);
    out = out.slice(0, second) + out.slice(second + 1);
  }
}

/** PostgreSQL array subscripts read the compatibility aggregate's JSON array. */
function replaceArraySubscripts(sql: string) {
  const closeToOpen = new Map<number, number>();
  const stack: number[] = [];
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i]!;
    if (c === "'" || c === '"' || c === "`") {
      i = scanQuoted(sql, i) - 1;
      continue;
    }
    if (c === "(") stack.push(i);
    else if (c === ")") {
      const open = stack.pop();
      if (open !== undefined) closeToOpen.set(i, open);
    }
  }
  let out = "";
  let last = 0;
  const pattern = /\[\s*(\d+)\s*\]/g;
  for (;;) {
    const match = pattern.exec(sql);
    if (!match) break;
    let close = match.index - 1;
    while (close >= 0 && /\s/.test(sql[close]!)) close--;
    const open = closeToOpen.get(close);
    if (open === undefined) continue;
    const inner = sql.slice(open, close + 1);
    if (!/^\(\s*(?:pg_)?array_agg\b/i.test(inner) && !/^\(\s*pg_array_agg_ordered\b/i.test(inner)) continue;
    out += sql.slice(last, open);
    out += `json_extract(${inner}, '$[${Number(match[1]) - 1}]')`;
    last = match.index + match[0].length;
  }
  return out + sql.slice(last);
}

/** SQLite compound SELECTs take bare branches; PostgreSQL also accepts each branch in parentheses. */
function unwrapSelectBranches(sql: string) {
  const withCte = /^\s*with\b/i.test(sql);
  let out = "";
  let i = 0;
  while (i < sql.length) {
    const c = sql[i]!;
    if (c === "'" || c === '"' || c === "`") {
      const end = scanQuoted(sql, i);
      out += sql.slice(i, end);
      i = end;
      continue;
    }
    if (c === "(" && /^\(\s*select\b/i.test(sql.slice(i))) {
      const before = out.replace(/\s+$/, "");
      const setBranch = /\b(?:union(?:\s+all)?|except|intersect)$/i.test(before);
      const cteMain = withCte && before.endsWith(")") && !out.slice(0, before.length).toLowerCase().includes(" union ");
      if (setBranch || cteMain) {
        const end = scanBalanced(sql, i);
        if (end !== i) {
          out += `select * from (${sql.slice(i + 1, end - 1)})`;
          i = end;
          continue;
        }
      }
    }
    out += c;
    i++;
  }
  return out;
}

/** PostgreSQL's E'...' strings decode backslash escapes; SQLite strings do not. */
function replaceEscapeStrings(sql: string) {
  let out = "";
  let i = 0;
  while (i < sql.length) {
    const c = sql[i]!;
    if (c === "'" || c === '"' || c === "`") {
      const end = scanQuoted(sql, i);
      out += sql.slice(i, end);
      i = end;
      continue;
    }
    if ((c === "E" || c === "e") && sql[i + 1] === "'" && !/[\w]/.test(sql[i - 1] ?? " ")) {
      let pos = i + 2;
      let decoded = "";
      let closed = false;
      while (pos < sql.length) {
        const ch = sql[pos]!;
        if (ch === "'") {
          if (sql[pos + 1] === "'") {
            decoded += "'";
            pos += 2;
            continue;
          }
          pos += 1;
          closed = true;
          break;
        }
        if (ch !== "\\") {
          decoded += ch;
          pos += 1;
          continue;
        }
        const escaped = sql[pos + 1];
        if (escaped === undefined) {
          decoded += "\\";
          pos += 1;
          continue;
        }
        const simple: Record<string, string> = {
          n: "\n",
          r: "\r",
          t: "\t",
          b: "\b",
          f: "\f",
          "\\": "\\",
          "'": "'",
          '"': '"',
        };
        if (simple[escaped] !== undefined) {
          decoded += simple[escaped];
          pos += 2;
          continue;
        }
        decoded += escaped;
        pos += 2;
      }
      if (!closed) return sql;
      out += `'${decoded.replaceAll("'", "''")}'`;
      i = pos;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

/** PostgreSQL accepts a WITH query whose main SELECT is wrapped in parentheses; SQLite does not. */
function unwrapParenthesizedCteSelect(sql: string) {
  if (!/^\s*with\b/i.test(sql)) return sql;
  let pos = skipSpace(sql, sql.match(/^\s*with\b/i)![0].length);
  if (/^recursive\b/i.test(sql.slice(pos)))
    pos = skipSpace(sql, pos + sql.slice(pos).match(/^recursive\b/i)![0].length);
  for (;;) {
    const name = /^(?:"[^"]+"|[a-z_]\w*)/i.exec(sql.slice(pos));
    if (!name) return sql;
    pos = skipSpace(sql, pos + name[0].length);
    if (sql[pos] === "(") {
      const endColumns = scanBalanced(sql, pos);
      if (endColumns === pos) return sql;
      pos = skipSpace(sql, endColumns);
    }
    if (!/^as\b/i.test(sql.slice(pos))) return sql;
    pos = skipSpace(sql, pos + 2);
    const materialized = /^(?:not\s+)?materialized\b/i.exec(sql.slice(pos));
    if (materialized) pos = skipSpace(sql, pos + materialized[0].length);
    if (sql[pos] !== "(") return sql;
    const endCte = scanBalanced(sql, pos);
    if (endCte === pos) return sql;
    pos = skipSpace(sql, endCte);
    if (sql[pos] !== ",") break;
    pos = skipSpace(sql, pos + 1);
  }
  if (sql[pos] !== "(" || !/^\(\s*select\b/i.test(sql.slice(pos))) return sql;
  const endMain = scanBalanced(sql, pos);
  if (endMain === pos || sql.slice(endMain).trim() !== "") return sql;
  return sql.slice(0, pos) + sql.slice(pos + 1, endMain - 1);
}

/** ISO timestamp literals type themselves in PostgreSQL; SQLite would keep them as TEXT unless converted. */
function replaceIsoTimestampLiterals(sql: string) {
  return sql.replace(/'((?:19|20)\d\d-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d))'/g, "pg_timestamp('$1')");
}

export function translatePostgresSql(input: string) {
  distinctOnMoved = 0;
  let sql = stripSqlComments(input);
  // Drizzle's plain multi-row INSERTs are already SQLite SQL. Scanning a 10k-row
  // statement through every PostgreSQL rewrite costs seconds without changing it.
  if (
    /^\s*insert\s+into\s+(?:"[^"]+"|[a-z_]\w*)\s*\(/i.test(sql) &&
    !/::|\dT\d\d:|\b(?:on\s+conflict|any|all|unnest|lateral|now|clock_timestamp|current_timestamp|array_agg|jsonb?_agg|generate_series)\b|\b(?:->>|->|#>>|#>|@>|<@|&&|\?\||\?&|\boperator\()/i.test(
      sql,
    )
  )
    return sql;
  const grouped = rewriteGroupingSets(sql);
  sql = grouped.sql;
  sql = sql.replace(/\binformation_schema\.columns\b/gi, '"information_schema_columns"');
  sql = sql.replace(/\binformation_schema\.tables\b/gi, '"information_schema_tables"');
  sql = rewriteDistinctOn(sql);
  sql = replaceArrayConstructors(sql);
  sql = replaceUuidBitClock(sql);
  sql = sql.replace(/\b(true|false)::jsonb/gi, "'$1'");
  sql = quoteJsonBooleanArguments(sql);
  sql = stripCasts(replaceUuidCasts(replaceDateCasts(preserveNumericCasts(sql))));
  sql = replaceIntervals(sql);
  sql = replaceNamedMakeInterval(sql);
  sql = replaceExtract(sql);
  sql = replacePosition(sql);
  sql = replaceSubstring(sql);
  sql = replaceGenerateSeries(sql);
  sql = replaceAtTimeZone(sql);
  sql = replaceDateSubtraction(sql);
  sql = replaceAnyAll(sql);
  sql = replaceJsonbEach(sql);
  sql = replaceJsonArrayElements(sql);
  sql = quoteJsonBooleanArguments(sql);
  sql = replaceJsonObjectKeys(sql);
  sql = replaceValuesColumnAliases(sql);
  sql = replaceArrayConstructorQueries(sql);
  sql = replaceProjectedUnnest(sql);
  sql = replaceUnnest(sql);
  sql = replaceJsonToRecordset(sql);
  sql = replaceArraySubscripts(sql);
  sql = replaceAggregateOrder(sql);
  sql = replacePercentileCont(sql);
  sql = replacePostgresStringFunctions(sql);
  sql = replaceLocking(sql);
  sql = replaceExistsDoubleParens(sql);
  sql = rewriteUpdateAliases(sql);
  sql = rewriteDeleteAliases(sql);
  sql = rewriteInsertSelectUpsert(sql);
  sql = rewriteConflictTargets(sql);

  // JSON and array infix operators. The order matters: longer operators first.
  sql = replaceInfix(sql, "#>", (left, right) => `pg_json_path(${left}, ${right})`);
  sql = replaceInfix(sql, "#>>", (left, right) => `pg_json_path_text(${left}, ${right})`);
  sql = replaceInfix(sql, "->", (left, right) => `pg_json_get(${left}, ${right})`);
  sql = replaceInfix(sql, "->>", (left, right) => `pg_json_text(${left}, ${right})`);
  sql = replaceInfix(sql, "@@", (left, right) => `pg_ts_match(${left}, ${right})`);
  sql = replaceInfix(sql, "@>", (left, right) => `pg_json_or_array_contains(${left}, ${right})`);
  sql = replaceInfix(sql, "<@", (left, right) => `pg_json_or_array_contains(${right}, ${left})`);
  sql = replaceInfix(sql, "<=>", (left, right) => `pg_vector_cosine_distance(${left}, ${right})`);
  sql = replaceInfix(sql, "<->", (left, right) => `pg_vector_distance(${left}, ${right})`);
  // PostgreSQL's empty array literal is '{}' while SQLite arrays here are JSON ('[]'). Keep a genuine empty-object
  // or text comparison intact and add the array form as another possible match.
  sql = sql.replace(/((?:"[\w]+"|[\w]+)(?:\.(?:"[\w]+"|[\w]+))?)\s*=\s*'\{\}'/g, "($1 = '{}' or $1 = '[]')");
  sql = sql.replace(/'\{\}'\s*=\s*((?:"[\w]+"|[\w]+)(?:\.(?:"[\w]+"|[\w]+))?)/g, "('{}' = $1 or '[]' = $1)");
  sql = replaceInfix(sql, "&&", (left, right) => `pg_array_overlap(${left}, ${right})`);
  sql = replaceInfix(sql, "||", (left, right) => `pg_concat_or_json(${left}, ${right})`);
  sql = replaceInfix(sql, "#-", (left, right) => `pg_json_remove_path(${left}, ${right})`);
  sql = replaceInfix(sql, "/", (left, right) => `pg_div(${left}, ${right})`);
  sql = replaceInfix(sql, "-", (left, right) => {
    const text = right.trim();
    const quotedString = /^'[^']*'$/.test(text) && !/^'\d+(?:\.\d+)?'$/.test(text);
    // Drizzle parameters lose their PostgreSQL `::text` cast with the other casts. The JSON uses in the app all
    // subtract a string id from a JSON value produced by a JSON operator/function; arithmetic on numbers never does.
    const jsonLeft = /pg_json/.test(left);
    const jsonColumn = /sidebar_items/i.test(left);
    return quotedString || /^0(?:\.0+)?$/.test(text) || (text === "?" && (jsonLeft || jsonColumn))
      ? `pg_json_remove(${left}, ${right})`
      : null;
  });
  sql = replaceInfix(sql, "?|", (left, right) => `pg_json_any_key(${left}, ${right})`, true);
  sql = replaceInfix(sql, "?&", (left, right) => `pg_json_all_keys(${left}, ${right})`, true);
  sql = replaceInfix(sql, "?", (left, right) => `pg_json_key(${left}, ${right})`, true);

  // PostgreSQL regular-expression operators.
  sql = replaceInfix(sql, "!~*", (left, right) => `not pg_regex_match(${left}, ${right}, 'i')`);
  sql = replaceInfix(sql, "ilike", (left, right) => `pg_ilike(${left}, ${right})`, true);
  sql = replaceInfix(sql, "!~", (left, right) => `not pg_regex_match(${left}, ${right}, '')`);
  sql = replaceInfix(sql, "~*", (left, right) => `pg_regex_match(${left}, ${right}, 'i')`);
  sql = replaceInfix(sql, "~", (left, right) => `pg_regex_match(${left}, ${right}, '')`);

  sql = quoteJsonObjectAggBooleans(sql);

  // PostgreSQL spellings that SQLite does not know. Parameters stay in their original order.
  sql = sql.replace(/\bnow\s*\(\s*\)/gi, "pg_now()");
  sql = sql.replace(/\bdefault\s+pg_now\(\)/gi, "default (pg_now())");
  sql = sql.replace(/\bdefault\s+gen_random_uuid\(\)/gi, "default (gen_random_uuid())");
  sql = sql.replace(
    /(create\s+(?:unique\s+)?index\s+(?:if\s+not\s+exists\s+)?(?:"[^"]+"|\w+)\s+on\s+(?:"[^"]+"|\w+))\s+using\s+\w+\s*\(/gi,
    "$1 (",
  );
  sql = sql.replace(/\bclock_timestamp\s*\(\s*\)/gi, "pg_now_monotonic()");
  sql = sql.replace(/\bstatement_timestamp\s*\(\s*\)/gi, "pg_now_monotonic()");
  sql = sql.replace(/\bcurrent_timestamp\b/gi, "pg_now()");
  sql = sql.replace(/\bcurrent_date\b/gi, "pg_current_date()");
  sql = sql.replace(/\bjsonb_agg\s*\(/gi, "pg_json_agg(");
  sql = sql.replace(/\bjson_agg\s*\(/gi, "pg_json_agg(");
  sql = sql.replace(/\barray_agg\s*\(/gi, "pg_array_agg(");
  sql = sql.replace(/\bbool_or\s*\(/gi, "max(");
  sql = sql.replace(/\bbool_and\s*\(/gi, "min(");
  sql = sql.replace(/\bis\s+distinct\s+from\b/gi, "is not");
  sql = sql.replace(/\bis\s+not\s+distinct\s+from\b/gi, "is");
  sql = sql.replace(/\bdistinct\s+on\s*\(([^)]*)\)/gi, "distinct");
  sql = sql.replace(/\s+collate\s+(?:"C"|\bC\b)/gi, "");
  sql = sql.replace(/\bin\s+\?/gi, "in (select value from json_each(?))");
  sql = sql.replace(/\bstring_agg\s*\(/gi, "group_concat(");
  sql = sql.replace(/\bbool_or\s*\(/gi, "max(");
  sql = sql.replace(/\bis\s+not\s+distinct\s+from\b/gi, "is");
  sql = sql.replace(/\bis\s+distinct\s+from\b/gi, "is not");
  sql = sql.replace(/\blateral\s+/gi, "");
  sql = rewriteDeleteUsing(sql);
  sql = replaceEscapeStrings(sql);
  sql = replaceIsoTimestampLiterals(sql);
  sql = unwrapParenthesizedCteSelect(sql);
  sql = unwrapSelectBranches(sql);
  sql = unwrapWholeParenthesizedSelect(sql);
  if (/^\s*set\s+(?:local\s+)?[\w.]+\s*(?:=|to)/i.test(sql)) return "select 1";
  if (/^\s*create\s+(?:or\s+replace\s+)?function\b/i.test(sql)) return "select 1";
  if (/^\s*create\s+trigger\b[\s\S]*\bexecute\s+function\b/i.test(sql)) return "select 1";
  if (/^\s*alter\s+table\b[\s\S]*\bdrop\s+constraint\s+if\s+exists\b/i.test(sql)) return "select 1";
  const show = /^\s*show\s+([\w.]+)\s*$/i.exec(sql);
  if (show?.[1]) return `select current_setting('${show[1].replace(/'/g, "''")}') as "${show[1]}"`;
  sql = sql.replace(/\bcreate\s+(unique\s+)?index\s+concurrently\b/gi, (match) =>
    match.replace(/\s+concurrently\b/i, ""),
  );
  sql = sql.replace(/\badd\s+column\s+if\s+not\s+exists\b/gi, "add column");
  sql = sql.replace(
    /\bdrop\s+trigger\s+(?:if\s+exists\s+)?("?[a-z_]\w*"?)\s+on\s+(?:"?[a-z_]\w*"?)/gi,
    "drop trigger if exists $1",
  );
  if (distinctOnMoved > 0) distinctOnRotations.set(sql, distinctOnMoved);
  if (grouped.repeat > 1) parameterRepeats.set(sql, grouped.repeat);
  return sql;
}
