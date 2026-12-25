import { Effect } from 'effect';
import type { DatabaseContext } from './polling.js';

type Scalar = string | number | boolean | null;
type Table = { readonly schema: string; readonly name: string };
type Column = { readonly tableAlias?: string; readonly name: string };
type Field =
	| { readonly value: Scalar }
	| { readonly column: Column; readonly aggregate?: 'sum' | 'min' | 'max' | 'count' };
/** Template-authored bindings only: connection configuration never supplies SQL or identifiers. */
export type SourceProjection = {
	readonly table: Table;
	readonly alias?: string;
	readonly key: string;
	readonly columns: readonly string[];
	readonly fields?: Readonly<Record<string, Field>>;
	readonly joins?: readonly {
		readonly kind: 'left' | 'inner';
		readonly table: Table;
		readonly alias: string;
		readonly on: readonly { readonly left: Column; readonly right: Column }[];
		readonly where?: Readonly<Record<string, Scalar>>;
	}[];
	readonly filters?: readonly (
		| { readonly field: Column; readonly op: 'in'; readonly value: readonly Scalar[] }
		| { readonly field: Column; readonly op: 'eq' | 'ne'; readonly value: Scalar }
		| {
				readonly field: Column;
				readonly op: 'gt' | 'gte' | 'lt' | 'lte';
				readonly value: Exclude<Scalar, null>;
		  }
	)[];
	readonly groupBy?: readonly Column[];
	readonly keyParts?: readonly string[];
	readonly rowversion?: string;
	readonly rowversions?: readonly Column[];
	readonly where?: Readonly<Record<string, Scalar>>;
	readonly texts?: readonly string[];
	readonly decimals?: readonly string[];
	readonly dates?: readonly string[];
	/** Raised when the same columns must be read again in full: the read around them fills something new. */
	readonly revision?: number;
};
type Window = { readonly from: string; readonly to: string };
const q = (name: string) => `[${name.replaceAll(']', ']]')}]`;
const table = (source: Table) => `${q(source.schema)}.${q(source.name)}`;
const binaryOrder = 'Latin1_General_BIN2';
export const relations = (source: SourceProjection) => [
	{ alias: source.alias ?? 'source', table: source.table },
	...(source.joins ?? []).map((join) => ({ alias: join.alias, table: join.table }))
];
export const sourceMarkers = (source: SourceProjection): Column[] => {
	const base = source.alias ?? 'source';
	const found = new Map<string, Column>();
	for (const marker of [
		...(source.rowversion === undefined ? [] : [{ tableAlias: base, name: source.rowversion }]),
		...(source.rowversions ?? [])
	]) {
		const column = { tableAlias: marker.tableAlias ?? base, name: marker.name };
		found.set(JSON.stringify(column), column);
	}
	return [...found.values()];
};

const parameters = () => {
	const values: Record<string, Scalar> = {};
	return {
		values,
		bind(value: Scalar, name = `p${Object.keys(values).length}`) {
			values[name] = value;
			return `@${name}`;
		}
	};
};
const execute = Effect.fnUntraced(function* (
	ctx: DatabaseContext,
	statement: string,
	values: Readonly<Record<string, Scalar>> = {}
) {
	const type = (value: Scalar) =>
		typeof value === 'boolean'
			? 'bit'
			: typeof value === 'number'
				? Number.isInteger(value) && value >= -2147483648 && value <= 2147483647
					? 'int'
					: 'float'
				: 'nvarchar(max)';
	return (yield* ctx.request({
		op: 'call',
		procedure: { schema: 'sys', name: 'sp_executesql' },
		max_rows: 1000,
		arguments: {
			stmt: statement,
			params: Object.entries(values)
				.map(([name, value]) => `@${name} ${type(value)}`)
				.join(','),
			...values
		}
	})).rows;
});
/** What a login that opens any account set but the pinned one is told. */
export const WRONG_ACCOUNT =
	'This login opens a different Kingdee database from the one this workspace is set up for.';
/**
 * Check inside each batch so a reconnect between lookup and mutation cannot target another account. The
 * identity compares as text: an account set upgraded from SQL Server 2008 R2 keeps compatibility level 100,
 * where the TRY_ conversion functions do not exist.
 */
