import { PlainDate, type Id, type Json } from '@norbital-ai/fuselage/pure';

export type { Json };
export type JsonObject = { readonly [key: string]: Json };
type DynObject = Record<string, unknown>;

const isScaledBigDecimal = (v: unknown): v is { readonly value: bigint; readonly scale: number } =>
	typeof v === 'object' &&
	v !== null &&
	'~effect/BigDecimal' in v &&
	'value' in v &&
	typeof v.value === 'bigint' &&
	'scale' in v &&
	typeof v.scale === 'number';

const scaledBigDecimalToNumber = (d: {
	readonly value: bigint;
	readonly scale: number;
}): number => {
	if (d.value === 0n) return 0;
	const negative = d.value < 0n;
	const digits = (negative ? -d.value : d.value).toString();
	const prefix = negative ? '-' : '';
	if (d.scale === 0) return Number(`${prefix}${digits}`);
	if (d.scale < 0) return Number(`${prefix}${digits}e${-d.scale}`);
	return Number(`${prefix}${digits}e-${d.scale}`);
};

export const isJsonObject = (v: unknown): v is JsonObject =>
	typeof v === 'object' && v !== null && !Array.isArray(v);

export const isDynObject = (v: unknown): v is DynObject =>
	typeof v === 'object' && v !== null && !Array.isArray(v) && !isScaledBigDecimal(v);

const isJsonValue = (v: unknown): v is Json => {
	if (v === null || typeof v === 'string' || typeof v === 'boolean') return true;
	if (typeof v === 'number') return Number.isFinite(v);
	if (Array.isArray(v)) return v.every(isJsonValue);
	if (typeof v === 'object') return Object.values(v).every(isJsonValue);
	return false;
};

const isValidatedJsonObject = (v: unknown): v is JsonObject =>
	isJsonObject(v) && Object.values(v).every(isJsonValue);

export const jsonObject = (value: unknown): JsonObject => {
	const converted = jsonValues(value);
	if (!isValidatedJsonObject(converted)) throw new TypeError('Expected a JSON object.');
	return converted;
};

/** The objects a list holds, where the value is one. */
export const objectsOf = (value: unknown): readonly JsonObject[] =>
	Array.isArray(value) ? value.filter(isJsonObject) : [];

export class Refusal extends Error {
	readonly _tag = 'Refusal' as const;
	readonly detail: string | undefined;
	constructor(args: { readonly message: string; readonly detail?: string | undefined }) {
		super(args.message);
		this.name = 'Refusal';
		this.detail = args.detail;
	}
}

export const numberOf = (value: unknown): number | null =>
	isScaledBigDecimal(value)
		? scaledBigDecimalToNumber(value)
		: typeof value === 'number' && Number.isFinite(value)
			? value
			: typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))
				? Number(value)
				: null;

// a model's decimal field reads as its exact text; the engine computes on numbers
const DECIMAL_FACTS = [
	'amount',
	'quantity',
	'basic_earnings',
	'gross_earnings',
	'net_pay',
	'total_deductions',
	'employer_cost',
	'employee_statutory',
	'tax_withheld'
] as const;
const DECIMAL_FIELDS = new Set<string>(DECIMAL_FACTS);
const DECIMAL_TEXT = /^-?\d+(\.\d+)?$/;

// only a column typed as text is a decimal's exact text; a JSON value under the same name stays what it is
type Fact<V> = [V] extends [string | null | undefined]
	? V extends string
		? number
		: V
	: Calculated<V>;

/** A read row as the calculation holds it (`jsonValues`): the model's own row, its decimal facts as numbers. */
export type Calculated<T> = T extends string | number | boolean | null | undefined
	? T
	: T extends readonly (infer Item)[]
		? readonly Calculated<Item>[]
		: T extends object
			? {
					readonly [K in keyof T]: K extends (typeof DECIMAL_FACTS)[number]
						? Fact<T[K]>
						: Calculated<T[K]>;
				}
			: T;

