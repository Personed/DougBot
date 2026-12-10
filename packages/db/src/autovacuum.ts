import { sql } from "drizzle-orm";
import { type Database, rowsOf } from "./client";

/**
 * What autovacuum would do now to each table (`relation_needs_vacanalyze` in Postgres's autovacuum.c), with each
 * table's own settings before the server's (a TOAST table without settings of its own takes its table's):
 *
 * - vacuum: its dead rows past `autovacuum_vacuum_threshold` plus `autovacuum_vacuum_scale_factor` times its rows (at
 *   most `autovacuum_vacuum_max_threshold`), or rows inserted since its last vacuum past
 *   `autovacuum_vacuum_insert_threshold` plus `autovacuum_vacuum_insert_scale_factor` times its rows not yet frozen;
 *   and, whatever its settings, a table whose oldest transaction or multixact is older than
 *   `autovacuum_freeze_max_age` or `autovacuum_multixact_freeze_max_age` (the table's own only lower them);
 * - analyze: rows inserted, updated or deleted since its last analyze past `autovacuum_analyze_threshold` plus
 *   `autovacuum_analyze_scale_factor` times its rows; never a TOAST table, nor `pg_statistic`.
 *
 * A table never vacuumed nor analyzed counts no rows. Tables, materialized views and TOAST tables, the system's
 * included, as autovacuum: never a temporary table, nor a partitioned table itself (its partitions are). While
 * autovacuum is off, or off for the table, only what its age forces. Regular tables first, then TOAST tables.
 */
const DUE = sql`select format('%I.%I', n.nspname, c.relname) as name, d.vacuum, d.analyze
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  left join pg_class m on c.relkind = 't' and m.reltoastrelid = c.oid
  cross join lateral (
    select
      max(o.option_value) filter (where o.option_name = 'autovacuum_enabled')::boolean as enabled,
      max(o.option_value) filter (where o.option_name = 'autovacuum_vacuum_threshold')::float8 as vacuum_base,
      max(o.option_value) filter (where o.option_name = 'autovacuum_vacuum_scale_factor')::float8 as vacuum_scale,
      max(o.option_value) filter (where o.option_name = 'autovacuum_vacuum_max_threshold')::float8 as vacuum_max,
      max(o.option_value) filter (where o.option_name = 'autovacuum_vacuum_insert_threshold')::float8 as insert_base,
      max(o.option_value) filter (where o.option_name = 'autovacuum_vacuum_insert_scale_factor')::float8 as insert_scale,
      max(o.option_value) filter (where o.option_name = 'autovacuum_analyze_threshold')::float8 as analyze_base,
      max(o.option_value) filter (where o.option_name = 'autovacuum_analyze_scale_factor')::float8 as analyze_scale,
      max(o.option_value) filter (where o.option_name = 'autovacuum_freeze_max_age')::float8 as freeze_max_age,
      max(o.option_value) filter (where o.option_name = 'autovacuum_multixact_freeze_max_age')::float8 as multixact_max_age
    from pg_options_to_table(coalesce(c.reloptions, m.reloptions)) o
  ) r
  cross join lateral (
    select
      coalesce(r.vacuum_base, current_setting('autovacuum_vacuum_threshold')::float8) as vacuum_base,
      coalesce(r.vacuum_scale, current_setting('autovacuum_vacuum_scale_factor')::float8) as vacuum_scale,
      coalesce(r.vacuum_max, current_setting('autovacuum_vacuum_max_threshold')::float8) as vacuum_max,
      coalesce(r.insert_base, current_setting('autovacuum_vacuum_insert_threshold')::float8) as insert_base,
      coalesce(r.insert_scale, current_setting('autovacuum_vacuum_insert_scale_factor')::float8) as insert_scale,
      coalesce(r.analyze_base, current_setting('autovacuum_analyze_threshold')::float8) as analyze_base,
      coalesce(r.analyze_scale, current_setting('autovacuum_analyze_scale_factor')::float8) as analyze_scale,
      greatest(c.reltuples, 0) as tuples,
      case when c.relpages > 0 and c.relallfrozen > 0
        then 1 - least(c.relallfrozen, c.relpages)::float8 / c.relpages else 1 end as unfrozen,
      (c.relfrozenxid::text::bigint >= 3 and age(c.relfrozenxid) > least(
        coalesce(r.freeze_max_age, current_setting('autovacuum_freeze_max_age')::float8),
        current_setting('autovacuum_freeze_max_age')::float8))
      or (c.relminmxid::text::bigint <> 0 and mxid_age(c.relminmxid) > least(
        coalesce(r.multixact_max_age, current_setting('autovacuum_multixact_freeze_max_age')::float8),
        current_setting('autovacuum_multixact_freeze_max_age')::float8)) as forced,
      coalesce(r.enabled, true) and current_setting('autovacuum')::boolean as automatic
  ) s
  cross join lateral (
    select
      s.forced or (s.automatic and (
        pg_stat_get_dead_tuples(c.oid) > case when s.vacuum_max >= 0
          then least(s.vacuum_base + s.vacuum_scale * s.tuples, s.vacuum_max)
          else s.vacuum_base + s.vacuum_scale * s.tuples end
        or (s.insert_base >= 0
          and pg_stat_get_ins_since_vacuum(c.oid) > s.insert_base + s.insert_scale * s.tuples * s.unfrozen)
      )) as vacuum,
      c.relkind <> 't' and c.oid <> 'pg_catalog.pg_statistic'::regclass
        and (s.automatic or (s.forced and current_setting('autovacuum')::boolean))
        and pg_stat_get_mod_since_analyze(c.oid) > s.analyze_base + s.analyze_scale * s.tuples as analyze
  ) d
  where c.relkind in ('r', 'm', 't') and c.relpersistence <> 't' and (d.vacuum or d.analyze)
  order by c.relkind = 't', c.oid`;