const requireAccount = (parameter: string) => `IF NOT EXISTS (
 SELECT 1 FROM sys.database_recovery_status WHERE database_id=DB_ID()
 AND CONVERT(char(36),database_guid)=UPPER(LEFT(${parameter},36))
 AND CONVERT(char(36),recovery_fork_guid)=UPPER(RIGHT(${parameter},36))
) BEGIN RAISERROR('${WRONG_ACCOUNT}',16,1); RETURN; END;`;
export const requireWriteAccount = requireAccount('@write_account');
export const requireReadAccount = requireAccount('@read_account');

/**
 * The day the stock month Kingdee has open began (`IC` `CurrentYear` and `CurrentPeriod`, a month each): it takes no
 * document dated before it. `NULL` where it names none.
 */
export const openStockMonth = `(SELECT CONVERT(datetime,MAX(CASE WHEN FKey='CurrentYear' THEN CONVERT(varchar(4),FValue) END)+RIGHT('0'+MAX(CASE WHEN FKey='CurrentPeriod' THEN CONVERT(varchar(2),FValue) END),2)+'01',112) FROM dbo.t_SystemProfile WHERE FCategory='IC' AND FKey IN ('CurrentYear','CurrentPeriod'))`;

/** The account identity and polling ceiling alone, between the hourly checks of the marker schema. */
export const sourceCeiling = (ctx: DatabaseContext) =>
	execute(
		ctx,
		`SELECT database_guid,recovery_fork_guid,CONVERT(varchar(18),MIN_ACTIVE_ROWVERSION(),1) AS maximum,CONVERT(varchar(33),SYSUTCDATETIME(),126)+'Z' AS observed_at FROM sys.database_recovery_status WHERE database_id=DB_ID()`
	);
/** What an administrator picks the settings from: the account set this login opens, its users, staff, currencies and terms. */
export const sourceChoices = (ctx: DatabaseContext) =>
	execute(
		ctx,
		`SELECT 'account' AS kind,LOWER(CONVERT(varchar(36),database_guid))+'/'+LOWER(CONVERT(varchar(36),recovery_fork_guid)) AS id,DB_NAME() AS name,'' AS code
FROM sys.database_recovery_status WHERE database_id=DB_ID()
UNION ALL SELECT 'user',CONVERT(varchar(32),FUserID),FName,'' FROM dbo.t_User WHERE FUserID>0 AND ISNULL(FForbidden,0)=0
UNION ALL SELECT 'employee',CONVERT(varchar(32),FItemID),FName,FNumber FROM dbo.t_Emp WHERE FDeleted=0 AND FItemID>0
UNION ALL SELECT 'currency',CONVERT(varchar(32),FCurrencyID),FName,FNumber FROM dbo.t_Currency WHERE FDeleted=0 AND FCurrencyID>0
UNION ALL SELECT 'term',FNumber,FName,'' FROM dbo.t_Settle WHERE FDeleted=0 AND FItemID>0
ORDER BY kind,name`
	);
/** One SQL request establishes the account identity, marker schema and safe polling ceiling for one or more projections. */
export const sourceCheckpoints = (ctx: DatabaseContext, sources: readonly SourceProjection[]) => {
	const p = parameters();
	const prefixed = sources.length > 1;
	const selects = sources.flatMap((source, index) => {
		const markers = sourceMarkers(source);
		return relations(source).flatMap((relation) => {
			const columns = markers.filter((column) => column.tableAlias === relation.alias);
			return (columns.length === 0 ? [null] : columns).map((column) => {
				const alias = p.bind(prefixed ? `${index}:${relation.alias}` : relation.alias),
					marker = p.bind(column?.name ?? null);
				const schema = p.bind(relation.table.schema),
					name = p.bind(relation.table.name);
				return `SELECT ${alias} AS [alias],${marker} AS [column],obj.object_id,CONVERT(varchar(33),obj.create_date,121) AS created,col.system_type_id AS rowversion_type
FROM sys.objects obj LEFT JOIN sys.columns col ON col.object_id=obj.object_id AND col.name=${marker}
WHERE obj.schema_id=SCHEMA_ID(${schema}) AND obj.name=${name} AND obj.type IN ('U','V')`;
			});
		});
	});
	return execute(
		ctx,
		`SELECT database_guid,recovery_fork_guid,
CONVERT(varchar(18),MIN_ACTIVE_ROWVERSION(),1) AS maximum,
CONVERT(varchar(33),SYSUTCDATETIME(),126)+'Z' AS observed_at,
(SELECT [alias],[column],object_id,created,rowversion_type FROM (${selects.join('\nUNION ALL\n')}) AS markers
 ORDER BY [alias],[column] FOR JSON PATH, INCLUDE_NULL_VALUES) AS metadata
FROM sys.database_recovery_status WHERE database_id=DB_ID()`,
		p.values
	);
};

