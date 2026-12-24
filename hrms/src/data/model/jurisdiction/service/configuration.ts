import { PlainDate, type Id } from '@norbital-ai/fuselage';
import { parse } from 'acorn';
import { Effect, Option, Result, Schema, SchemaIssue } from 'effect';
import type { Change } from '../../../../lib/dated.js';
import { Declared, LawBlocks, LawRows, settingsConstants } from '../../../../lib/contracts.js';
import {
	LAW_ROWS,
	changeOf,
	lawRead,
	lawsAt,
	lawsOf,
	standing,
	type Law,
	type LawFamily
} from './law.js';
import { paidShareOf, statutoryOrder, subtotalChain } from '../../payroll_run/service/engine.js';
import { closedUnder } from '../../payroll_run/service/refusals.js';
import { checkExpression, contextReads } from './expressions.js';
import {
	getErrorMessage,
	isDynObject,
	isJsonObject,
	Refusal,
	stableJson,
	type Json,
	type JsonObject
} from '../../../../lib/foundation.js';
import { programOf } from './programs.js';
import { type Reader, idsOf, queryRows } from '../../../../lib/reads.js';
import { pathValue } from './registration_context.js';
import { unreadable } from './rule_reads.js';

const issuesOf = SchemaIssue.makeFormatterStandardSchemaV1({
	leafHook: (issue) =>
		issue._tag === 'UnexpectedKey'
			? 'is no part of a law'
			: issue._tag === 'MissingKey'
				? 'is missing'
				: SchemaIssue.defaultLeafHook(issue)
});
/**
 * A value read as its part of a law's shape (`LawBlocks`, `LawRows`), strictly. Where it is not that shape, every
 * problem it has: a key the shape does not name, a value outside a closed set, each under `where` with the key it
 * stands at.
 */
const shaped = <S extends Schema.ConstraintDecoder<unknown>>(schema: S) => {
	const decode = Schema.decodeUnknownResult(schema, { onExcessProperty: 'error', errors: 'all' });
	return (value: unknown, where: string): Result.Result<S['Type'], readonly string[]> =>
		Result.mapError(decode(value), (error) =>
			issuesOf(error.issue).issues.map(({ path = [], message }) => {
				const at = path.map((key) => String(typeof key === 'object' ? key.key : key)).join('.');
				return `${where}${at} ${message.replace(/^Expected /, 'must be ')}.`;
			})
		);
};
const blocksOf = shaped(LawBlocks);
const ROW_OF: Record<
	LawFamily,
	(value: unknown, where: string) => Result.Result<unknown, readonly string[]>
> = {
	subtotal: shaped(LawRows.subtotal),
	allowance_catalog: shaped(LawRows.allowance_catalog),
	overtime_catalog: shaped(LawRows.overtime_catalog),
	statutory_contribution_catalog: shaped(LawRows.statutory_contribution_catalog),
	leave_catalog: shaped(LawRows.leave_catalog),
	claim_catalog: shaped(LawRows.claim_catalog),
	adhoc_catalog: shaped(LawRows.adhoc_catalog),
	loan_catalog: shaped(LawRows.loan_catalog),
	work_event_catalog: shaped(LawRows.work_event_catalog),
	workplace_case_catalog: shaped(LawRows.workplace_case_catalog),
	registered_rule: shaped(LawRows.registered_rule),
	registered_effect: shaped(LawRows.registered_effect)
};

/** The families whose expressions run on the chain: a subtotal one of them reads is a subtotal of this law. */
const ON_CHAIN: readonly LawFamily[] = [
	'subtotal',
	'allowance_catalog',
	'overtime_catalog',
	'statutory_contribution_catalog',
	'leave_catalog',
	'claim_catalog',
	'adhoc_catalog',
	'loan_catalog'
];

/** The fields of a row that hold an expression. */
const FORMULAS = [
	'calculation',
	'eligibility',
	'conversion',
	'paid_share',
	'payout',
	'employee_amount',
	'employer_amount',
	'condition',
	'validate',
	'effects'
] as const;

/**
 * Every value a row's formulas read of `ctx.lookup` is there: on the row's own `lookup`, or in the law's shared one. A
 * leave row's `entitlement` reads its own alone. A value read with `get`, or tested for absence, may be missing; a run
 * itself takes an absent value only through `get`.
 */
