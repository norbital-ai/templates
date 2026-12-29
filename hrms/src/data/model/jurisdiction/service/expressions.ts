import {
	elapsedMinutes,
	intervalMinutes,
	clockWindowMinutes,
	dateWeekday,
	addWorkingDays
} from '../../roster_entry/service/time_evidence.js';
import { parse, type AnyNode, type Pattern } from 'acorn';
import { BigDecimal, DateTime, Schema } from 'effect';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { ROUNDING_MODES } from '../../../../service/contracts/+service.js';
import {
	completedMonths,
	getErrorMessage,
	isDynObject,
	isoDateMillis,
	monthEndOf,
	Refusal,
	stableJson
} from '../../../../service/foundation/+service.js';

type Args = readonly unknown[];
type Fn = (args: Args) => unknown;
const isFunction = (v: unknown): v is Fn => typeof v === 'function';
const bad = (message: string): never => {
	throw new Refusal({ message });
};
type Decimal = BigDecimal.BigDecimal;
const isDecimal = BigDecimal.isBigDecimal;
const NumberLiteral = Schema.decodeUnknownSync(Schema.TemplateLiteral([Schema.Number]));
const formatters = new Map<number, Intl.NumberFormat>();
const formatted = (value: Decimal, scale: number): string => {
	let fmt = formatters.get(scale);
	if (fmt === undefined) {
		fmt = new Intl.NumberFormat('en', {
			useGrouping: false,
			minimumFractionDigits: scale,
			maximumFractionDigits: scale,
			signDisplay: 'negative'
		});
		formatters.set(scale, fmt);
	}
	return fmt.format(NumberLiteral(BigDecimal.format(value)));
};
/** A value as text: a decimal keeps its own scale (`1.20`). */
const show = (v: unknown): string =>
	typeof v === 'string' ? v : isDecimal(v) ? formatted(v, Math.max(0, v.scale)) : String(v);
const numeric = (v: unknown): number =>
	typeof v === 'number' && Number.isFinite(v)
		? v
		: isDecimal(v)
			? BigDecimal.toNumberUnsafe(v)
			: bad('Expected an actual finite number.');
const SMALL_DECIMALS: readonly Decimal[] = Array.from({ length: 1025 }, (_, i) =>
	BigDecimal.make(BigInt(i), 0)
);
const exact = (v: unknown): Decimal => {
	if (isDecimal(v)) return v;
	if (typeof v === 'number' && Number.isFinite(v)) {
		if (Number.isInteger(v)) {
			if (v >= 0 && v <= 1024) {
				const cached = SMALL_DECIMALS[v];
				if (cached !== undefined) return cached;
			}
			if (Number.isSafeInteger(v)) return BigDecimal.make(BigInt(v), 0);
		}
		return BigDecimal.fromNumberUnsafe(v);
	}
	return bad('Expected an actual finite number.');
};
/** `a / b` rounded to `scale`: an exact quotient to 100 digits, then rounded. */
const divide = (a: Decimal, b: Decimal, scale: number, mode: BigDecimal.RoundingMode): Decimal =>
	BigDecimal.scale(BigDecimal.round(BigDecimal.divideUnsafe(a, b), { scale, mode }), scale);
const numericValue = (v: unknown): boolean =>
	(typeof v === 'number' && Number.isFinite(v)) || isDecimal(v);
const compare = (a: unknown, b: unknown): number => {
	if (typeof a === 'number' && typeof b === 'number' && !Number.isNaN(a) && !Number.isNaN(b))
		return a < b ? -1 : a > b ? 1 : 0;
	if (numericValue(a) && numericValue(b)) return BigDecimal.Order(exact(a), exact(b));
	if (
		(numericValue(a) || a === Infinity || a === -Infinity) &&
		(numericValue(b) || b === Infinity || b === -Infinity)
	)
		return a === b ? 0 : a === Infinity || b === -Infinity ? 1 : -1;
	return bad('Expected comparable numeric bounds.');
};
/** `===` as a formula means it: a decimal equals the number it is worth. */
const equal = (a: unknown, b: unknown): boolean =>
	(isDecimal(a) || isDecimal(b)) && numericValue(a) && numericValue(b)
		? BigDecimal.equals(exact(a), exact(b))
		: a === b;
/** `<` and its kin: two texts by their letters, anything else as numbers. */
const order = (a: unknown, b: unknown): number =>
	typeof a === 'string' && typeof b === 'string' ? (a < b ? -1 : a > b ? 1 : 0) : compare(a, b);