/**
 * The statistics target of the built-in database's tables whose analyze would hold the event loop longest
 * (docs/adr/doug-0144-built-in-database-analyzes-its-tables.md, §4): `ANALYZE` reads a sample of 300 times the
 * largest target among a table's columns and its indexes' expressions, and computes every column's statistics from
 * it. At Postgres's default of 100, a busy conversation's partition of 20,000 messages was read whole and held the
 * loop 55 to 67 ms; at 10 (Postgres's own default before 8.4), a sample of 3,000 rows, 8 to 10 ms. Every column keeps
 * its statistics, from the smaller sample, and the plans of the server's statements keep their shape; the sample counts
 * fewer conversations in a partition, so two reads of a conversation's latest messages are planned on each call (their
 * generic plan looks costlier), about 0.1 s of a busy minute. Each table's partitions are included, whatever their
 * depth.
 */
export const STATISTICS_TARGETS: Readonly<Record<string, number>> = { "public.messages": 10 };

/**
 * The statements that give each table of `targets` its target where a column has another: the table's columns and
 * each partition's, and their indexes' expression columns (an index's other columns have none of their own). A
 * partition made since the last round gets it at the next one, before rows reach it (they are made months ahead,
 * docs/adr/0009). Nothing when every column already has it, so the round leaves the built-in database's kept
 * statements as they are (a change to a table closes them, `StatementCachePGlite`). A table that doesn't exist is
 * skipped. Each table's relations are looked up by their ids (`= any`), so only their own catalog rows are read
 * (under half a millisecond a round), never every column of the catalog.
 */