const checkReads = (family: LawFamily, row: JsonObject, shared: JsonObject): void => {
	const own = isJsonObject(row.lookup) ? row.lookup : {};
	const lookup = { ...shared, ...own };
	for (const [field, source, held] of [
		...FORMULAS.map((name) => [name, row[name], { lookup }] as const),
		['lookup.entitlement', own.entitlement, { lookup: own }] as const
	]) {
		if (typeof source !== 'string') continue;
		try {
			for (const [path, required] of contextReads(source)) {
				const end = path.lastIndexOf('.');
				const owner = pathValue(held, path.slice(0, end));
				if (required && isJsonObject(owner) && !Object.hasOwn(owner, path.slice(end + 1)))
					throw new Refusal({ message: `reads ctx.${path}, which is missing.` });
			}
		} catch (error) {
			throw new Refusal({
				message: `${family}: ${String(row.code)}.${field}: ${getErrorMessage(error)}`
			});
		}
	}
};

/** Whose statutory parameters a formula reads: a person's, or a company's. */
type Told = 'employee' | 'entity';
/**
 * The statutory parameters a formula reads at a path inside them, and whose: a person's, a company's, those of the
 * row a rule or an effect is written for (`entry`), or nobody's the formula names.
 */
type ParameterRead = {
	readonly of: Told | 'entry' | undefined;
	readonly path: readonly string[];
};
/** What an expression of a formula holds: a path of `ctx`, or a path inside some statutory parameters. */
type Held =
	| { readonly kind: 'context'; readonly path: string }
	| ({ readonly kind: 'parameters' } & ParameterRead);
const PARAMETERS = 'statutory_parameters';
/** The row a rule or an effect is written for: `ctx.entry`, and an effect's `ctx.before` and `ctx.after`. */
const ENTRIES: ReadonlySet<string> = new Set(['entry', 'before', 'after']);
/** The models whose row a rule or an effect is written for carries statutory parameters, and whose. */
const ENTRY_TOLD: Readonly<Record<string, Told>> = {
	employment: 'employee',
	entity_change: 'entity',
	entity: 'entity'
};
const parameterReadsOf = new Map<string, readonly ParameterRead[]>();
/**
 * The statutory parameters a source reads, each by its path inside them and whose they are where the source says:
 * `ctx.subject.employment` holds a person's, `ctx.subject.employer` a company's. A read is seen where it is plainly
 * named: a member or a `get` path of the parameters, or of a name bound to them.
 */
const parameterReads = (source: string): readonly ParameterRead[] => {
	const known = parameterReadsOf.get(source);
	if (known !== undefined) return known;
	const reads: ParameterRead[] = [];
	parameterReadsOf.set(source, reads);
	// a source that never names them reads none, and is not parsed for it
	if (!source.includes(PARAMETERS)) return reads;
	const locals = new Map<unknown, Held | undefined>([['ctx', { kind: 'context', path: '' }]]);
	const step = (at: Held | undefined, name: string): Held | undefined => {
		if (at?.kind === 'parameters') return { ...at, path: [...at.path, name] };
		if (name === PARAMETERS)
			return {
				kind: 'parameters',
				path: [],
				of:
					at?.path === 'subject.employment'
						? 'employee'
						: at?.path === 'subject.employer'
							? 'entity'
							: at !== undefined && ENTRIES.has(at.path)
								? 'entry'
								: undefined
			};
		return at === undefined
			? undefined
			: { kind: 'context', path: at.path === '' ? name : `${at.path}.${name}` };
	};
	const valueOf = (node: unknown): Held | undefined => {
		if (!isDynObject(node)) return undefined;
		if (node.type === 'Identifier') return locals.get(node.name);
		if (node.type === 'ChainExpression') return valueOf(node.expression);
		if (node.type === 'LogicalExpression' && node.operator !== '&&') return valueOf(node.left);
		if (node.type === 'MemberExpression' && node.computed === false && isDynObject(node.property))
			return step(valueOf(node.object), String(node.property.name));
		if (
			node.type === 'CallExpression' &&
			isDynObject(node.callee) &&
			node.callee.name === 'get' &&
			Array.isArray(node.arguments)
		) {
			const [owner, path]: readonly unknown[] = node.arguments;
			return isDynObject(path) && typeof path.value === 'string'
				? path.value.split('.').reduce(step, valueOf(owner))
				: undefined;
		}
		return undefined;
	};
	const visit = (node: unknown): void => {
		if (Array.isArray(node)) return node.forEach(visit);
		if (!isDynObject(node)) return;
		if (node.type === 'VariableDeclarator' && isDynObject(node.id))
			locals.set(node.id.name, valueOf(node.init));
		for (const param of Array.isArray(node.params) ? node.params : [])
			if (isDynObject(param)) locals.set(param.name, undefined);
		const at =
			node.type === 'MemberExpression' || node.type === 'CallExpression'
				? valueOf(node)
				: undefined;
		if (at?.kind === 'parameters' && at.path.length > 0) reads.push({ of: at.of, path: at.path });
		for (const value of Object.values(node)) visit(value);
	};
	visit(
		parse(source, { ecmaVersion: 2022, sourceType: 'script', allowReturnOutsideFunction: true })
	);
	return reads;
};
/**
 * Whether a declaration names this path: each step a property of the one before, as far as the declaration names
 * properties. A list, a value with no members of its own and an object left open declare what is under them.
 */