const truth = (v: unknown): boolean => (isDecimal(v) ? !BigDecimal.isZero(v) : Boolean(v));
const materialise = (v: unknown): unknown =>
	isDecimal(v)
		? BigDecimal.toNumberUnsafe(v)
		: Array.isArray(v)
			? v.map(materialise)
			: isDynObject(v)
				? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, materialise(x)]))
				: v;
const text = (v: unknown): string => (typeof v === 'string' ? v : bad('Expected actual text.'));
const list = (v: unknown): readonly unknown[] =>
	Array.isArray(v) ? v : bad('Expected an actual array.');
const object = (v: unknown): Record<string, unknown> =>
	isDynObject(v) ? v : bad('Expected an actual record.');
const dateMillis = (v: unknown): number => {
	const ms = isoDateMillis(text(v));
	return ms === undefined ? bad('Expected an actual ISO calendar date.') : ms;
};
const date = (v: unknown): string => {
	const value = text(v);
	return isoDateMillis(value) !== undefined ? value : bad('Expected an actual ISO calendar date.');
};
const blocked = new Set(['__proto__', 'prototype', 'constructor', 'caller', 'callee', 'arguments']);
const property = (v: unknown, key: string): unknown => {
	if (blocked.has(key)) return bad(`Property ${key} is unavailable.`);
	if (Array.isArray(v) || typeof v === 'string') {
		if (key === 'length') return v.length;
		if (/^\d+$/.test(key)) return v[Number(key)];
	}
	if (isDynObject(v) && Object.hasOwn(v, key)) return v[key];
	return bad(`Missing or unavailable field ${key}.`);
};
const path = (v: unknown, key: string, fallback: unknown): unknown => {
	let value = v;
	for (const part of key.split('.')) {
		if (blocked.has(part)) return bad('Unsafe property path.');
		if (!isDynObject(value) || !Object.hasOwn(value, part)) return fallback;
		value = value[part];
	}
	return value;
};

let steps = 0;
/**
 * Counts a call or a turn of a loop. A run-wide check reads every payslip's lines: a thousand payslips stay well inside;
 * a runaway loop stops in well under a second.
 */
const tick = (): void => {
	if (++steps > 1_000_000) bad('Expression exceeded its 1,000,000 operation limit.');
};
const call = (value: unknown, args: Args): unknown => {
	tick();
	return isFunction(value) ? value(args) : bad('Only declared pure functions can be called.');
};

/*
 * The language of a law's formulas: these operators, methods and built-ins, and the syntax `Formula.compile` knows.
 * There is no second list. A save and a run read a formula by the same tables, so what one lacks the other does too.
 */
const same = (a: unknown, b: unknown): boolean => (a == null && b == null) || equal(a, b);
const BINARY: Readonly<Record<string, (a: unknown, b: unknown) => unknown>> = {
	'+': (a, b) =>
		typeof a === 'string' || typeof b === 'string'
			? show(a) + show(b)
			: BigDecimal.sum(exact(a), exact(b)),
	'-': (a, b) => BigDecimal.subtract(exact(a), exact(b)),
	'*': (a, b) => BigDecimal.multiply(exact(a), exact(b)),
	'/': (a, b) => {
		const divisor = exact(b);
		if (BigDecimal.isZero(divisor)) return bad('Division by zero.');
		const dividend = exact(a);
		if (BigDecimal.isZero(dividend)) return SMALL_DECIMALS[0];
		return divide(dividend, divisor, 24, 'half-from-zero');
	},
	'%': (a, b) => numeric(a) % numeric(b),
	'===': equal,
	'!==': (a, b) => !equal(a, b),
	'==': same,
	'!=': (a, b) => !same(a, b),
	'<': (a, b) => order(a, b) < 0,
	'<=': (a, b) => order(a, b) <= 0,
	'>': (a, b) => order(a, b) > 0,
	'>=': (a, b) => order(a, b) >= 0
};
const operator = (name: string) => BINARY[name] ?? bad(`Operator ${name} is unavailable.`);

type Methods<Value> = Readonly<Record<string, (value: Value, args: Args) => unknown>>;
type List = readonly unknown[];
const each = (value: List, callback: unknown) => (item: unknown, index: number) =>
	call(callback, [item, index, value]);