/** Whether `value` and its nested objects/arrays hold decimal facts as numbers rather than decimal text. */
const factsAreNumbers = (value: unknown): boolean => {
	if (Array.isArray(value)) return value.every(factsAreNumbers);
	if (!isDynObject(value)) return true;
	return Object.entries(value).every(
		([k, v]) =>
			(!DECIMAL_FIELDS.has(k) || typeof v !== 'string' || !DECIMAL_TEXT.test(v)) &&
			factsAreNumbers(v)
	);
};

/** A read's roots as the calculation holds them: each root's rows typed as its read layer, decimal facts as numbers. */
export type CalculatedRoots<Answer> = {
	readonly [C in keyof Answer]: Answer[C] extends { readonly rows: infer Rows }
		? Calculated<Rows>
		: never;
};

/**
 * `copies` are the calculation's copies of an answer's rows, read by read, checked: their decimal facts are numbers, and
 * nothing else in a copy differs from its row.
 */
export const calculated = <Answer>(copies: unknown): copies is CalculatedRoots<Answer> =>
	isDynObject(copies) &&
	Object.values(copies).every((rows) => Array.isArray(rows) && rows.every(factsAreNumbers));

export const jsonValues = (value: unknown): unknown => {
	if (typeof value !== 'object' || value === null) return value;
	if (isScaledBigDecimal(value)) return scaledBigDecimalToNumber(value);
	if (Array.isArray(value)) {
		let copy: unknown[] | undefined;
		for (let i = 0; i < value.length; i++) {
			const item = value[i];
			const next = jsonValues(item);
			if (next !== item) {
				if (copy === undefined) copy = value.slice(0, i);
				copy.push(next);
			} else if (copy !== undefined) {
				copy.push(item);
			}
		}
		return copy ?? value;
	}
	if (!isDynObject(value)) return value;
	let copy: Record<string, unknown> | undefined;
	for (const key in value) {
		if (!Object.hasOwn(value, key)) continue;
		const item = value[key];
		const next =
			DECIMAL_FIELDS.has(key) && typeof item === 'string' && DECIMAL_TEXT.test(item)
				? Number(item)
				: jsonValues(item);
		if (next !== item) {
			if (copy === undefined) {
				copy = {};
				for (const prev in value) {
					if (prev === key) break;
					if (Object.hasOwn(value, prev)) copy[prev] = value[prev];
				}
			}
			copy[key] = next;
		} else if (copy !== undefined) {
			copy[key] = item;
		}
	}
	return copy ?? value;
};

const sortValue = (value: unknown): unknown =>
	Array.isArray(value)
		? value.map(sortValue)
		: isDynObject(value)
			? Object.fromEntries(
					Object.keys(value)
						.sort()
						.map((k) => [k, sortValue(value[k])])
				)
			: value;

export const stableJson = (value: unknown): string => JSON.stringify(sortValue(jsonValues(value)));

export const getErrorMessage = (error: unknown): string =>
	error instanceof Error
		? error.message
		: isDynObject(error) && typeof error.message === 'string'
			? error.message
			: String(error);

const daysInCalendarMonth = (year: number, month: number): number =>
	new Date(Date.UTC(year, month, 0)).getUTCDate();

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

/** Validates an ISO calendar date (`YYYY-MM-DD`) and returns its UTC epoch milliseconds, or `undefined` if invalid. */
export const isoDateMillis = (value: string): number | undefined => {
	if (!ISO_DATE.test(value)) return undefined;
	const year = Number(value.slice(0, 4));
	const month = Number(value.slice(5, 7));
	const day = Number(value.slice(8, 10));
	if (month < 1 || month > 12 || day < 1 || day > daysInCalendarMonth(year, month))
		return undefined;
	return Date.UTC(year, month - 1, day);
};

export const isIsoDate = (value: string): boolean => isoDateMillis(value) !== undefined;