const declares = (declaration: Declared | undefined, path: readonly string[]): boolean => {
	let at = declaration;
	for (const name of path) {
		if (at === undefined) return false;
		if (at.properties === undefined) return true;
		const rest = at.additionalProperties;
		if (Object.hasOwn(at.properties, name)) at = at.properties[name];
		else if (typeof rest === 'object') at = rest;
		else return rest !== false;
	}
	return true;
};
type Declarations = Readonly<Record<Told, Declared | undefined>>;
/** Whether a read is of a parameter these declarations name: the person's, the company's, or either where the formula does not say whose. */
const declared = (told: Declarations, of: Told | undefined, path: readonly string[]): boolean =>
	of === undefined
		? declares(told.employee, path) || declares(told.entity, path)
		: declares(told[of], path);
/** The statutory parameters a row's formulas read, each with the formula that reads it and whose it reads. */
const toldTo = (family: LawFamily, row: JsonObject) => {
	const entry =
		ENTRY_TOLD[
			String(family === 'registered_effect' ? row.source_collection : row.target_collection)
		];
	return [
		...FORMULAS.map((name) => [name, row[name]] as const),
		['lookup.entitlement', isJsonObject(row.lookup) ? row.lookup.entitlement : undefined] as const
	].flatMap(([field, source]) =>
		typeof source !== 'string' || source.trim() === ''
			? []
			: parameterReads(source).map((read) => ({
					field,
					path: read.path,
					of: read.of === 'entry' ? entry : read.of
				}))
	);
};

const checkRow = (family: LawFamily, row: JsonObject, subtotals: ReadonlySet<string>): void => {
	const code = String(row.code ?? 'row');
	const program = programOf(family);
	for (const field of FORMULAS) {
		const source = row[field];
		if (typeof source !== 'string' || source.trim() === '') continue;
		try {
			checkExpression(source, ON_CHAIN.includes(family) ? subtotals : undefined, program?.roots);
		} catch (error) {
			throw new Refusal({ message: `${family}: ${code}.${field}: ${getErrorMessage(error)}` });
		}
	}
	// a stated share is refused here, before any run: a leave day pays 0 to 1 of a normal day
	if (family === 'leave_catalog' && Number.isFinite(Number(row.paid_share)))
		paidShareOf(row, () => ({}));
	// a declared read names a model a rule may read and a key to find its rows by: no law reads a whole table
	if ((family === 'registered_rule' || family === 'registered_effect') && isJsonObject(row.reads))
		for (const [model, layer] of Object.entries(row.reads)) {
			if (LAW_ROWS.some((rows) => rows === model) || !isJsonObject(layer)) continue;
			const where = isJsonObject(layer.where) ? Object.keys(layer.where) : [];
			const problem =
				model === 'employment'
					? where.length === 1 && ['id', 'employee_id', 'entity_id'].includes(where[0] ?? '')
						? undefined
						: 'employment: an employment is read by id, person or company.'
					: unreadable(model, layer);
			if (problem !== undefined) throw new Refusal({ message: `${family}: ${code}: ${problem}` });
		}
	// a row posts to a checkpoint of its own law: no key holds this, so the write does
	if (family !== 'subtotal')
		for (const field of ['subtotal', 'employer_cost_subtotal'] as const)
			if (row[field] != null && !subtotals.has(String(row[field])))
				throw new Refusal({
					message: `${family}: ${code}: ${field} ${String(row[field])} is not a subtotal of this law.`
				});
};

