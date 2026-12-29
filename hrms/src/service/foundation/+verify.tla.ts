// Direct-import formal verification of pure foundation value, JSON, calendar, and record-shaping helpers.
import {
	Refusal,
	addDays,
	addMonths,
	byCompany,
	byRun,
	byStint,
	calculated,
	completedMonths,
	daysIn,
	getErrorMessage,
	isDynObject,
	isIsoDate,
	isJsonObject,
	isoDateMillis,
	jsonObject,
	jsonValues,
	monthEndOf,
	numberOf,
	objectValue,
	objectsOf,
	refId,
	stableJson,
	valueText
} from './+service.ts';
import type { Id } from '@norbital-ai/fuselage/pure';

type BaseDay = '2024-01-31' | '2025-01-31' | '2026-06-15';
type DayShift = -1 | 2;
type MonthShift = -1 | 1 | 12;
type RawAmount = '12.50' | '-5.25' | 'bad';
type RefShape = 'string' | 'object' | 'null';
type ValueIdx = 0 | 1 | 2;

const AMOUNTS: readonly [RawAmount, RawAmount, RawAmount] = ['12.50', '-5.25', 'bad'];
const SHAPES: readonly [RefShape, RefShape, RefShape] = ['string', 'object', 'null'];

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError('Empty test id');
	return raw;
};
const EMP_ID = testId<'employment'>('emp_1');
const ENT_ID = testId<'entity'>('ent_1');
const RUN_ID = testId<'payroll_run'>('run_1');

let baseDay: BaseDay = '2024-01-31';
let dayShift: DayShift = 2;
let monthShift: MonthShift = 1;
let valIdx: ValueIdx = 0;

export function setDayAndShift(day: BaseDay, dShift: DayShift) {
	baseDay = day;
	dayShift = dShift;
}

export function setMonthAndValue(mShift: MonthShift, nextVal: ValueIdx) {
	monthShift = mShift;
	valIdx = nextVal;
}

/** Calendar arithmetic is valid, reversible for day offsets, and clamps month-ends across leap/non-leap years. */
export function calendarArithmeticSound() {
	if (!isIsoDate(baseDay) || isoDateMillis(baseDay) === undefined) return false;
	if (isIsoDate('2025-02-29') || !isIsoDate('2024-02-29')) return false;

	const shifted = addDays(baseDay, dayShift);
	if (addDays(shifted, -dayShift) !== baseDay) return false;

	const rangeFrom = dayShift >= 0 ? baseDay : shifted;
	const rangeTo = dayShift >= 0 ? shifted : baseDay;
	const span = daysIn(rangeFrom, rangeTo);
	if (span.length !== Math.abs(dayShift) + 1) return false;
	if (span[0] !== rangeFrom || span[span.length - 1] !== rangeTo) return false;

	const monthShifted = addMonths(baseDay, monthShift);
	const ym = monthShifted.slice(0, 7);
	const endOfMonth = monthEndOf(ym);
	if (!isIsoDate(endOfMonth) || monthShifted > endOfMonth) return false;

	if (baseDay === '2024-01-31' && monthShift === 1 && monthShifted !== '2024-02-29') return false;
	if (baseDay === '2025-01-31' && monthShift === 1 && monthShifted !== '2025-02-28') return false;

	if (monthShift >= 0) {
		const months = completedMonths(baseDay, monthShifted);
		if (months !== monthShift) return false;
	}
	return true;
}

function refusesValueText(
	row: Record<string, string | number | boolean | null>,
	key: string
): boolean {
	try {
		valueText(row, key);
		return false;
	} catch (err) {
		return err instanceof Refusal && getErrorMessage(err).includes(key);
	}
}

/** JSON normalization converts decimal fact strings to numbers, preserves key-order invariance, and rejects bad shapes. */
export function jsonAndDecimalNormalizationSound() {
	const rawAmount = AMOUNTS[valIdx];
	const raw = { amount: rawAmount, label: 'ok' };
	const normalized = jsonValues(raw);
	if (!isJsonObject(normalized) || !isDynObject(normalized)) return false;

	const parsedNum = numberOf(rawAmount);
	if (rawAmount === 'bad') {
		if (parsedNum !== null) return false;
		if (normalized.amount !== 'bad') return false;
	} else {
		if (parsedNum === null || normalized.amount !== parsedNum) return false;
	}

	const copied = { rows: [normalized] };
	if (
		!calculated<{ readonly rows: { readonly rows: readonly { readonly amount: string }[] } }>(
			copied
		)
	)
		return false;

	// Negative cases for `calculated`: non-objects, non-array roots, and un-normalized decimal strings must be rejected.
	if (calculated(null) || calculated([]) || calculated({ rows: 'not-an-array' })) return false;
	if (rawAmount !== 'bad') {
		if (calculated({ rows: [{ amount: rawAmount }] })) return false;
		if (calculated({ rows: [{ nested: { net_pay: rawAmount } }] })) return false;
	}

	const obj = jsonObject(raw);
	const cached = objectValue(raw);
	if (stableJson(obj) !== stableJson({ label: 'ok', amount: rawAmount })) return false;
	if (stableJson(cached) !== stableJson(obj)) return false;

	const listed = objectsOf([obj, null, 42, 'x']);
	if (listed.length !== 1) return false;

	if (valueText(obj, 'label') !== 'ok') return false;
	// Negative cases for `valueText`: missing keys and non-string values (number, null, boolean) must throw `Refusal`.
	const typedRow = { label: 'ok', count: 42, empty: null, flag: false };
	return (
		refusesValueText(typedRow, 'missing') &&
		refusesValueText(typedRow, 'count') &&
		refusesValueText(typedRow, 'empty') &&
		refusesValueText(typedRow, 'flag')
	);
}

/** Record reference extractors (`refId`, `byStint`, `byCompany`, `byRun`) unwrap joined refs deterministically. */
export function recordLinkUnwrappingSound() {
	const refShape = SHAPES[valIdx];
	const refInput =
		refShape === 'string' ? 'row_1' : refShape === 'object' ? { id: 'row_1', name: 'x' } : null;
	const expectedId = refShape === 'null' ? undefined : 'row_1';
	if (refId(refInput) !== expectedId) return false;

	const hasRef = refShape !== 'null';
	const s = byStint({ x: 1, employment_id: hasRef ? { id: EMP_ID } : null });
	const c = byCompany({ x: 1, entity_id: hasRef ? { id: ENT_ID } : null });
	const r = byRun({ x: 1, payroll_run_id: hasRef ? { id: RUN_ID } : null });

	return (
		s.employment_id === (hasRef ? EMP_ID : null) &&
		c.entity_id === (hasRef ? ENT_ID : null) &&
		r.payroll_run_id === (hasRef ? RUN_ID : null)
	);
}