/** One SQL request establishes the account identity, marker schema and safe polling ceiling. */
export const sourceCheckpoint = (ctx: DatabaseContext, source: SourceProjection) =>
	sourceCheckpoints(ctx, [source]);

/** SQL Server 2019: bounded keyset paging and XML, without native CDC objects. */
const projection = (source: SourceProjection, bind: (value: Scalar) => string) => {
	const base = source.alias ?? 'source';
	const column = (ref: Column) => `${q(ref.tableAlias ?? base)}.${q(ref.name)}`;
	const equality = (values: Readonly<Record<string, Scalar>> = {}, alias = base) =>
		Object.entries(values).map(
			([name, value]) =>
				`${q(alias)}.${q(name)}${value === null ? ' IS NULL' : ` = ${bind(value)}`}`
		);
	const predicates = equality(source.where);
	for (const filter of source.filters ?? []) {
		const field = column(filter.field);
		if (filter.op === 'in') {
			const values = filter.value.filter((value) => value !== null);
			const options = [
				...(values.length === 0
					? []
					: [`${field} IN (${values.map((value) => bind(value)).join(', ')})`]),
				...(filter.value.includes(null) ? [`${field} IS NULL`] : [])
			];
			predicates.push(options.length === 0 ? '1=0' : `(${options.join(' OR ')})`);
		} else if (filter.op === 'eq' || filter.op === 'ne') {
			predicates.push(
				filter.value === null
					? `${field} IS${filter.op === 'ne' ? ' NOT' : ''} NULL`
					: `${field} ${filter.op === 'eq' ? '=' : '<>'} ${bind(filter.value)}`
			);
		} else {
			const operator = { gt: '>', gte: '>=', lt: '<', lte: '<=' }[filter.op];
			predicates.push(`${field} ${operator} ${bind(filter.value)}`);
		}
	}
	const field = (name: string) => {
		const selected = source.fields?.[name];
		if (selected === undefined) return column({ name });
		if ('value' in selected) return bind(selected.value);
		const value = column(selected.column);
		switch (selected.aggregate) {
			case undefined:
				return value;
			case 'sum':
				return `SUM(${value})`;
			case 'min':
				return `MIN(${value})`;
			case 'max':
				return `MAX(${value})`;
			case 'count':
				return `COUNT(${value})`;
		}
	};
	const parts = source.keyParts ?? [source.key];
	const selected = [...new Set([...parts, ...source.columns])].map(
		(name) => `${field(name)} AS ${q(name)}`
	);
	// Native timestamp ignores hexadecimal conversion styles until explicitly cast to binary.
	const versions = sourceMarkers(source).map(
		(ref) => `CONVERT(binary(8),ISNULL(${column(ref)},CONVERT(binary(8),'0x0000000000000000',1)))`
	);
	if (versions.length > 0) {
		const greatest =
			versions.length === 1
				? versions[0]
				: `CASE ${versions
						.slice(0, -1)
						.map(
							(value, index) =>
								`WHEN ${versions
									.slice(index + 1)
									.map((other) => `${value} >= ${other}`)
									.join(' AND ')} THEN ${value}`
						)
						.join(' ')} ELSE ${versions.at(-1)} END`;
		selected.push(
			`${source.groupBy === undefined ? greatest : `CONVERT(binary(8),MAX(CONVERT(varchar(16),CONVERT(binary(8),${greatest}),2) COLLATE ${binaryOrder}),2)`} AS __rowversion`
		);
	}
	const joins = (source.joins ?? []).map(
		(join) =>
			`${join.kind === 'left' ? 'LEFT' : 'INNER'} JOIN ${table(join.table)} AS ${q(join.alias)} ON ${[
				...join.on.map((pair) => `${column(pair.left)} = ${column(pair.right)}`),
				...equality(join.where, join.alias)
			].join(' AND ')}`
	);
	const sql = `SELECT ${selected.join(', ')} FROM ${table(source.table)} AS ${q(base)} ${joins.join(' ')}${predicates.length === 0 ? '' : ` WHERE ${predicates.join(' AND ')}`}${source.groupBy === undefined ? '' : ` GROUP BY ${source.groupBy.map(column).join(', ')}`}`;
	const key =
		source.keyParts === undefined
			? `CONVERT(nvarchar(max),${q(source.key)})`
			: parts
					.map(
						(name) =>
							`CASE WHEN ${q(name)} IS NULL THEN 'N' ELSE 'V'+CONVERT(varchar(max),CONVERT(varbinary(max),CONVERT(nvarchar(max),${q(name)})),2) END`
					)
					.join("+':'+");
	return { sql, key, versioned: versions.length > 0 };
};
export const sourcePage = (
	ctx: DatabaseContext,
	source: SourceProjection,
	{
		after = '',
		window,
		limit = 1000
	}: {
		after?: string;
		window?: Window | undefined;
		limit?: 0 | 1000;
	}
) => {
	const p = parameters(),
		selected = projection(source, p.bind);
	const conditions = [
		`${selected.key} COLLATE ${binaryOrder} > ${p.bind(after, 'after')} COLLATE ${binaryOrder}`
	];
	if (window !== undefined) {
		if (
			!selected.versioned ||
			!/^0x[0-9a-f]{16}$/i.test(window.from) ||
			!/^0x[0-9a-f]{16}$/i.test(window.to) ||
			window.from.toLowerCase() > window.to.toLowerCase()
		)
			throw new Error('Invalid rowversion window');
		conditions.push(
			`__rowversion >= CONVERT(binary(8),${p.bind(window.from, 'from')},1)`,
			`__rowversion < CONVERT(binary(8),${p.bind(window.to, 'to')},1)`
		);
	}
	return execute(
		ctx,
		`SELECT TOP ${limit} ${selected.key} AS __key${selected.versioned ? ',CONVERT(varchar(18),CONVERT(binary(8),__rowversion),1) AS __rowversion' : ''},${listed(source)} FROM (${selected.sql}) AS projected WHERE ${conditions.join(' AND ')} ORDER BY ${selected.key} COLLATE ${binaryOrder}`,
		p.values
	);
};
const listed = (source: SourceProjection) =>
	source.columns
		.map((name) =>
			source.decimals?.includes(name)
				? `CONVERT(varchar(100),${q(name)}) AS ${q(name)}`
				: source.dates?.includes(name)
					? `CONVERT(varchar(10),${q(name)},23) AS ${q(name)}`
					: source.texts?.includes(name)
						? `CONVERT(nvarchar(max),${q(name)}) AS ${q(name)}`
						: q(name)
		)
		.join(', ');