const texts = new WeakMap<JsonObject, string>();
/** A row as text, to know by whether it was checked or stood before: written out once for the fold that holds it. */
const textOf = (family: LawFamily, row: JsonObject): string => {
	const held = texts.get(row);
	if (held !== undefined) return held;
	const text = `${family}/${JSON.stringify(row)}`;
	texts.set(row, text);
	return text;
};
/**
 * A law's blocks read as the law's one shape, and every problem its changes, blocks and rows have with that shape on
 * this day, each by its row and key: one refusal names them all, so one edit can clear them. `seen` carries the rows
 * already read without a problem.
 */
const shapeOf = (law: Law, seen: Set<string>) => {
	const blocks = blocksOf(
		Object.fromEntries(
			Object.entries(law.settings).filter(([name]) => Object.hasOwn(LawBlocks.fields, name))
		),
		`${law.code}: `
	);
	const problems = [
		...law.strays.map((stray) => `${law.code}: ${stray} is no part of a law.`),
		...(Result.isFailure(blocks) ? blocks.failure : [])
	];
	for (const family of LAW_ROWS)
		for (const row of law.rows[family]) {
			const text = textOf(family, row);
			if (seen.has(text)) continue;
			const { code, ...fields } = row;
			const read = ROW_OF[family](fields, `${family}: ${String(code)}.`);
			if (Result.isFailure(read)) problems.push(...read.failure);
			else seen.add(text);
		}
	return { blocks: Result.isSuccess(blocks) ? blocks.success : undefined, problems };
};
const declarationOf = Schema.decodeUnknownOption(Declared);

/**
 * A law as it stands on one day holds together: its changes hold nothing that is no part of a law and its blocks and
 * rows have the law's one shape (`shapeOf`: no key it does not name, no value outside a closed set, the conversion
 * arms agree), expressions parse and read only their family's roots, the subtotal chain is linear, statutory
 * dependencies are acyclic, every lookup value a formula reads is there and every statutory parameter it reads is
 * declared, a leave share is 0 to 1, a leave row asks for a marital status the law declares, and every row posts to a
 * subtotal of the law. Throws a `Refusal`: every problem of shape at once, else the first of the others. `seen` carries
 * the rows already checked, so a row a later day leaves as it was is checked once.
 *
 * `before` is the law as it stood on the day before a write. A statutory parameter or a marital status the law
 * already left undeclared there, in a row the write leaves as it was, is not the write's: a law saved before these two
 * were asked is held for what an edit brings, never for what it does not touch.
 */
export const checkLaw = (law: Law, seen: Set<string> = new Set(), before?: Law): void => {
	const { blocks, problems } = shapeOf(law, seen);
	if (blocks === undefined || problems.length > 0)
		throw new Refusal({ message: problems.join(' ') });
	const cap = blocks.deduction_cap;
	if (cap !== undefined && (cap.raised?.share ?? 1) < cap.share)
		throw new Refusal({
			message: `${law.code}: deduction_cap.raised.share must be no lower than deduction_cap.share.`
		});
	const subtotals = new Set(subtotalChain(law.rows.subtotal).map((row) => String(row.code)));
	const backPay = blocks.conversions?.back_pay;
	if (typeof backPay === 'string' && !subtotals.has(backPay))
		throw new Refusal({
			message: `${law.code}: conversions.back_pay must be true or a subtotal of this law.`
		});
	statutoryOrder(law.rows.statutory_contribution_catalog);
	const chain = [...subtotals].join();
	const shared = settingsConstants(law.settings);
	const told = {
		employee: blocks.employee_statutory_parameters,
		entity: blocks.entity_statutory_parameters
	};
	const statusesOf = (declarations: Declarations) =>
		declarations.employee?.properties?.marital_status?.enum;
	const statuses = statusesOf(told);
	const stood =
		before === undefined
			? undefined
			: {
					employee: Option.getOrUndefined(
						declarationOf(before.settings.employee_statutory_parameters)
					),
					entity: Option.getOrUndefined(declarationOf(before.settings.entity_statutory_parameters))
				};
	/** What the law declared before the write, for a row the write leaves as it was, whatever the order of its keys. */
	const leftAs = (family: LawFamily, row: JsonObject) => {
		const was = before?.rows[family].find((one) => one.code === row.code);
		return was !== undefined && stableJson(was) === stableJson(row) ? stood : undefined;
	};
	for (const family of LAW_ROWS)
		for (const row of law.rows[family]) {
			const key = `${chain}/${textOf(family, row)}`;
			if (!seen.has(key)) {
				checkRow(family, row, subtotals);
				seen.add(key);
			}
			// on every day: the shared lookup or a declaration may lose a value on a day that leaves the row as it was
			checkReads(family, row, shared);
			const undeclared = toldTo(family, row).filter(({ of, path }) => !declared(told, of, path));
			const status =
				family === 'leave_catalog'
					? pathValue(row, 'lookup.eligibility.marital_status')
					: undefined;
			const among = (allowed: readonly Json[] | undefined) =>
				status === undefined || allowed === undefined || allowed.some((one) => one === status);
			if (undeclared.length === 0 && among(statuses)) continue;
			// what the law already had on this day, in a row the write leaves as it was, is not the write's
			const was = leftAs(family, row);
			const read = undeclared.find(({ of, path }) => was === undefined || declared(was, of, path));
			if (read !== undefined)
				throw new Refusal({
					message: `${family}: ${String(row.code)}.${read.field}: reads ${PARAMETERS}.${read.path.join('.')}, which the law does not declare${read.of === undefined ? '' : read.of === 'employee' ? ' of a person' : ' of a company'}.`
				});
			if (
				statuses !== undefined &&
				!among(statuses) &&
				(was === undefined || among(statusesOf(was)))
			)
				throw new Refusal({
					message: `${family}: ${String(row.code)}.lookup.eligibility.marital_status must be one of ${statuses.join(', ')}, the marital statuses the law declares.`
				});
		}
};