const holds = (value: List, callback: unknown) => (item: unknown, index: number) =>
	truth(call(callback, [item, index, value]));
const LIST: Methods<List> = {
	map: (value, [callback]) => value.map(each(value, callback)),
	filter: (value, [callback]) => value.filter(holds(value, callback)),
	flatMap: (value, [callback]) => value.flatMap(each(value, callback)),
	find: (value, [callback]) => value.find(holds(value, callback)),
	some: (value, [callback]) => value.some(holds(value, callback)),
	every: (value, [callback]) => value.every(holds(value, callback)),
	reduce: (value, args) =>
		args.length < 2
			? bad('Reduce requires an explicit initial value.')
			: value.reduce((acc, item, index) => call(args[0], [acc, item, index, value]), args[1]),
	includes: (value, [wanted]) => value.some((item) => equal(item, wanted)),
	indexOf: (value, [wanted]) => value.findIndex((item) => equal(item, wanted)),
	join: (value, [between]) => value.join(between === undefined ? ',' : text(between)),
	slice: (value, [from, to]) =>
		value.slice(from === undefined ? 0 : numeric(from), to === undefined ? undefined : numeric(to)),
	at: (value, [index]) => value.at(numeric(index)),
	concat: (value, args) => value.concat(...args),
	toSorted: (value, [callback]) =>
		value.toSorted((a, b) =>
			callback === undefined ? show(a).localeCompare(show(b)) : numeric(call(callback, [a, b]))
		)
};
const TEXT: Methods<string> = {
	substring: (value, [from, to]) =>
		value.substring(numeric(from), to === undefined ? undefined : numeric(to)),
	slice: (value, [from, to]) =>
		value.slice(numeric(from), to === undefined ? undefined : numeric(to)),
	split: (value, [between]) => value.split(text(between)),
	trim: (value) => value.trim(),
	toUpperCase: (value) => value.toUpperCase(),
	includes: (value, [part]) => value.includes(text(part)),
	startsWith: (value, [part]) => value.startsWith(text(part)),
	endsWith: (value, [part]) => value.endsWith(text(part)),
	padStart: (value, [length, fill]) =>
		value.padStart(Math.min(10000, numeric(length)), fill === undefined ? ' ' : text(fill))
};
const NUMBER: Methods<unknown> = {
	toFixed: (value, [places]) => {
		const scale = places === undefined ? 0 : numeric(places);
		if (!Number.isInteger(scale) || scale < 0 || scale > 12)
			bad('Fixed decimal formatting supports 0–12 places.');
		return formatted(exact(value), scale);
	}
};
const method = (value: unknown, name: string, args: Args): unknown => {
	tick();
	const [list, string, number] = [LIST[name], TEXT[name], NUMBER[name]];
	if (Array.isArray(value) && list !== undefined) return list(value, args);
	if (typeof value === 'string' && string !== undefined) return string(value, args);
	if (numericValue(value) && number !== undefined) return number(value, args);
	return call(property(value, name), args);
};

const groupKey = (row: unknown, by: unknown): string => {
	const key = show(path(row, text(by), undefined));
	return blocked.has(key) ? bad('Unsafe group key.') : key;
};
const addMonths = (day: unknown, months: number): string => {
	if (!Number.isInteger(months)) throw new RangeError(`${months} is not a whole number of months`);
	return DateTime.formatIsoDate(DateTime.add(DateTime.makeUnsafe(date(day)), { months }));
};
/** The key a law writes as `occurrence_key([...])`: these parts, hashed. */
export const occurrenceKey = (parts: readonly Schema.Json[]): string =>
	bytesToHex(sha256(new TextEncoder().encode(stableJson(parts))));

const whole = (v: unknown, mode: 'floor' | 'ceil' | 'to-zero'): Decimal =>
	BigDecimal.scale(BigDecimal.round(exact(v), { scale: 0, mode }), 0);
const roundMode = (v: unknown): 'HALF_UP' | 'HALF_EVEN' | 'UP' | 'DOWN' | 'TRUNCATE' =>
	v === 'HALF_UP' || v === 'HALF_EVEN' || v === 'UP' || v === 'DOWN' || v === 'TRUNCATE'
		? v
		: bad('Unknown rounding mode.');