/**
 * The account identity and the SHA-256 of a whole listing (keys and columns as a page reads them), in one request: a
 * feed with no marker lists its table again only when this moved.
 */
export const sourceFingerprint = (ctx: DatabaseContext, source: SourceProjection) => {
	const p = parameters(),
		selected = projection(source, p.bind);
	return execute(
		ctx,
		`SELECT database_guid,recovery_fork_guid,CONVERT(varchar(64),HASHBYTES('SHA2_256',COALESCE((SELECT ${selected.key} AS __key,${listed(source)} FROM (${selected.sql}) AS projected ORDER BY ${selected.key} COLLATE ${binaryOrder} FOR JSON PATH,INCLUDE_NULL_VALUES),N'[]')),2) AS fingerprint FROM sys.database_recovery_status WHERE database_id=DB_ID()`,
		p.values
	);
};
/** Recheck only local identities before marking them absent; paging absence alone is insufficient. */
export const sourceKeys = (
	ctx: DatabaseContext,
	source: SourceProjection,
	keys: readonly string[]
) => {
	if (keys.length > 999 || keys.some((key) => !/^[\x21-\x7e]{1,4096}$/.test(key)))
		throw new Error('Invalid source key batch');
	const p = parameters(),
		selected = projection(source, p.bind);
	const escape = (key: string) =>
		key.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
	const xml = p.bind(
		`<keys>${keys.map((key) => `<key>${escape(key)}</key>`).join('')}</keys>`,
		'keys'
	);
	return execute(
		ctx,
		`DECLARE @source_keys xml; SET @source_keys=CONVERT(xml,${xml});
SELECT DISTINCT TOP 1000 ${selected.key} COLLATE ${binaryOrder} AS __key FROM (${selected.sql}) AS projected
WHERE ${selected.key} COLLATE ${binaryOrder} IN (SELECT item.value('.', 'varchar(4096)') COLLATE ${binaryOrder} FROM @source_keys.nodes('/keys/key') AS wanted(item)) ORDER BY __key`,
		p.values
	);
};