/**
 * Why a value is not what its declaration allows, if it is not: the part of JSON Schema a law declares its statutory
 * parameters in (`Declared`). `at` names the value, a parameter or a path inside one. `before` is the value the row
 * already held there: what a write leaves as it was stands, at every depth, and only what it writes is held to the
 * declaration.
 */
const disallowed = (
	declaration: Declared,
	value: Json,
	at: string,
	before?: Json
): string | undefined => {
	if (before !== undefined && stableJson(before) === stableJson(value)) return undefined;
	const types =
		typeof declaration.type === 'string' ? [declaration.type] : (declaration.type ?? []);
	const kind =
		value === null
			? 'null'
			: Array.isArray(value)
				? 'array'
				: isJsonObject(value)
					? 'object'
					: typeof value;
	if (
		types.length > 0 &&
		!types.some((type) => type === kind || (type === 'integer' && Number.isInteger(value)))
	)
		return `${at} must be ${types.join(' or ')}.`;
	if (declaration.enum !== undefined && !declaration.enum.some((one) => one === value))
		return `${at} must be one of ${declaration.enum.map(String).join(', ')}.`;
	if (typeof value === 'number') {
		if (declaration.minimum !== undefined && value < declaration.minimum)
			return `${at} must be at least ${declaration.minimum}.`;
		if (declaration.exclusiveMinimum !== undefined && value <= declaration.exclusiveMinimum)
			return `${at} must be more than ${declaration.exclusiveMinimum}.`;
		if (declaration.maximum !== undefined && value > declaration.maximum)
			return `${at} must be at most ${declaration.maximum}.`;
	}
	if (typeof value === 'string') {
		if (declaration.format === 'date' && PlainDate.parse(value) === undefined)
			return `${at} must be a date, as 2026-01-31.`;
		if (declaration.minLength !== undefined && value.length < declaration.minLength)
			return `${at} must hold at least ${declaration.minLength} characters.`;
		if (declaration.maxLength !== undefined && value.length > declaration.maxLength)
			return `${at} must hold at most ${declaration.maxLength} characters.`;
		if (declaration.pattern !== undefined && !new RegExp(declaration.pattern).test(value))
			return `${at} must match ${declaration.pattern}.`;
	}
	if (Array.isArray(value) && declaration.items !== undefined) {
		const stood = Array.isArray(before) ? before : [];
		for (const [index, item] of value.entries()) {
			const problem = disallowed(declaration.items, item, `${at}[${index}]`, stood[index]);
			if (problem !== undefined) return problem;
		}
	}
	if (isJsonObject(value)) {
		const stood = isJsonObject(before) ? before : undefined;
		const under = (name: string) => (at === '' ? name : `${at}.${name}`);
		// a value the row never held is no worse for the write; one the write takes away is
		const missing = declaration.required?.find(
			(name) => value[name] === undefined && (stood === undefined || stood[name] !== undefined)
		);
		if (missing !== undefined) return `${under(missing)} is required.`;
		const names = declaration.propertyNames?.pattern;
		const rest = declaration.additionalProperties;
		for (const [name, inner] of Object.entries(value)) {
			const held = stood?.[name];
			if (held !== undefined && stableJson(held) === stableJson(inner)) continue;
			if (names !== undefined && !new RegExp(names).test(name))
				return `${under(name)}: its name must match ${names}.`;
			const own =
				declaration.properties !== undefined && Object.hasOwn(declaration.properties, name)
					? declaration.properties[name]
					: typeof rest === 'object'
						? rest
						: undefined;
			if (own === undefined && rest === false) return `${under(name)} is not declared by the law.`;
			const problem = own === undefined ? undefined : disallowed(own, inner, under(name), held);
			if (problem !== undefined) return problem;
		}
	}
	return undefined;
};