function retargets(targets: Readonly<Record<string, number>>) {
  const wanted = sql.join(
    Object.entries(targets).map(([name, target]) => sql`(${name}::text, ${target}::int)`),
    sql`, `,
  );
  return sql`with wanted (name, target) as (values ${wanted}),
  tree as (
    select w.target, array(
      select relid from pg_partition_tree(to_regclass(w.name))
      union select to_regclass(w.name) where to_regclass(w.name) is not null
    ) as oids
    from wanted w
  ),
  columns as (
    select a.attrelid as oid, false as of_index, a.attnum, a.attname, t.target
    from tree t join pg_attribute a on a.attrelid = any(t.oids)
    where a.attnum > 0 and not a.attisdropped and a.attstattarget is distinct from t.target
    union all
    select a.attrelid, true, a.attnum, a.attname, t.target
    from tree t
    join pg_index i on i.indrelid = any(t.oids)
    join pg_attribute a on a.attrelid = i.indexrelid
    where a.attnum > 0 and i.indkey[a.attnum - 1] = 0 and a.attstattarget is distinct from t.target
  )
  select format('%I.%I', n.nspname, c.relname) as name,
    case when k.of_index
      then format('alter index %I.%I %s', n.nspname, c.relname,
        string_agg(format('alter column %s set statistics %s', k.attnum, k.target), ', ' order by k.attnum))
      else format('alter table only %I.%I %s', n.nspname, c.relname,
        string_agg(format('alter column %I set statistics %s', k.attname, k.target), ', ' order by k.attnum))
    end as statement
  from columns k
  join pg_class c on c.oid = k.oid
  join pg_namespace n on n.oid = c.relnamespace
  group by k.oid, k.of_index, n.nspname, c.relname
  order by k.of_index, k.oid`;
}

/** What one round did, by table name (`schema.table`, quoted where it needs it). */
export interface AutovacuumRound {
  /** Tables and indexes whose columns got their statistics target (`STATISTICS_TARGETS`). */
  retargeted: string[];
  vacuumed: string[];
  analyzed: string[];
}

/**
 * Autovacuum for the built-in database (docs/adr/doug-0144-built-in-database-analyzes-its-tables.md,
 * docs/adr/doug-0145-built-in-database-vacuums-its-tables.md): PGlite runs Postgres alone in the server's process, where
 * no autovacuum worker ever starts, so without this none of its tables would ever be analyzed (the planner would plan a
 * 20,000-message conversation as an empty table) nor vacuumed (every row an update or a delete left behind would stay in
 * its table's indexes, read again by every scan). Each table autovacuum would vacuum or analyze now is, a statement for
 * each (a table due for both is vacuumed, then analyzed in a second one), so the server's other queries take their
 * turns between them, as autovacuum runs them: a table's vacuum leaves its TOAST table to that table's own turn and the
 * database's oldest transaction is updated once, after the round. Postgres counts a table's changes about a second
 * after they are made. A table dropped since it was listed is skipped. First, the tables of `targets` get their
 * statistics target where they lack it, so their analyze reads its smaller sample from the first round on.
 */
export async function autovacuum(
  db: Database,
  targets: Readonly<Record<string, number>> = STATISTICS_TARGETS,
): Promise<AutovacuumRound> {
  const round: AutovacuumRound = { retargeted: [], vacuumed: [], analyzed: [] };
  if ((db as any).__dougbotSqlite) return round;
  const retarget =
    Object.keys(targets).length > 0
      ? rowsOf<{ name: string; statement: string }>(await db.execute(retargets(targets)))
      : [];
  for (const { name, statement } of retarget) {
    try {
      // From the catalog, quoted by `format`.
      await db.execute(sql.raw(statement));
      round.retargeted.push(name);
    } catch (error) {
      if (!undefinedTable(error)) throw error;
    }
  }
  const due = rowsOf<{ name: string; vacuum: boolean; analyze: boolean }>(await db.execute(DUE));
  for (const { name, vacuum, analyze } of due) {
    try {
      // From the catalog, quoted by `format('%I.%I')`.
      if (vacuum) {
        await db.execute(sql.raw(`vacuum (process_toast false, skip_database_stats) ${name}`));
        round.vacuumed.push(name);
      }
      // After its vacuum, in a statement of its own: the server's other queries take a turn between the two.
      if (analyze) {
        await db.execute(sql.raw(`analyze ${name}`));
        round.analyzed.push(name);
      }
    } catch (error) {
      if (!undefinedTable(error)) throw error;
    }
  }
  if (round.vacuumed.length > 0) await db.execute(sql.raw("vacuum (only_database_stats)"));
  return round;
}

function undefinedTable(error: unknown): boolean {
  const code = (error as { code?: unknown; cause?: { code?: unknown } } | null)?.code;
  const cause = (error as { cause?: { code?: unknown } } | null)?.cause?.code;
  return code === "42P01" || cause === "42P01";
}
