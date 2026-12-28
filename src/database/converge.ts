import type { QueryRunner } from 'typeorm'

/**
 * Brings the current schema to a target schema, keeping the data: "upsert" for DDL.
 *
 * The target is built from plain CREATE SQL in a shadow schema, read back from the catalog, and the
 * current schema is altered until it matches it:
 * - missing enums, enum values, tables, columns, constraints and indexes are created;
 * - existing columns get the target type (with a data conversion), default, NOT NULL and identity;
 * - constraints and indexes that differ from the target are replaced; equal ones are only renamed;
 * - columns and tables the target does not have are kept, never dropped: their NOT NULL is lifted so
 *   they cannot block inserts, and they are reported for a later cleanup.
 * At the end the result is compared with the target again and any difference throws (rolling back).
 */

export type DataStep = {
	/** Runs only when every `table.column` here exists (old columns are kept, so they can be read). */
	requires: string[]
	sql: string
}

export type ConvergeOptions = {
	/** `CREATE TYPE x AS ENUM (...)` statements. */
	enums: string
	/** CREATE TABLE / CREATE INDEX statements for the target tables. */
	tables: string[]
	/** Rows the target must always have, e.g. single-row config tables (`ON CONFLICT DO NOTHING`). */
	seeds?: string[]
	tableNames: string[]
	/** Old table name → target name. Applied only when the old table exists and the target does not. */
	renameTables?: Record<string, string>
	/** Target table → old column → target column. */
	renameColumns?: Record<string, Record<string, string>>
	/** `table.column` → USING expression for its type change, with `{col}` for the old column. */
	convert?: Record<string, string>
	/** Data fixes run after the columns exist and before NOT NULL / constraints are enforced. */
	dataSteps?: DataStep[]
	log?: (line: string) => void
}

type Column = { table: string; name: string; type: string; notnull: boolean; default: string | null; identity: string }
type Constraint = { table: string; name: string; type: string; def: string }
type Index = { table: string; name: string; def: string }
type Catalog = { tables: Set<string>; columns: Column[]; constraints: Constraint[]; indexes: Index[] }