/**
 * What dated rows tell a law of a person or of a company is what the law in force on each row's date declares
 * (`employee_statutory_parameters`, `entity_statutory_parameters`): a parameter it does not declare, and a value its
 * declaration does not allow, is refused by name with what is allowed. A row sets only the parameters it names and a
 * `null` sets none, so each value is held to its own declaration, and the declaration's `required` list of parameters
 * is asked of no single row. `before` is what the law was already told there on that day: what the row held before an
 * update, over what the rows before it said. A value the write leaves as it stood stands, so a row saved before the
 * check, a value a transfer carries into a new stint and one written under an earlier declaration are held for what
 * is written to them, never for what was already there. `law` is the code of the company's law: where none is in
 * force, nothing is declared to refuse by.
 */
export const declaredWrite = Effect.fn('payroll.declaredWrite')(function* (
	read: Reader,
	block: 'employee_statutory_parameters' | 'entity_statutory_parameters',
	rows: readonly {
		readonly law: unknown;
		readonly on: string;
		readonly values: JsonObject | null | undefined;
		readonly before?: JsonObject | null | undefined;
	}[]
) {
	const set = (values: JsonObject | null | undefined): JsonObject =>
		Object.fromEntries(Object.entries(values ?? {}).filter(([, value]) => value !== null));
	const told = rows.filter(
		(row) => typeof row.law === 'string' && Object.keys(set(row.values)).length > 0
	);
	if (told.length === 0) return;
	const laws = yield* lawsAt(
		read,
		told.map((row) => row.law)
	);
	const declarations = new Map<JsonObject, Option.Option<Declared>>();
	for (const { law: code, on, values, before } of told) {
		const law = laws(code, on);
		if (law === undefined) continue;
		const declaration = declarations.get(law.settings) ?? declarationOf(law.settings[block]);
		declarations.set(law.settings, declaration);
		const problem = disallowed(
			{
				...Option.getOrElse(declaration, (): Declared => ({ additionalProperties: false })),
				required: undefined
			},
			set(values),
			'',
			before == null ? undefined : set(before)
		);
		if (problem !== undefined) return yield* Effect.fail(new Refusal({ message: problem }));
	}
});

/** The families whose entries name a catalogue row by code: a row with entries dated on or after its removal stays. */
const ENTRY_FAMILIES = [
	'leave_catalog',
	'claim_catalog',
	'adhoc_catalog',
	'loan_catalog',
	'workplace_case_catalog',
	'work_event_catalog'
] as const satisfies readonly LawFamily[];

const firstOf = (rows: readonly Change[]): string | undefined =>
	rows.toSorted(
		(a, b) => a.effective_from.localeCompare(b.effective_from) || a.id.localeCompare(b.id)
	)[0]?.id;

/** The families whose rows post wage lines at their `subtotal`: a statutory line is no wage. */
const WAGE_FAMILIES = [
	'allowance_catalog',
	'overtime_catalog',
	'leave_catalog',
	'claim_catalog',
	'adhoc_catalog',
	'loan_catalog'
] as const satisfies readonly LawFamily[];

/**
 * The first subtotal `old`'s wage lines stand under that `next` renames, removes or moves among the others. A closed
 * payslip keeps each wage under its subtotal's code, and a scheme charged on the wages paid reads them there. Wage lines
 * stand under the first subtotal (base pay), one with a calculation of its own, `PAID_BASIC` (unpaid days and
 * undertime), the back-pay subtotal and those a catalogue row posts to. A subtotal only formulas read may move.
 */