/** What a name no formula binds stands for: `round`, or a member of a namespace, `Math.max`. */
const BUILTINS: Readonly<Record<string, Fn | number | undefined>> = {
	elapsed_minutes: (a) => elapsedMinutes(a[0], a[1]),
	interval_minutes: (a) => intervalMinutes(a[0], a[1]),
	clock_window_minutes: (a) => clockWindowMinutes(a[0], text(a[1]), text(a[2]), text(a[3]), a[4]),
	weekday: (a) => dateWeekday(date(a[0])),
	add_working_days: (a) =>
		addWorkingDays(
			date(a[0]),
			numeric(a[1]),
			list(a[2]),
			list(a[3]).map(numeric),
			list(a[4] ?? []).map(date)
		),
	occurrence_key: (a) => occurrenceKey(Schema.decodeUnknownSync(Schema.Array(Schema.Json))(a[0])),
	divide_round: (a) => {
		const scale = numeric(a[2]);
		if (!Number.isInteger(scale) || scale < 0 || scale > 12)
			bad('Division rounding requires an explicit scale from 0 to 12.');
		return divide(exact(a[0]), exact(a[1]), scale, ROUNDING_MODES[roundMode(a[3])]);
	},
	sum: (a) => BigDecimal.sumAll(list(a[0]).map(exact)),
	round: (a) => {
		const step = a[1] === undefined ? BigDecimal.make(1n, 0) : exact(a[1]);
		if (!BigDecimal.isPositive(step)) bad('Rounding step must be positive.');
		const mode = a[2] === undefined ? 'HALF_UP' : roundMode(a[2]);
		return BigDecimal.multiply(divide(exact(a[0]), step, 0, ROUNDING_MODES[mode]), step);
	},
	get: (a) => path(a[0], text(a[1]), null) ?? a[2] ?? null,
	clamp: (a) => (compare(a[0], a[1]) < 0 ? a[1] : compare(a[0], a[2]) > 0 ? a[2] : a[0]),
	sum_field: (a) => BigDecimal.sumAll(list(a[0]).map((v) => exact(path(v, text(a[1]), undefined)))),
	group_sum: (a) => {
		const result: Record<string, Decimal> = {};
		for (const v of list(a[0])) {
			const key = groupKey(v, a[1]);
			result[key] = BigDecimal.sum(
				result[key] ?? BigDecimal.make(0n, 0),
				exact(path(v, text(a[2]), undefined))
			);
		}
		return result;
	},
	group_by: (a) => {
		const result: Record<string, unknown[]> = {};
		for (const v of list(a[0])) (result[groupKey(v, a[1])] ??= []).push(v);
		return result;
	},
	first: (a) => list(a[0])[0] ?? null,
	add_days: (a) =>
		DateTime.formatIsoDate(DateTime.add(DateTime.makeUnsafe(date(a[0])), { days: numeric(a[1]) })),
	add_months: (a) => addMonths(a[0], numeric(a[1])),
	add_years: (a) => addMonths(a[0], 12 * numeric(a[1])),
	month_start: (a) => `${date(a[0]).slice(0, 7)}-01`,
	month_end: (a) => monthEndOf(date(a[0]).slice(0, 7)),
	age_on: (a) => Math.floor(completedMonths(date(a[0]), date(a[1])) / 12),
	calendar_completed_months: (a) => completedMonths(date(a[0]), date(a[1])),
	calendar_distance_days: (a) => Math.trunc((dateMillis(a[1]) - dateMillis(a[0])) / 86_400_000),
	bracket: (a) => {
		const value = exact(a[0]),
			bands = list(a[1]);
		for (const b of bands) {
			const row = object(b);
			if (row.up_to == null || BigDecimal.isLessThanOrEqualTo(value, exact(row.up_to)))
				return property(row, Object.hasOwn(row, 'rate') ? 'rate' : 'amount');
		}
		return bad('Bracket table does not cover its input.');
	},
	ladder: (a) => {
		let previous = BigDecimal.make(0n, 0),
			total = BigDecimal.make(0n, 0);
		const value = exact(a[0]);
		if (BigDecimal.isNegative(value)) bad('Progressive base must be nonnegative.');
		for (const b of list(a[1])) {
			const row = object(b),
				end = row.up_to == null ? value : exact(row.up_to);
			if (BigDecimal.isLessThan(end, previous)) bad('Progressive thresholds must increase.');
			const upper = BigDecimal.isLessThan(value, end) ? value : end,
				slice = BigDecimal.subtract(upper, previous);
			if (BigDecimal.isPositive(slice))
				total = BigDecimal.sum(total, BigDecimal.multiply(slice, exact(row.rate)));
			if (BigDecimal.isLessThanOrEqualTo(value, end)) return total;
			previous = end;
		}
		return bad('Progressive table does not cover its input.');
	},
	Number: (a) => numeric(typeof a[0] === 'string' ? Number(a[0]) : a[0]),
	String: (a) => show(a[0]),
	Infinity,
	undefined,
	'Math.min': (a) =>
		a.length === 0 ? Infinity : a.reduce((best, v) => (compare(best, v) <= 0 ? best : v)),
	'Math.max': (a) =>
		a.length === 0 ? -Infinity : a.reduce((best, v) => (compare(best, v) >= 0 ? best : v)),
	'Math.abs': (a) => BigDecimal.abs(exact(a[0])),
	'Math.floor': (a) => whole(a[0], 'floor'),
	'Math.ceil': (a) => whole(a[0], 'ceil'),
	'Math.trunc': (a) => whole(a[0], 'to-zero'),
	'Math.round': (a) => Math.round(numeric(a[0])),
	'Object.entries': (a) => Object.entries(object(a[0])),
	'Object.values': (a) => Object.values(object(a[0])),
	'Object.keys': (a) => Object.keys(object(a[0])),
	'Object.fromEntries': (a) =>
		Object.fromEntries(
			list(a[0]).map((v) => {
				const pair = list(v);
				const key = text(pair[0]);
				if (blocked.has(key)) bad('Unsafe object key.');
				return [key, pair[1]];
			})
		),
	'Object.hasOwn': (a) => Object.hasOwn(object(a[0]), text(a[1])),
	'Array.isArray': (a) => Array.isArray(a[0])
};

