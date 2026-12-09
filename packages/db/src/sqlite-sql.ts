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
  for (let guard = 0; guard < 1000; guard++) {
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
    if (!left || !right) return out.replaceAll("\uE100", "");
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
function rewriteDistinctOn(input: string) {
  const match = /select\s+distinct\s+on\s*\(/i.exec(input);
  if (!match || input.slice(0, match.index).trim() !== "") return input;
  const open = input.indexOf("(", match.index + match[0].length - 1);
  const close = scanBalanced(input, open);
  if (close <= open) return input;
  const keys = input.slice(open + 1, close - 1).trim();
  const fromAt = findTopLevelKeyword(input, "from", close);
  const orderAt = fromAt >= 0 ? findTopLevelKeyword(input, "order by", fromAt) : -1;
  if (fromAt < 0 || orderAt < 0) return input;
  const limitAt = findTopLevelKeyword(input, "limit", orderAt);
  const endOrder = limitAt >= 0 ? limitAt : input.length;
  const selection = input.slice(close, fromAt).trim();
  const fromWhere = input.slice(fromAt, orderAt).trim();
  const order = input.slice(orderAt + "order by".length, endOrder).trim();
  const trailing = limitAt >= 0 ? input.slice(limitAt) : "";
  return `${input.slice(0, match.index)}select * from (select ${selection}, row_number() over (partition by ${keys} order by ${order}) as __dougbot_distinct_on_rn ${fromWhere}) __dougbot_distinct_on where __dougbot_distinct_on_rn = 1 ${trailing}`;
}

function replaceArrayConstructors(sql: string) {
  let out = sql;
  for (let guard = 0; guard < 500; guard++) {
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

function stripCasts(sql: string) {
  let out = sql;
  out = out.replace(/\?::(?:timestamptz|timestamp(?:\s+with\s+time\s+zone)?)/gi, "pg_timestamp(?)");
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

function replaceExtract(sql: string) {
  let out = sql;
  for (let guard = 0; guard < 500; guard++) {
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
  for (let guard = 0; guard < 500; guard++) {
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
  for (let guard = 0; guard < 1000; guard++) {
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
  for (let guard = 0; guard < 500; guard++) {
    const match = pattern.exec(out);
    if (!match) return out;
    const open = out.indexOf("(", match.index);
    const close = scanBalanced(out, open);
    const expr = out.slice(open + 1, close - 1);
    let pos = skipSpace(out, close);
    let alias = "";
    let column = "value";
    const asMatch = /^(?:as\s+)?([A-Za-z_]\w*)/i.exec(out.slice(pos));
    if (asMatch && !/^(where|on|group|order|limit|union|returning)\b/i.test(out.slice(pos))) {
      alias = asMatch[1]!;
      pos += asMatch[0].length;
      const afterAlias = skipSpace(out, pos);
      if (out[afterAlias] === "(") {
        const colsEnd = scanBalanced(out, afterAlias);
        column = splitTopLevel(out.slice(afterAlias + 1, colsEnd - 1))[0] ?? "value";
        pos = colsEnd;
      }
    }
    let before = out.slice(0, match.index);
    let after = out.slice(pos);
    const escapedAlias = alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (alias && column !== "value") {
      const escapedColumn = column.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const reference = new RegExp(`\\b${escapedAlias}\\s*\\.\\s*${escapedColumn}\\b`, "gi");
      before = before.replace(reference, `${alias}.value`);
      after = after.replace(reference, `${alias}.value`);
    } else if (alias) {
      const reference = new RegExp(`\\b${escapedAlias}\\b(?!\\s*\\.)(?=\\s*-)`, "gi");
      before = before.replace(reference, `${alias}.value`);
      after = after.replace(reference, `${alias}.value`);
    }
    out = `${before}json_each(pg_array_json(${expr}))${alias ? ` as ${alias}` : ""}${after}`;
  }
  return out;
}

function replaceUnnest(sql: string) {
  let out = sql;
  for (let guard = 0; guard < 500; guard++) {
    const match = /\bunnest\s*\(/i.exec(out);
    if (!match) return out;
    const open = out.indexOf("(", match.index);
    const close = scanBalanced(out, open);
    const args = splitTopLevel(out.slice(open + 1, close - 1));
    if (args.length !== 1) return out;
    let pos = skipSpace(out, close);
    let alias = "";
    let column = "value";
    const asMatch = /^(?:as\s+)?([A-Za-z_]\w*)/i.exec(out.slice(pos));
    if (asMatch) {
      alias = asMatch[1]!;
      pos += asMatch[0].length;
      const afterAlias = skipSpace(out, pos);
      if (out[afterAlias] === "(") {
        const colsEnd = scanBalanced(out, afterAlias);
        column = splitTopLevel(out.slice(afterAlias + 1, colsEnd - 1))[0] ?? "value";
        pos = colsEnd;
      }
    }
    const expr = args[0];
    let before = out.slice(0, match.index);
    let after = out.slice(pos);
    const escapedAlias = alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (alias && column !== "value") {
      const escapedColumn = column.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const reference = new RegExp(`\\b${escapedAlias}\\s*\\.\\s*${escapedColumn}\\b`, "gi");
      before = before.replace(reference, `${alias}.value`);
      after = after.replace(reference, `${alias}.value`);
    } else if (alias) {
      const reference = new RegExp(`\\b${escapedAlias}\\b(?!\\s*\\.)(?=\\s*-)`, "gi");
      before = before.replace(reference, `${alias}.value`);
      after = after.replace(reference, `${alias}.value`);
    }
    out = `${before}json_each(pg_array_json(${expr}))${alias ? ` as ${alias}` : ""}${after}`;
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
  const alias = new RegExp(`\\b${targetAlias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\.`, "gi");
  rest = rest.replace(alias, `${target}.`);
  returning = returning.replace(alias, `${target}.`);
  return `${sql.slice(0, match.index)}delete from ${target} where exists (select 1 from ${source} ${sourceAlias} where ${rest}) ${returning}`;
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

export function translatePostgresSql(input: string) {
  let sql = stripSqlComments(input);
  sql = rewriteDistinctOn(sql);
  sql = replaceArrayConstructors(sql);
  sql = stripCasts(sql);
  sql = replaceIntervals(sql);
  sql = replaceNamedMakeInterval(sql);
  sql = replaceExtract(sql);
  sql = replaceAtTimeZone(sql);
  sql = replaceAnyAll(sql);
  sql = sql.replace(/\bjsonb_each\s*\(/gi, "json_each(");
  sql = replaceJsonArrayElements(sql);
  sql = replaceUnnest(sql);
  sql = replaceLocking(sql);
  sql = rewriteUpdateAliases(sql);
  sql = rewriteInsertSelectUpsert(sql);

  // PostgreSQL regular-expression operators.
  sql = replaceInfix(sql, "!~*", (left, right) => `not pg_regex_match(${left}, ${right}, 'i')`);
  sql = replaceInfix(sql, "!~", (left, right) => `not pg_regex_match(${left}, ${right}, '')`);
  sql = replaceInfix(sql, "~*", (left, right) => `pg_regex_match(${left}, ${right}, 'i')`);
  sql = replaceInfix(sql, "~", (left, right) => `pg_regex_match(${left}, ${right}, '')`);

  // JSON and array infix operators. The order matters: longer operators first.
  sql = replaceInfix(sql, "#>", (left, right) => `pg_json_path(${left}, ${right})`);
  sql = replaceInfix(sql, "#>>", (left, right) => `pg_json_path_text(${left}, ${right})`);
  sql = replaceInfix(sql, "->", (left, right) => `pg_json_get(${left}, ${right})`);
  sql = replaceInfix(sql, "->>", (left, right) => `pg_json_text(${left}, ${right})`);
  sql = replaceInfix(sql, "@>", (left, right) => `pg_json_or_array_contains(${left}, ${right})`);
  sql = replaceInfix(sql, "<@", (left, right) => `pg_json_or_array_contains(${right}, ${left})`);
  sql = replaceInfix(sql, "&&", (left, right) => `pg_array_overlap(${left}, ${right})`);
  sql = replaceInfix(sql, "-", (left, right) =>
    /^'[^']*'$/.test(right.trim()) && !/^'\d+(?:\.\d+)?'$/.test(right.trim())
      ? `pg_json_remove(${left}, ${right})`
      : null,
  );
  sql = replaceInfix(sql, "?|", (left, right) => `pg_json_any_key(${left}, ${right})`, true);
  sql = replaceInfix(sql, "?&", (left, right) => `pg_json_all_keys(${left}, ${right})`, true);
  sql = replaceInfix(sql, "?", (left, right) => `pg_json_key(${left}, ${right})`, true);

  // PostgreSQL spellings that SQLite does not know. Parameters stay in their original order.
  sql = sql.replace(/\bnow\s*\(\s*\)/gi, "pg_now()");
  sql = sql.replace(/\bclock_timestamp\s*\(\s*\)/gi, "pg_now()");
  sql = sql.replace(/\bstatement_timestamp\s*\(\s*\)/gi, "pg_now()");
  sql = sql.replace(/\bcurrent_timestamp\b/gi, "pg_now()");
  sql = sql.replace(/\bcurrent_date\b/gi, "pg_current_date()");
  sql = sql.replace(/\bjsonb_agg\s*\(/gi, "pg_json_agg(");
  sql = sql.replace(/\bjson_agg\s*\(/gi, "pg_json_agg(");
  sql = sql.replace(/\barray_agg\s*\(/gi, "pg_array_agg(");
  sql = sql.replace(/\bjsonb_object_agg\s*\(/gi, "json_group_object(");
  sql = sql.replace(/\bbool_or\s*\(/gi, "max(");
  sql = sql.replace(/\bbool_and\s*\(/gi, "min(");
  sql = sql.replace(/\bis\s+distinct\s+from\b/gi, "is not");
  sql = sql.replace(/\bis\s+not\s+distinct\s+from\b/gi, "is");
  sql = sql.replace(/\bdistinct\s+on\s*\(([^)]*)\)/gi, "distinct");
  sql = sql.replace(/\bilike\b/gi, "like");
  sql = sql.replace(/\bstring_agg\s*\(/gi, "group_concat(");
  sql = sql.replace(/\bbool_or\s*\(/gi, "max(");
  sql = sql.replace(/\bis\s+not\s+distinct\s+from\b/gi, "is");
  sql = sql.replace(/\bis\s+distinct\s+from\b/gi, "is not");
  sql = sql.replace(/\blateral\s+/gi, "");
  sql = rewriteDeleteUsing(sql);
  sql = sql.replace(/\bE'/g, "'");
  return sql;
}