const displaced = (old: Law, next: Law | undefined): string | undefined => {
	const before = subtotalChain(old.rows.subtotal).map((row) => String(row.code));
	const after =
		next === undefined ? [] : subtotalChain(next.rows.subtotal).map((row) => String(row.code));
	const posted = new Set<unknown>([
		before[0],
		'PAID_BASIC',
		isDynObject(old.settings.conversions) ? old.settings.conversions.back_pay : undefined,
		...old.rows.subtotal.flatMap((row) => (row.calculation == null ? [] : [row.code])),
		...WAGE_FAMILIES.flatMap((family) => old.rows[family].map((row) => row.subtotal))
	]);
	// what stands before a subtotal, among the subtotals both chains hold
	const ahead = (chain: readonly string[], other: readonly string[], code: string) =>
		chain
			.slice(0, chain.indexOf(code))
			.filter((one) => other.includes(one))
			.toSorted()
			.join();
	return before.find(
		(code) =>
			posted.has(code) &&
			(!after.includes(code) || ahead(before, after, code) !== ahead(after, before, code))
	);
};

/**
 * A write to the changes of these laws, checked. `rewrite` turns the stored changes (as
 * `lawRead` answers them) into the changes the write leaves. Each law the write touches, and no other, is folded on the
 * earliest day the write touches and at every later change date and must hold on each (`checkLaw`, against the law as
 * it stood that day before the write); its first change stays its first; no
 * catalogue code an entry dated in that span names is taken away; and once a company under the law has a closed run, no
 * subtotal wage lines stand under is renamed, removed or moved (`displaced`). A change not in force (research's, until
 * its finding is confirmed) is not checked.
 */