const SHADOW = '_converge_target'
const TEXT_TYPE = /^(text|character varying|character)(\(|$)/
const id = (name: string) => `"${name.replace(/"/g, '""')}"`

export async function converge(q: QueryRunner, o: ConvergeOptions): Promise<void> {
	const log = o.log ?? ((line: string) => console.log(`[converge] ${line}`))
	const [{ schema, path }] = await q.query(`SELECT current_schema() AS schema, current_setting('search_path') AS path`)
	const T = id(schema)
	const run = (sql: string, params?: unknown[]) => q.query(sql, params)

	try {
		await ensureEnums(q, schema, o.enums, log)
		await applyRenames(q, schema, o, log)

		// The target, built for real in a shadow schema and read back from the catalog.
		await run(`DROP SCHEMA IF EXISTS ${SHADOW} CASCADE`)
		await run(`CREATE SCHEMA ${SHADOW}`)
		await run(`SET search_path TO ${SHADOW}, ${T}`)
		for (const sql of o.tables) await run(sql)
		await run(`SET search_path TO ${T}`)
		const target = await readCatalog(q, SHADOW, o.tableNames)
		let current = await readCatalog(q, schema, o.tableNames)

		// 1. Missing tables: same columns, defaults and identity; constraints come in step 5.
		const missing = o.tableNames.filter((t) => !current.tables.has(t))
		await batch(
			q,
			missing.map((t) => `CREATE TABLE ${T}.${id(t)} (LIKE ${SHADOW}.${id(t)} INCLUDING DEFAULTS INCLUDING IDENTITY)`),
			'missing tables',
		)
		if (missing.length) log(`created tables: ${missing.join(', ')}`)
		current = await readCatalog(q, schema, o.tableNames)

		// 2. Columns: add the missing ones, convert type / default / identity of the others.
		for (const tc of target.columns) {
			const pc = current.columns.find((c) => c.table === tc.table && c.name === tc.name)
			if (!pc) await addColumn(q, T, tc, log)
			else await alterColumn(q, T, tc, pc, o.convert?.[`${tc.table}.${tc.name}`], log)
		}
		current = await readCatalog(q, schema, o.tableNames)

		// 3. Data that only now has a place to go.
		const has = (ref: string) => {
			const [table, column] = ref.split('.')
			return current.columns.some((c) => c.table === table && c.name === column)
		}
		for (const step of o.dataSteps ?? []) if (step.requires.every(has)) await run(step.sql)

		// 4. Drop constraints / indexes that differ from the target (FKs first: others may back them).
		const targetCons = new Set(target.constraints.map(conKey))
		const extraCons = current.constraints.filter((c) => !targetCons.has(conKey(c)))
		const sortedCons = [...extraCons].sort((a, b) => Number(b.type === 'f') - Number(a.type === 'f'))
		const targetIdx = new Set(target.indexes.map(idxKey))
		const extraIdx = current.indexes.filter((i) => !targetIdx.has(idxKey(i)))
		await batch(
			q,
			[
				...sortedCons.map((c) => `ALTER TABLE ${T}.${id(c.table)} DROP CONSTRAINT IF EXISTS ${id(c.name)}`),
				...extraIdx.map((i) => `DROP INDEX IF EXISTS ${T}.${id(i.name)}`),
			],
			'old constraints and indexes',
		)
		for (const c of sortedCons) log(`replaced constraint ${c.table}.${c.name} (${c.def})`)
		for (const i of extraIdx) log(`replaced index ${i.table}.${i.name} (${i.def})`)

		// 5. NOT NULL, then the constraints and indexes, renaming the ones that already match.
		const pcOf = (tc: Column) => current.columns.find((c) => c.table === tc.table && c.name === tc.name)!
		const toSet = target.columns.filter((tc) => tc.notnull && !pcOf(tc).notnull)
		const toDrop = [
			...target.columns.filter((tc) => !tc.notnull && pcOf(tc).notnull),
			...current.columns.filter((pc) => pc.notnull && !target.columns.some((c) => c.table === pc.table && c.name === pc.name)),
		]
		await setNotNull(q, T, toSet)
		await batch(q, toDrop.map((c) => `ALTER TABLE ${T}.${id(c.table)} ALTER COLUMN ${id(c.name)} DROP NOT NULL`), 'DROP NOT NULL')
		current = await readCatalog(q, schema, o.tableNames)

		const renames: string[] = []
		const keysOf = (type: string) => {
			const out: string[] = []
			for (const tc of target.constraints.filter((c) => c.type === type)) {
				const match = current.constraints.find((c) => conKey(c) === conKey(tc))
				if (!match) out.push(`ALTER TABLE ${T}.${id(tc.table)} ADD CONSTRAINT ${id(tc.name)} ${unshadow(tc.def)}`)
				else if (match.name !== tc.name)
					renames.push(`ALTER TABLE ${T}.${id(tc.table)} RENAME CONSTRAINT ${id(match.name)} TO ${id(tc.name)}`)
			}
			return out
		}
		const indexes: string[] = []
		for (const ti of target.indexes) {
			const match = current.indexes.find((i) => idxKey(i) === idxKey(ti))
			if (!match) indexes.push(ti.def.replace(` ON ${SHADOW}.`, ` ON ${T}.`))
			else if (match.name !== ti.name) renames.push(`ALTER INDEX ${T}.${id(match.name)} RENAME TO ${id(ti.name)}`)
		}
		const keys = [...keysOf('p'), ...keysOf('u'), ...keysOf('c')]
		const fks = keysOf('f')
		await batch(q, renames, 'renaming matching constraints and indexes')
		await batch(q, keys, 'primary keys, uniques and checks')
		await batch(q, indexes, 'indexes')
		await batch(q, fks, 'foreign keys (an orphan row in the old data fails here)')

		for (const sql of o.seeds ?? []) await run(sql)

		// 6. Self-check: the result must now equal the target.
		current = await readCatalog(q, schema, o.tableNames)
		const left = differences(target, current)
		if (left.length) throw new Error(`Schema still differs from the target:\n  - ${left.join('\n  - ')}`)

		const extraColumns = current.columns.filter((c) => !target.columns.some((t) => t.table === c.table && t.name === c.name))
		if (extraColumns.length)
			log(`kept old columns (nullable, unused by v2): ${extraColumns.map((c) => `${c.table}.${c.name}`).join(', ')}`)
		const legacy = await legacyTables(q, schema, o)
		if (legacy.length) log(`kept old tables (unused by v2): ${legacy.join(', ')}`)
	} finally {
		await run(`DROP SCHEMA IF EXISTS ${SHADOW} CASCADE`).catch(() => undefined)
		await run(`SET search_path TO ${path}`).catch(() => undefined)
	}
}

/* ---------------------------------------------------------------- enums */

async function ensureEnums(q: QueryRunner, schema: string, sql: string, log: (l: string) => void) {
	const existing: { name: string; labels: string[] }[] = await q.query(
		`SELECT t.typname AS name, array_remove(array_agg(e.enumlabel::text ORDER BY e.enumsortorder), NULL) AS labels
		   FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace LEFT JOIN pg_enum e ON e.enumtypid = t.oid
		  WHERE n.nspname = $1 AND t.typtype = 'e' GROUP BY t.typname`,
		[schema],
	)
	const statements: string[] = []
	for (const [, name, body] of sql.matchAll(/CREATE TYPE (\w+)\s+AS ENUM \(([^)]*)\)/g)) {
		const found = existing.find((e) => e.name === name)
		if (!found) {
			statements.push(`CREATE TYPE ${id(schema)}.${id(name!)} AS ENUM (${body})`)
			continue
		}
		for (const v of [...body!.matchAll(/'([^']*)'/g)].map((m) => m[1]!))
			if (!found.labels.includes(v)) {
				statements.push(`ALTER TYPE ${id(schema)}.${id(name!)} ADD VALUE IF NOT EXISTS '${v.replace(/'/g, "''")}'`)
				log(`enum ${name}: added '${v}'`)
			}
	}
	await batch(q, statements, 'enums')
}

/* ---------------------------------------------------------------- renames */

async function applyRenames(q: QueryRunner, schema: string, o: ConvergeOptions, log: (l: string) => void) {
	const T = id(schema)
	const tables = new Set<string>(
		(await q.query(`SELECT tablename AS t FROM pg_tables WHERE schemaname = $1`, [schema])).map((r: { t: string }) => r.t),
	)
	const columns = new Set<string>(
		(await q.query(`SELECT table_name || '.' || column_name AS c FROM information_schema.columns WHERE table_schema = $1`, [schema])).map(
			(r: { c: string }) => r.c,
		),
	)
	const tableExists = async (t: string) => tables.has(t)
	const columnExists = async (t: string, c: string) => columns.has(`${t}.${c}`)

	for (const [from, to] of Object.entries(o.renameTables ?? {}))
		if ((await tableExists(from)) && !(await tableExists(to))) {
			await q.query(`ALTER TABLE ${T}.${id(from)} RENAME TO ${id(to)}`)
			tables.delete(from)
			tables.add(to)
			for (const c of [...columns]) if (c.startsWith(`${from}.`)) columns.add(`${to}.${c.slice(from.length + 1)}`)
			log(`renamed table ${from} → ${to}`)
		}
	for (const [table, cols] of Object.entries(o.renameColumns ?? {}))
		for (const [from, to] of Object.entries(cols))
			if ((await columnExists(table, from)) && !(await columnExists(table, to))) {
				await q.query(`ALTER TABLE ${T}.${id(table)} RENAME COLUMN ${id(from)} TO ${id(to)}`)
				log(`renamed column ${table}.${from} → ${to}`)
			}
}

/* ---------------------------------------------------------------- columns */

async function addColumn(q: QueryRunner, T: string, c: Column, log: (l: string) => void) {
	const extra = c.identity === 'a' ? ' GENERATED ALWAYS AS IDENTITY' : c.identity === 'd' ? ' GENERATED BY DEFAULT AS IDENTITY' : c.default ? ` DEFAULT ${c.default}` : ''
	await q.query(`ALTER TABLE ${T}.${id(c.table)} ADD COLUMN ${id(c.name)} ${c.type}${extra}`)
	log(`added column ${c.table}.${c.name} ${c.type}`)
}

async function alterColumn(q: QueryRunner, T: string, tc: Column, pc: Column, convert: string | undefined, log: (l: string) => void) {
	const table = `${T}.${id(tc.table)}`
	const col = id(tc.name)
	const alter = (action: string) => q.query(`ALTER TABLE ${table} ALTER COLUMN ${col} ${action}`)
	const sameType = tc.type === pc.type

	// Leave identity / serial behind before touching the type: the old default may not cast.
	if (pc.identity && pc.identity !== tc.identity) await alter('DROP IDENTITY IF EXISTS')
	if (pc.default !== null && (!sameType || pc.default !== tc.default || tc.identity)) {
		await alter('DROP DEFAULT')
		const seq = pc.default.match(/^nextval\('(.+?)'::regclass\)$/)?.[1]
		if (seq) await q.query(`DROP SEQUENCE IF EXISTS ${seq}`)
	}

	if (!sameType) {
		const using = convert ? convert.replaceAll('{col}', col) : usingExpression(col, pc.type, tc.type)
		await guarded(`type of ${tc.table}.${tc.name} (${pc.type} → ${tc.type})`, () =>
			alter(`TYPE ${tc.type} USING ${using}`),
		)
		log(`converted ${tc.table}.${tc.name}: ${pc.type} → ${tc.type}`)
	}

	if (tc.identity && pc.identity !== tc.identity) {
		await alter('SET NOT NULL')
		await alter(`ADD GENERATED ${tc.identity === 'a' ? 'ALWAYS' : 'BY DEFAULT'} AS IDENTITY`)
		await q.query(
			`SELECT setval(pg_get_serial_sequence($1, $2), GREATEST((SELECT max(${col}) FROM ${table}), 1), (SELECT max(${col}) FROM ${table}) IS NOT NULL)`,
			[`${T}.${id(tc.table)}`, tc.name],
		)
	} else if (!tc.identity && tc.default !== null && (pc.default !== tc.default || !sameType)) {
		await alter(`SET DEFAULT ${tc.default}`)
	}
}

/** Text → anything else: blank becomes NULL; `a|b` lists become arrays. Everything else: a plain cast. */
function usingExpression(col: string, from: string, to: string): string {
	if (!TEXT_TYPE.test(from) || TEXT_TYPE.test(to)) return `${col}::${to}`
	if (to.endsWith('[]')) return `string_to_array(NULLIF(btrim(${col}), ''), '|')::${to}`
	return `NULLIF(btrim(${col}), '')::${to}`
}

/** Fills NULLs from the default, refuses (naming the columns) when some are left, then sets NOT NULL. */
async function setNotNull(q: QueryRunner, T: string, cols: Column[]) {
	if (!cols.length) return
	const ref = (c: Column) => [`${T}.${id(c.table)}`, id(c.name)] as const
	await batch(
		q,
		cols.filter((c) => c.default !== null).map((c) => {
			const [table, col] = ref(c)
			return `UPDATE ${table} SET ${col} = DEFAULT WHERE ${col} IS NULL`
		}),
		'filling NULLs from defaults',
	)
	const counts: { c: string; n: number }[] = await q.query(
		cols
			.map((c) => {
				const [table, col] = ref(c)
				return `SELECT '${c.table}.${c.name}' AS c, count(*)::int AS n FROM ${table} WHERE ${col} IS NULL`
			})
			.join(' UNION ALL '),
	)
	const blocked = counts.filter((r) => r.n > 0)
	if (blocked.length)
		throw new Error(`Columns must be NOT NULL but have rows without a value (and no default): ${blocked.map((r) => `${r.c} (${r.n})`).join(', ')}`)
	await batch(q, cols.map((c) => { const [table, col] = ref(c); return `ALTER TABLE ${table} ALTER COLUMN ${col} SET NOT NULL` }), 'SET NOT NULL')
}

/** Several statements in one round trip (the server is often remote). */
async function batch(q: QueryRunner, statements: string[], what: string) {
	if (statements.length) await guarded(what, () => q.query(statements.join(';\n')))
}

/* ---------------------------------------------------------------- catalog */

async function readCatalog(q: QueryRunner, schema: string, tables: string[]): Promise<Catalog> {
	const present: { t: string }[] = await q.query(
		`SELECT tablename AS t FROM pg_tables WHERE schemaname = $1 AND tablename = ANY($2)`,
		[schema, tables],
	)
	const columns: Column[] = await q.query(
		`SELECT c.relname AS table, a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type,
		        a.attnotnull AS notnull, pg_get_expr(d.adbin, d.adrelid) AS default, a.attidentity::text AS identity
		   FROM pg_attribute a
		   JOIN pg_class c ON c.oid = a.attrelid
		   JOIN pg_namespace n ON n.oid = c.relnamespace
		   LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
		  WHERE n.nspname = $1 AND c.relkind = 'r' AND c.relname = ANY($2) AND a.attnum > 0 AND NOT a.attisdropped
		  ORDER BY c.relname, a.attnum`,
		[schema, tables],
	)
	const constraints: Constraint[] = await q.query(
		`SELECT c.relname AS table, k.conname AS name, k.contype::text AS type, pg_get_constraintdef(k.oid) AS def
		   FROM pg_constraint k
		   JOIN pg_class c ON c.oid = k.conrelid
		   JOIN pg_namespace n ON n.oid = c.relnamespace
		  WHERE n.nspname = $1 AND c.relname = ANY($2) AND k.contype IN ('p', 'u', 'f', 'c')`,
		[schema, tables],
	)
	const indexes: Index[] = await q.query(
		`SELECT t.relname AS table, i.relname AS name, pg_get_indexdef(i.oid) AS def
		   FROM pg_index x
		   JOIN pg_class i ON i.oid = x.indexrelid
		   JOIN pg_class t ON t.oid = x.indrelid
		   JOIN pg_namespace n ON n.oid = t.relnamespace
		  WHERE n.nspname = $1 AND t.relname = ANY($2)
		    AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid = x.indexrelid AND k.conrelid = x.indrelid AND k.contype IN ('p', 'u'))`,
		[schema, tables],
	)
	for (const c of columns) c.identity = c.identity.trim()
	return { tables: new Set(present.map((p) => p.t)), columns, constraints, indexes }
}

const unshadow = (def: string) => def.replaceAll(`${SHADOW}.`, '')
const conKey = (c: Constraint) => `${c.table}|${c.type}|${unshadow(c.def)}`
const idxKey = (i: Index) => `${i.table}|${i.def.replace(/^CREATE (UNIQUE )?INDEX \S+ ON \S+ /, 'CREATE $1INDEX ON _ ')}`

function differences(target: Catalog, current: Catalog): string[] {
	const out: string[] = []
	for (const t of target.tables) if (!current.tables.has(t)) out.push(`table ${t} missing`)
	for (const tc of target.columns) {
		const pc = current.columns.find((c) => c.table === tc.table && c.name === tc.name)
		if (!pc) out.push(`column ${tc.table}.${tc.name} missing`)
		else {
			if (pc.type !== tc.type) out.push(`${tc.table}.${tc.name} is ${pc.type}, want ${tc.type}`)
			if (pc.notnull !== tc.notnull) out.push(`${tc.table}.${tc.name} NOT NULL is ${pc.notnull}, want ${tc.notnull}`)
			if (pc.identity !== tc.identity) out.push(`${tc.table}.${tc.name} identity is '${pc.identity}', want '${tc.identity}'`)
			if (!tc.identity && pc.default !== tc.default) out.push(`${tc.table}.${tc.name} default is ${pc.default}, want ${tc.default}`)
		}
	}
	for (const pc of current.columns)
		if (pc.notnull && !target.columns.some((c) => c.table === pc.table && c.name === pc.name))
			out.push(`old column ${pc.table}.${pc.name} is still NOT NULL`)
	const has = <T>(list: T[], key: (x: T) => string, x: T) => list.some((y) => key(y) === key(x))
	for (const c of target.constraints) {
		const m = current.constraints.find((y) => conKey(y) === conKey(c))
		if (!m) out.push(`constraint ${c.table}.${c.name} missing`)
		else if (m.name !== c.name) out.push(`constraint ${c.table}.${c.name} is named ${m.name}`)
	}
	for (const c of current.constraints) if (!has(target.constraints, conKey, c)) out.push(`extra constraint ${c.table}.${c.name}`)
	for (const i of target.indexes) {
		const m = current.indexes.find((y) => idxKey(y) === idxKey(i))
		if (!m) out.push(`index ${i.table}.${i.name} missing`)
		else if (m.name !== i.name) out.push(`index ${i.table}.${i.name} is named ${m.name}`)
	}
	for (const i of current.indexes) if (!has(target.indexes, idxKey, i)) out.push(`extra index ${i.table}.${i.name}`)
	return out
}

async function legacyTables(q: QueryRunner, schema: string, o: ConvergeOptions): Promise<string[]> {
	const rows: { t: string }[] = await q.query(`SELECT tablename AS t FROM pg_tables WHERE schemaname = $1 ORDER BY 1`, [schema])
	const known = new Set([...o.tableNames, 'migrations', 'typeorm_metadata'])
	return rows.map((r) => r.t).filter((t) => !known.has(t))
}

async function guarded<T>(what: string, fn: () => Promise<T>): Promise<T> {
	try {
		return await fn()
	} catch (e) {
		const err = e as Error & { detail?: string }
		throw new Error(`Could not converge ${what}: ${err.message}${err.detail ? ` (${err.detail})` : ''}`, { cause: e })
	}
}