/** The names in reach at a place of a formula: what each holds as it runs, or what is known of each as it is read. */
class Scope<T> {
	readonly names = new Map<string, T>();
	constructor(readonly parent?: Scope<T>) {}
	/** The nearest names that hold this one. */
	holding(name: string): Map<string, T> | undefined {
		let scope: Scope<T> | undefined = this;
		while (scope !== undefined && !scope.names.has(name)) scope = scope.parent;
		return scope?.names;
	}
}
type Env = Scope<unknown>;
type Run = (env: Env) => unknown;
/** What is known of a name before a formula runs: whether it may be assigned, and the path of `ctx` it holds. */
type Known = { readonly constant: boolean; readonly path: string };
/** The owner of a path the source does not say: a callback's parameter, a worked-out value. */
export const UNNAMED = '?';
const step = (owner: string, name: string): string => (owner === '' ? name : `${owner}.${name}`);
/** The name a property is plainly written by: `a.name`, `a['name']`, `{ name: … }`. */
const nameOf = (key: AnyNode, computed: boolean): string | undefined => {
	const name =
		!computed && key.type === 'Identifier'
			? key.name
			: key.type === 'Literal'
				? String(key.value)
				: undefined;
	return name !== undefined && blocked.has(name) ? bad(`Property ${name} is unavailable.`) : name;
};
/** Whether a statement always ends in an answer or a refusal. */
const answers = (node: AnyNode | null | undefined): boolean => {
	switch (node?.type) {
		case 'ReturnStatement':
		case 'ThrowStatement':
			return true;
		case 'IfStatement':
			return answers(node.consequent) && answers(node.alternate);
		case 'Program':
		case 'BlockStatement':
			return answers(node.body.at(-1));
		default:
			return false;
	}
};
class Returned {
	constructor(readonly value: unknown) {}
}
const CONTINUE = Symbol('continue');