export const lawWrite = Effect.fn('payroll.lawWrite')(function* (
	read: Reader,
	codes: readonly string[],
	rewrite: (stored: readonly JsonObject[]) => readonly JsonObject[]
) {
	const got = yield* queryRows(read, {
		...lawRead(codes),
		entity: {
			where: { settings_code: { in: [...new Set(codes)] } },
			fields: ['id', 'settings_code'],
			limit: 10000
		}
	});
	const stored = got.jurisdiction_change ?? [];
	const next = rewrite(stored);
	const was = lawsOf(got);
	const now = lawsOf({ ...got, jurisdiction_change: next });
	const seen = new Set<string>();
	// each law's companies and the codes each entry family loses there: asked of storage once, after every law is checked
	const asked: {
		readonly entities: readonly Id<'entity'>[];
		readonly lost: ReadonlyMap<LawFamily, { readonly codes: Set<string>; readonly from: string }>;
	}[] = [];
	// each law that moves a subtotal wage lines stand under, with the first it moves: asked for a closed run once
	const moved = new Map<string, string>();
	for (const code of new Set(codes)) {
		const of = (rows: readonly JsonObject[]) =>
			rows.filter((row) => row.jurisdiction_code === code && standing(row)).map(changeOf);
		const before = of(stored);
		const after = of(next);
		const prior = new Map(before.map((row) => [row.id, row]));
		const post = new Map(after.map((row) => [row.id, row]));
		const written = [...new Set([...prior.keys(), ...post.keys()])].filter((id) => {
			const a = prior.get(id);
			const b = post.get(id);
			return (
				a === undefined ||
				b === undefined ||
				a.effective_from !== b.effective_from ||
				stableJson(a.patch) !== stableJson(b.patch)
			);
		});
		if (written.length === 0) continue;
		if (before.length > 0 && after.length > 0 && firstOf(before) !== firstOf(after))
			return yield* Effect.fail(
				new Refusal({
					message:
						'The first change of a law holds the whole law. It stays the first while later ones exist.'
				})
			);
		const from = written
			.flatMap((id) => [prior.get(id), post.get(id)])
			.flatMap((row) => (row === undefined ? [] : [row.effective_from]))
			.toSorted()[0];
		if (from === undefined) continue;
		const days = [
			...new Set([from, ...after.map((row) => row.effective_from).filter((day) => day > from)])
		].toSorted();
		const entities = idsOf(
			'entity',
			(got.entity ?? []).filter((row) => row.settings_code === code).map((row) => row.id)
		);
		// every problem of shape the law has on any of these days, in one refusal: one edit can then clear them all
		const misshapen = new Set(
			days.flatMap((day) => {
				const law = now(code, day);
				return law === undefined ? [] : shapeOf(law, seen).problems;
			})
		);
		if (misshapen.size > 0)
			return yield* Effect.fail(new Refusal({ message: [...misshapen].join(' ') }));
		// the codes each entry family loses, from the first day it loses one
		const lost = new Map<LawFamily, { readonly codes: Set<string>; readonly from: string }>();
		for (const day of days) {
			const law = now(code, day);
			const old = was(code, day);
			// ponytail: a whole fold and check per change date (a law has a handful); check only the families the
			// write touches if a save's latency shows it
			if (law !== undefined)
				yield* Effect.try({
					try: () => checkLaw(law, seen, old),
					catch: (cause) =>
						cause instanceof Refusal ? cause : new Refusal({ message: getErrorMessage(cause) })
				});
			const first = old === undefined || moved.has(code) ? undefined : displaced(old, law);
			if (first !== undefined) moved.set(code, first);
			for (const family of LAW_ROWS) {
				if (!ENTRY_FAMILIES.some((entry) => entry === family)) continue;
				const kept = new Set((law?.rows[family] ?? []).map((row) => String(row.code)));
				for (const row of old?.rows[family] ?? [])
					if (!kept.has(String(row.code))) {
						const held = lost.get(family) ?? { codes: new Set<string>(), from: day };
						lost.set(family, { codes: held.codes.add(String(row.code)), from: held.from });
					}
			}
		}
		if (lost.size > 0 && entities.length > 0) asked.push({ entities, lost });
	}
	// what closed months were worked out on keeps its shape: their wages stay under the subtotals that hold them
	const [subtotal] = [...moved.values()];
	if (
		subtotal !== undefined &&
		(yield* closedUnder(read, {
			entity_id: { is: { settings_code: { in: [...moved.keys()] } } }
		}))
	)
		return yield* Effect.fail(
			new Refusal({
				message: `${subtotal}: companies under this law have closed runs. A subtotal their pay lines stand under keeps its code and its place in the chain, as those periods were worked out.`
			})
		);
	if (asked.length > 0) {
		// ponytail: every lost code of a family is asked from the family's first lost day; ask per code if a
		// write ever takes two codes away on different days
		// one entry of each family, dated on or after the day its code went; a family that lost none asks for none
		const of = (family: (typeof ENTRY_FAMILIES)[number]) =>
			asked.map(({ entities, lost }) => ({
				entity_id: { in: [...entities] },
				catalog_code: { in: [...(lost.get(family)?.codes ?? [])] },
				since: PlainDate.unsafe(lost.get(family)?.from ?? '9999-12-31')
			}));
		const [leave = [], claim = [], adhoc = [], loan = [], cases = [], events = []] =
			ENTRY_FAMILIES.map(of);
		// one row is enough to refuse: a page, never a refusal for more rows than it holds
		const named = yield* read({
			leave_catalog_entry: {
				where: {
					or: leave.map(({ since, ...where }) => ({
						...where,
						leave_catalog_entry_day: { some: { incurred_on: { gte: since } } }
					}))
				},
				fields: ['catalog_code'],
				limit: 1
			},
			claim_catalog_entry: {
				where: {
					or: claim.map(({ since, ...where }) => ({ ...where, incurred_on: { gte: since } }))
				},
				fields: ['catalog_code'],
				limit: 1
			},
			adhoc_catalog_entry: {
				where: {
					or: adhoc.map(({ since, ...where }) => ({ ...where, incurred_on: { gte: since } }))
				},
				fields: ['catalog_code'],
				limit: 1
			},
			loan_catalog_entry: {
				where: {
					or: loan.map(({ since, ...where }) => ({
						...where,
						repayment_period: { overlaps: { from: since, to: null } }
					}))
				},
				fields: ['catalog_code'],
				limit: 1
			},
			workplace_case_catalog_entry: {
				where: {
					or: cases.map(({ since, ...where }) => ({ ...where, opened_on: { gte: since } }))
				},
				fields: ['catalog_code'],
				limit: 1
			},
			work_event: {
				where: {
					or: events.map(({ since, ...where }) => ({
						...where,
						or: [{ to: { gte: since } }, { to: { is_null: true } }]
					}))
				},
				fields: ['catalog_code'],
				limit: 1
			}
		});
		const found = Object.entries(named).flatMap(([model, page]) =>
			page.rows.slice(0, 1).map((row) => ({ model, code: row.catalog_code }))
		)[0];
		if (found !== undefined)
			return yield* Effect.fail(
				new Refusal({
					message: `${found.code}: ${found.model} rows dated on or after this change name it. Move or delete them before taking the row away.`
				})
			);
	}
});