export const monthEndOf = (ym: string): PlainDate => {
	const last = daysInCalendarMonth(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)));
	return PlainDate.unsafe(`${ym}-${String(last).padStart(2, '0')}`);
};

export const addDays = (day: string, days: number): PlainDate =>
	PlainDate.addDays(PlainDate.unsafe(day), days);

/** So many months on, the day kept inside its month. */
export const addMonths = (day: string, months: number): PlainDate => {
	const valid = PlainDate.unsafe(day);
	const y = Number(valid.slice(0, 4));
	const m = Number(valid.slice(5, 7));
	const d = Number(valid.slice(8, 10));
	const total = y * 12 + (m - 1) + months;
	const nextY = Math.floor(total / 12);
	const nextM = total - nextY * 12 + 1;
	const nextD = Math.min(d, daysInCalendarMonth(nextY, nextM));
	return PlainDate.unsafe(
		`${String(nextY).padStart(4, '0')}-${String(nextM).padStart(2, '0')}-${String(nextD).padStart(2, '0')}`
	);
};

export const completedMonths = (from: string, to: string): number => {
	const fromY = Number(from.slice(0, 4));
	const fromM = Number(from.slice(5, 7));
	const fromD = Number(from.slice(8, 10));
	const toY = Number(to.slice(0, 4));
	const toM = Number(to.slice(5, 7));
	const toD = Number(to.slice(8, 10));
	let n = (toY - fromY) * 12 + toM - fromM;
	if (fromD > toD && Math.min(fromD, daysInCalendarMonth(toY, toM)) > toD) n--;
	return n;
};

/** Every calendar day from `from` to `to`, both included. */
export const daysIn = (from: string, to: string): readonly string[] => {
	if (to < from) throw new RangeError(`period ends (${to}) before it starts (${from})`);
	const startMs = isoDateMillis(from);
	const endMs = isoDateMillis(to);
	if (startMs === undefined || endMs === undefined) {
		throw new RangeError(`invalid calendar range (${from}..${to})`);
	}
	const length = Math.round((endMs - startMs) / DAY_MS) + 1;
	const days: string[] = [];
	for (let i = 0; i < length; i++) {
		const next = new Date(startMs + i * DAY_MS);
		days.push(
			`${String(next.getUTCFullYear()).padStart(4, '0')}-${String(next.getUTCMonth() + 1).padStart(2, '0')}-${String(next.getUTCDate()).padStart(2, '0')}`
		);
	}
	return days;
};

/**
 * A row naming its stint by id, as the calculation holds it: a query joins the link so that a read's `where` may cross it,
 * and answers the stint as its row.
 */
export const byStint = <
	Row extends { readonly employment_id: { readonly id: Id<'employment'> } | null }
>({
	employment_id,
	...row
}: Row) => ({ ...row, employment_id: employment_id?.id ?? null });

/** `byStint` for a row's company. */
export const byCompany = <
	Row extends { readonly entity_id: { readonly id: Id<'entity'> } | null }
>({
	entity_id,
	...row
}: Row) => ({ ...row, entity_id: entity_id?.id ?? null });

/** `byStint` for a row's run. */
export const byRun = <
	Row extends { readonly payroll_run_id: { readonly id: Id<'payroll_run'> } | null }
>({
	payroll_run_id,
	...row
}: Row) => ({ ...row, payroll_run_id: payroll_run_id?.id ?? null });

/** The id a ref holds, read as its id or as its row. */
export const refId = (value: unknown): string | undefined =>
	typeof value === 'string'
		? value
		: isJsonObject(value) && typeof value.id === 'string'
			? value.id
			: undefined;

export const valueText = (row: JsonObject, key: string): string => {
	const value = row[key];
	if (typeof value !== 'string') throw new Refusal({ message: `${key}: missing text fact.` });
	return value;
};

export const objectValue = (value: unknown): JsonObject => jsonObject(value);