/** A formula read once: what it reads of `ctx`, and the work it does. Syntax it has no arm for is refused by name. */
class Formula {
	/**
	 * The paths the source reads of `ctx`, each as far as it is plainly named (`lookup`, `lookup.bands`), by a member, a
	 * `get` or a name bound to one, and whether the value must be there: false where it is read with `get` or tested
	 * for absence (`??`, `||`, `?.`, `== null`). A path whose owner is not named starts at `UNNAMED`.
	 */
	readonly reads = new Map<string, boolean>();
	readonly run: Run;
	/** The names it gives values of its own records, and those it calls that are no method: `row.total()` of `{ total }`. */
	private readonly given = new Set<string>();
	private readonly called = new Set<string>();
	constructor(source: string) {
		if (source.length > 65536) bad('An expression exceeds the 64 KiB source limit.');
		const tree = parse(source, {
			ecmaVersion: 2022,
			sourceType: 'script',
			allowReturnOutsideFunction: true
		});
		if (!answers(tree)) bad('Expression must explicitly return its result.');
		const scope = new Scope<Known>();
		scope.names.set('ctx', { constant: true, path: '' });
		this.run = this.compile(tree, scope);
		for (const name of this.called)
			if (!this.given.has(name)) bad(`Method ${name} is unavailable.`);
	}
	private read(path: string, required: boolean): void {
		if (!required || !this.reads.has(path)) this.reads.set(path, required);
	}
	/** The path of `ctx` an expression holds. */
	private pathOf(node: AnyNode, scope: Scope<Known>): string {
		switch (node.type) {
			case 'Identifier':
				return scope.holding(node.name)?.get(node.name)?.path ?? UNNAMED;
			case 'ChainExpression':
				return this.pathOf(node.expression, scope);
			case 'LogicalExpression':
				return node.operator === '&&' ? UNNAMED : this.pathOf(node.left, scope);
			case 'MemberExpression': {
				const name = nameOf(node.property, node.computed);
				return name === undefined ? UNNAMED : step(this.pathOf(node.object, scope), name);
			}
			case 'CallExpression': {
				const [owner, at] = node.arguments;
				return node.callee.type === 'Identifier' &&
					node.callee.name === 'get' &&
					owner !== undefined &&
					at?.type === 'Literal' &&
					typeof at.value === 'string'
					? step(this.pathOf(owner, scope), at.value)
					: UNNAMED;
			}
			default:
				return UNNAMED;
		}
	}
	/** Binds a pattern's names, each to the path of `ctx` it holds, and answers what gives them their values. */
	private bind(
		pattern: Pattern,
		path: string,
		scope: Scope<Known>,
		constant: boolean
	): (value: unknown, env: Env) => void {
		switch (pattern.type) {
			case 'Identifier': {
				const { name } = pattern;
				if (scope.names.has(name)) bad(`Duplicate binding ${name}.`);
				scope.names.set(name, { constant, path });
				return (value, env) => void env.names.set(name, value);
			}
			case 'ObjectPattern': {
				const parts = pattern.properties.map((part) => {
					const key = part.type === 'Property' ? nameOf(part.key, part.computed) : undefined;
					if (part.type !== 'Property' || key === undefined)
						return bad('Unsupported local binding.');
					this.read(step(path, key), true);
					return { key, give: this.bind(part.value, step(path, key), scope, constant) };
				});
				return (value, env) => {
					for (const { key, give } of parts) give(property(value, key), env);
				};
			}
			case 'ArrayPattern': {
				const parts = pattern.elements.map((part) =>
					part === null ? undefined : this.bind(part, UNNAMED, scope, constant)
				);
				return (value, env) => {
					const values = list(value);
					for (const [index, give] of parts.entries()) give?.(values[index], env);
				};
			}
			default:
				return bad('Unsupported local binding.');
		}
	}
	/** The items of a call or a list, a spread one's in its place. */
	private items(nodes: readonly (AnyNode | null)[], scope: Scope<Known>): (env: Env) => Args {
		const parts = nodes.map((node) => {
			if (node === null) return bad('A list cannot skip an item.');
			const spread = node.type === 'SpreadElement';
			return { spread, run: this.compile(spread ? node.argument : node, scope) };
		});
		return (env) => {
			const items: unknown[] = [];
			for (const { spread, run } of parts)
				if (spread) items.push(...list(run(env)));
				else items.push(run(env));
			return items;
		};
	}
	private compile(node: AnyNode, scope: Scope<Known>): Run {
		switch (node.type) {
			case 'Literal': {
				const { value } = node;
				if (node.regex !== undefined || node.bigint !== undefined)
					bad('Regular expression and bigint literals are unavailable.');
				return () => value;
			}
			case 'Identifier': {
				const { name } = node;
				if (scope.holding(name) !== undefined) return (env) => env.holding(name)?.get(name);
				return this.builtin(name);
			}
			case 'Program':
			case 'BlockStatement': {
				const inner = new Scope(scope);
				const body = node.body.map((one) => this.compile(one, inner));
				return (env) => {
					const local = new Scope(env);
					for (const run of body) {
						const result = run(local);
						if (result instanceof Returned || result === CONTINUE) return result;
					}
					return undefined;
				};
			}
			case 'ExpressionStatement':
				return this.compile(node.expression, scope);
			case 'ReturnStatement': {
				const run = node.argument == null ? undefined : this.compile(node.argument, scope);
				return (env) => new Returned(run?.(env));
			}
			case 'ThrowStatement': {
				const run = this.compile(node.argument, scope);
				return (env) => bad(show(run(env)));
			}
			case 'ContinueStatement':
				return () => CONTINUE;
			case 'VariableDeclaration': {
				const items = node.declarations.map(({ id, init }) => {
					const run = init == null ? undefined : this.compile(init, scope);
					const path = init == null ? UNNAMED : this.pathOf(init, scope);
					return { run, give: this.bind(id, path, scope, node.kind === 'const') };
				});
				return (env) => {
					for (const { run, give } of items) give(run?.(env), env);
				};
			}
			case 'IfStatement':
			case 'ConditionalExpression': {
				const test = this.compile(node.test, scope);
				const yes = this.compile(node.consequent, scope);
				const no = node.alternate == null ? undefined : this.compile(node.alternate, scope);
				return (env) => (truth(test(env)) ? yes(env) : no?.(env));
			}
			case 'LogicalExpression': {
				const { operator: joined } = node;
				if (joined !== '&&') this.read(this.pathOf(node.left, scope), false);
				const left = this.compile(node.left, scope);
				const right = this.compile(node.right, scope);
				return (env) => {
					const value = left(env);
					const settled =
						joined === '&&' ? !truth(value) : joined === '||' ? truth(value) : value != null;
					return settled ? value : right(env);
				};
			}
			case 'BinaryExpression': {
				if (node.right.type === 'Literal' && node.right.value === null)
					this.read(this.pathOf(node.left, scope), false);
				const work = operator(node.operator);
				const left = this.compile(node.left, scope);
				const right = this.compile(node.right, scope);
				return (env) => work(left(env), right(env));
			}
			case 'UnaryExpression': {
				const run = this.compile(node.argument, scope);
				switch (node.operator) {
					case '!':
						return (env) => !truth(run(env));
					case '-':
						return (env) => BigDecimal.negate(exact(run(env)));
					case '+':
						return (env) => numeric(run(env));
					case 'typeof':
						return (env) => {
							const value = run(env);
							return isDecimal(value) ? 'number' : typeof value;
						};
					default:
						return bad(`Unary ${node.operator} is unavailable.`);
				}
			}
			case 'MemberExpression': {
				const name = nameOf(node.property, node.computed);
				if (node.object.type === 'Identifier' && scope.holding(node.object.name) === undefined)
					return this.builtin(`${node.object.name}.${name}`);
				const owner = this.pathOf(node.object, scope);
				if (name === undefined && CLOSED.includes(owner))
					bad(`ctx${owner === '' ? '' : `.${owner}`} is read by name, never by a worked-out key.`);
				if (node.optional) this.read(owner, false);
				this.read(this.pathOf(node, scope), true);
				const object = this.compile(node.object, scope);
				const key = name === undefined ? this.compile(node.property, scope) : () => name;
				return (env) => {
					const value = object(env);
					return node.optional && value == null ? undefined : property(value, show(key(env)));
				};
			}
			case 'ChainExpression':
				return this.compile(node.expression, scope);
			case 'CallExpression': {
				const { callee } = node;
				const args = this.items(node.arguments, scope);
				this.read(this.pathOf(node, scope), false);
				if (
					callee.type !== 'MemberExpression' ||
					(callee.object.type === 'Identifier' && scope.holding(callee.object.name) === undefined)
				) {
					const work = this.compile(callee, scope);
					return (env) => call(work(env), args(env));
				}
				const name = nameOf(callee.property, callee.computed);
				if (name === undefined) return bad('A method is called by its name.');
				if (![LIST, TEXT, NUMBER].some((own) => Object.hasOwn(own, name))) this.called.add(name);
				if (callee.optional) this.read(this.pathOf(callee.object, scope), false);
				const object = this.compile(callee.object, scope);
				return (env) => {
					const given = args(env);
					const value = object(env);
					return callee.optional && value == null ? undefined : method(value, name, given);
				};
			}
			case 'ArrayExpression':
				return this.items(node.elements, scope);
			case 'ObjectExpression': {
				const parts = node.properties.map((part) => {
					if (part.type === 'SpreadElement')
						return { key: undefined, run: this.compile(part.argument, scope) };
					const key = nameOf(part.key, part.computed);
					if (key === undefined || part.kind !== 'init' || part.method)
						return bad('An object holds plainly named values.');
					this.given.add(key);
					return { key, run: this.compile(part.value, scope) };
				});
				return (env) => {
					const result: Record<string, unknown> = {};
					for (const { key, run } of parts)
						if (key === undefined) Object.assign(result, object(run(env)));
						else result[key] = run(env);
					return result;
				};
			}
			case 'ArrowFunctionExpression': {
				if (node.async) bad('Async expressions are unavailable.');
				const inner = new Scope(scope);
				const params = node.params.map((param) => this.bind(param, UNNAMED, inner, true));
				const body = this.compile(node.body, inner);
				const block = node.body.type === 'BlockStatement';
				return (env): Fn =>
					(args) => {
						const local = new Scope(env);
						for (const [index, give] of params.entries()) give(args[index], local);
						const result = body(local);
						return result instanceof Returned ? result.value : block ? undefined : result;
					};
			}
			case 'AssignmentExpression': {
				const name = node.left.type === 'Identifier' ? node.left.name : undefined;
				const known = name === undefined ? undefined : scope.holding(name)?.get(name);
				if (name === undefined || known === undefined)
					return bad('Only local variables can be assigned.');
				if (known.constant) return bad(`Cannot assign constant ${name}.`);
				const run = this.compile(node.right, scope);
				const work = node.operator === '=' ? undefined : operator(node.operator.slice(0, -1));
				return (env) => {
					const right = run(env);
					const names = env.holding(name);
					const value = work === undefined ? right : work(names?.get(name), right);
					names?.set(name, value);
					return value;
				};
			}
			case 'ForOfStatement': {
				const [item] = node.left.type === 'VariableDeclaration' ? node.left.declarations : [];
				if (node.left.type !== 'VariableDeclaration' || item === undefined)
					return bad('For-of requires a declared local.');
				const values = this.compile(node.right, scope);
				const inner = new Scope(scope);
				const give = this.bind(item.id, UNNAMED, inner, node.left.kind === 'const');
				const body = this.compile(node.body, inner);
				return (env) => {
					for (const value of list(values(env))) {
						tick();
						const local = new Scope(env);
						give(value, local);
						const result = body(local);
						if (result instanceof Returned) return result;
					}
					return undefined;
				};
			}
			case 'ForStatement': {
				const inner = new Scope(scope);
				const init = node.init == null ? undefined : this.compile(node.init, inner);
				const test = node.test == null ? undefined : this.compile(node.test, inner);
				const update = node.update == null ? undefined : this.compile(node.update, inner);
				const body = this.compile(node.body, inner);
				return (env) => {
					const local = new Scope(env);
					init?.(local);
					while (test === undefined || truth(test(local))) {
						tick();
						const result = body(local);
						if (result instanceof Returned) return result;
						update?.(local);
					}
					return undefined;
				};
			}
			default:
				return bad(`Syntax ${node.type} is unavailable.`);
		}
	}
	private builtin(name: string): Run {
		if (!Object.hasOwn(BUILTINS, name)) bad(`${name} is not available here.`);
		const value = BUILTINS[name];
		return () => value;
	}
}
/** What a row must declare before it reads it, so a formula names it plainly: `ctx` itself, its reads, its subtotals. */
const CLOSED = ['', 'reads', 'subtotals'];

// a law's formulas repeat for every person of a run: each is read once while a guest lives, up to so many
const CACHED_SOURCES = 10_000;
const formulas = new Map<string, Formula>();
const formulaOf = (source: string): Formula => {
	const held = formulas.get(source);
	if (held !== undefined) return held;
	const formula = new Formula(source);
	if (formulas.size >= CACHED_SOURCES) formulas.clear();
	formulas.set(source, formula);
	return formula;
};
/** What a source reads of `ctx` (`Formula.reads`). A source that is no formula is refused, with what is wrong with it. */
export const contextReads = (source: string): ReadonlyMap<string, boolean> =>
	formulaOf(source).reads;
export const evaluate = (source: string, context: object, field: string): unknown => {
	try {
		steps = 0;
		const env: Env = new Scope();
		env.names.set('ctx', context);
		const result = formulaOf(source).run(env);
		return materialise(result instanceof Returned ? result.value : undefined);
	} catch (error) {
		throw new Refusal({ message: `${field}: ${getErrorMessage(error)}`, detail: source });
	}
};
