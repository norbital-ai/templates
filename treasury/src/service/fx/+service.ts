// Pure zero-runtime-dep structured FX payoff, knock-out/knock-in, TARF target-redemption, scenario, and Monte Carlo odds service.
import type { MessageKey, ValueOf } from '@norbital-ai/fuselage';
import {
	DECIMAL_ZERO,
	PlainDate,
	addDecimal,
	cmpDecimal,
	divDecimal,
	formatDecimalPlain,
	maxDecimal,
	mulDecimal,
	parseDecimal,
	roundDecimal,
	subDecimal,
	type ScaledDecimal
} from '@norbital-ai/fuselage/pure';
import {
	RATE_ANCHOR,
	ZERO,
	addDays,
	daysBetween,
	decimal,
	fxStateKernel,
	ratio,
	text,
	usdOn,
	type FxRateRow
} from '../calculations/+service.ts';

export { RATE_ANCHOR, usdOn };

const cmpText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const toNum = (d: ScaledDecimal): number => Number(formatDecimalPlain(d));

export const FX_STRUCTURES = [
	'fwd',
	'trf',
	'dci',
	'exko',
	'eko',
	'eko_eki',
	'enh',
	'enh_spot',
	'pivot',
	'acc',
	'other'
] as const;
export const FX_OUTCOMES = [
	'exercised',
	'leveraged',
	'not_exercised',
	'knocked_out',
	'converted',
	'not_converted',
	'ended',
	'target_not_paid'
] as const;
export type FxOutcome = (typeof FX_OUTCOMES)[number];
export type FxSide = 'sell' | 'buy';
export type FxStructureKernel = (typeof FX_STRUCTURES)[number];
export type FxOutcomeKernel = FxOutcome;
export type FxSideKernel = FxSide;

const FIXING_READ = {
	kind: 'object',
	many: true,
	optional: true,
	fields: {
		fixing_date: { kind: 'date' },
		settlement_date: { kind: 'date', optional: true },
		side: { kind: 'enum', values: ['sell', 'buy'], optional: true },
		notional: { kind: 'decimal', scale: 2, optional: true },
		leveraged_notional: { kind: 'decimal', scale: 2, optional: true },
		strike: { kind: 'decimal', scale: 8, optional: true },
		firm: { kind: 'bool', optional: true },
		condition: { kind: 'text', optional: true },
		condition_side: { kind: 'enum', values: ['above', 'below'], optional: true },
		condition_level: { kind: 'decimal', scale: 8, optional: true },
		fixing_rate: { kind: 'decimal', scale: 8, optional: true }
	}
} as const;
const FX_TERMS_READ = {
	bank_code: { kind: 'text', optional: true },
	bank_reference: { kind: 'text', optional: true },
	other_references: { kind: 'text', many: true, optional: true },
	trade_date: { kind: 'date', optional: true },
	structure: { kind: 'enum', values: FX_STRUCTURES, optional: true },
	structure_as_written: { kind: 'text', optional: true },
	pair: { kind: 'text', optional: true },
	side: { kind: 'enum', values: ['sell', 'buy'], optional: true },
	notional_currency: { kind: 'currency', optional: true },
	notional: { kind: 'decimal', scale: 2, optional: true },
	leveraged_notional: { kind: 'decimal', scale: 2, optional: true },
	strike: { kind: 'decimal', scale: 8, optional: true },
	knock_out: { kind: 'decimal', scale: 8, optional: true },
	knock_out_type: { kind: 'enum', values: ['at_expiry', 'continuous'], optional: true },
	knock_in: { kind: 'decimal', scale: 8, optional: true },
	spot_reference: { kind: 'decimal', scale: 8, optional: true },
	forward_reference: { kind: 'decimal', scale: 8, optional: true },
	forward_reference_date: { kind: 'date', optional: true },
	target: { kind: 'decimal', scale: 8, optional: true },
	target_rule: { kind: 'enum', values: ['prorata', 'full', 'none'], optional: true },
	dci_deposit_currency: { kind: 'currency', optional: true },
	dci_deposit_amount: { kind: 'decimal', scale: 2, optional: true },
	dci_yield_pct: { kind: 'decimal', scale: 4, optional: true },
	terms: { kind: 'text', optional: true },
	fixings: FIXING_READ
} as const;
const FX_DOC_BASE = {
	bank_code: { kind: 'text', optional: true },
	bank_reference: { kind: 'text', optional: true },
	other_references: { kind: 'text', many: true, optional: true },
	trade_date: { kind: 'date', optional: true },
	terms: { kind: 'text', optional: true },
	uncertain: { kind: 'text', many: true, optional: true }
} as const;
const FX_TRADE_DOC = {
	...FX_TERMS_READ,
	signed: { kind: 'bool', optional: true },
	uncertain: { kind: 'text', many: true, optional: true }
} as const;
export const FX_READ = {
	kind: 'union',
	by: 'kind',
	arms: {
		term_sheet: FX_TRADE_DOC,
		confirmation: FX_TRADE_DOC,
		notice: {
			...FX_DOC_BASE,
			pair: { kind: 'text', optional: true },
			termination_date: { kind: 'date', optional: true },
			fixings: FIXING_READ
		},
		letter: {
			...FX_DOC_BASE,
			signed: { kind: 'bool', optional: true }
		},
		other: FX_DOC_BASE
	}
} as const;
export const FX_PROPOSAL_READ = {
	kind: 'object',
	fields: {
		alternatives: {
			kind: 'object',
			many: true,
			fields: {
				label: { kind: 'text', optional: true },
				...FX_TERMS_READ,
				frequency: {
					kind: 'enum',
					values: ['weekly', 'fortnightly', 'monthly', 'quarterly'],
					optional: true
				},
				first_fixing: { kind: 'date', optional: true },
				last_fixing: { kind: 'date', optional: true },
				count: { kind: 'int', optional: true }
			}
		},
		uncertain: { kind: 'text', many: true, optional: true }
	}
} as const;

export type FxTermsKernel = {
	readonly structure: FxStructureKernel;
	readonly pair: string;
	readonly side: FxSideKernel | null;
	readonly notional: string | null;
	readonly leveraged_notional: string | null;
	readonly strike: string | null;
	readonly knock_out: string | null;
	readonly knock_out_type: 'at_expiry' | 'continuous' | null;
	readonly knock_in: string | null;
	readonly target: string | null;
	readonly target_rule: 'prorata' | 'full' | 'none';
	readonly dci_deposit_currency: string | null;
	readonly dci_deposit_amount: string | null;
};

export type FxFixingInputKernel = {
	readonly side?: FxSideKernel | null;
	readonly notional: string | null;
	readonly leveraged_notional: string | null;
	readonly strike: string | null;
	readonly firm: boolean;
	readonly condition: string | null;
	readonly condition_side: 'above' | 'below' | null;
	readonly condition_level: string | null;
};

export type FxStepKernel = {
	readonly outcome: FxOutcomeKernel;
	readonly amount: ScaledDecimal;
	readonly added: ScaledDecimal;
	readonly ends: boolean;
};

export type FxTerms = FxTermsKernel & {
	readonly notional_currency: string | null;
	readonly ended_on: string | null;
};

export type FxFixingFacts = FxFixingInputKernel & {
	readonly id: string;
	readonly fixing_date: string;
	readonly settlement_date: string | null;
	readonly fixing_rate: string | null;
	readonly outcome: FxOutcome | null;
	readonly settled_amount: string | null;
};

const base = (pair: string) => pair.slice(0, 3);
const quote = (pair: string) => pair.slice(3, 6);
const optDec = (v: string | null): ScaledDecimal | null =>
	v === null ? null : (parseDecimal(v) ?? null);
const max0 = (v: ScaledDecimal): ScaledDecimal => maxDecimal(v, DECIMAL_ZERO);

const perUnitGain = (side: FxSide, strike: ScaledDecimal, rate: ScaledDecimal): ScaledDecimal =>
	side === 'sell' ? subDecimal(strike, rate) : subDecimal(rate, strike);

const WORDS: readonly [RegExp, string][] = [
	[/at or above|above or at/g, 'above'],
	[/at or below|below or at/g, 'below']
];

function parseCondition(
	condition: string,
	strike: ScaledDecimal
): { readonly side: 'above' | 'below'; readonly level: ScaledDecimal } | null {
	let t = condition.toLowerCase();
	for (const [from, to] of WORDS) t = t.replace(from, to);
	if (/knock|target|between| or /.test(t)) return null;
	const above = /above|over|>/.test(t);
	const below = /below|under|</.test(t);
	if (above === below) return null;
	const k = toNum(strike);
	const near = (t.replace(/,/g, '').match(/\d+(?:\.\d+)?/g) ?? [])
		.map(Number)
		.filter((n) => Math.abs(n - k) <= k * 0.2)
		.sort((a, b) => Math.abs(a - k) - Math.abs(b - k))[0];
	const level = near === undefined ? strike : (parseDecimal(String(near)) ?? strike);
	return { side: above ? 'above' : 'below', level };
}

/**
 * Evaluates a single structured FX fixing step deterministically: DCI conversion, continuous/expiry KO,
 * TRF KI/leverage, conditional trigger, and TARF target-redemption cap (`full` / `none` / `prorata`).
 */
export function evaluateFxFixingStep(
	terms: FxTermsKernel,
	f: FxFixingInputKernel,
	rate: ScaledDecimal,
	used: ScaledDecimal
): FxStepKernel | null {
	const strike = optDec(f.strike ?? terms.strike);
	if (strike === null) return null;
	const usual = optDec(f.notional ?? terms.notional) ?? DECIMAL_ZERO;
	const leveraged = optDec(f.leveraged_notional ?? terms.leveraged_notional);
	const none = (outcome: FxOutcomeKernel, ends = false): FxStepKernel => ({
		outcome,
		amount: DECIMAL_ZERO,
		added: DECIMAL_ZERO,
		ends
	});

	if (terms.structure === 'dci') {
		const deposit = terms.dci_deposit_currency;
		const converts =
			deposit === base(terms.pair)
				? cmpDecimal(rate, strike) > 0
				: deposit === quote(terms.pair)
					? cmpDecimal(rate, strike) < 0
					: null;
		if (converts === null) return null;
		return {
			outcome: converts ? 'converted' : 'not_converted',
			amount: converts ? (optDec(terms.dci_deposit_amount) ?? usual) : DECIMAL_ZERO,
			added: DECIMAL_ZERO,
			ends: false
		};
	}

	const ko = optDec(terms.knock_out);
	if (ko !== null) {
		const knocked =
			cmpDecimal(ko, strike) > 0 ? cmpDecimal(rate, ko) >= 0 : cmpDecimal(rate, ko) <= 0;
		if (knocked) return none('knocked_out', terms.knock_out_type === 'continuous');
	}

	const ki = optDec(terms.knock_in);
	const text_ = (f.condition ?? '').toLowerCase();
	if (
		!f.firm &&
		terms.structure === 'trf' &&
		ki !== null &&
		ko === null &&
		f.condition_side === null &&
		terms.side !== null
	) {
		const gain = perUnitGain(terms.side, strike, rate);
		if (gain.value < 0n) {
			const beyond = terms.side === 'sell' ? cmpDecimal(rate, ki) >= 0 : cmpDecimal(rate, ki) <= 0;
			if (!beyond) return none('not_exercised');
			return leveraged === null
				? { outcome: 'exercised', amount: usual, added: DECIMAL_ZERO, ends: false }
				: { outcome: 'leveraged', amount: leveraged, added: DECIMAL_ZERO, ends: false };
		}
	} else if (!f.firm) {
		const targetOnly =
			terms.structure === 'trf' &&
			terms.target !== null &&
			f.condition_side === null &&
			text_.includes('target') &&
			!/knock|<|>|above|below/.test(text_);
		const koOnly =
			terms.structure !== 'eko_eki' &&
			ko !== null &&
			f.condition_side === null &&
			!/knock-in|knock in/.test(text_) &&
			(text_.includes('knock') ||
				(text_.replace(/,/g, '').match(/\d+(?:\.\d+)?/g) ?? []).some((n) => {
					const parsed = parseDecimal(n);
					return parsed !== undefined && cmpDecimal(parsed, ko) === 0;
				}));
		if (!targetOnly && !koOnly) {
			const parsed =
				f.condition_side === null
					? parseCondition(f.condition ?? '', strike)
					: { side: f.condition_side, level: optDec(f.condition_level) ?? strike };
			if (parsed === null) return null;
			const happens =
				parsed.side === 'above'
					? cmpDecimal(rate, parsed.level) >= 0
					: cmpDecimal(rate, parsed.level) <= 0;
			if (!happens) return none('not_exercised');
		}
	}

	const side = terms.side ?? f.side ?? null;
	if (side === null) return null;
	const gain = perUnitGain(side, strike, rate);
	if (gain.value < 0n && leveraged !== null) {
		return { outcome: 'leveraged', amount: leveraged, added: DECIMAL_ZERO, ends: false };
	}

	const target = optDec(terms.target);
	if (target === null || gain.value <= 0n || cmpDecimal(addDecimal(used, gain), target) < 0) {
		return {
			outcome: 'exercised',
			amount: usual,
			added: target === null ? DECIMAL_ZERO : max0(gain),
			ends: false
		};
	}

	const left = max0(subDecimal(target, used));
	if (terms.target_rule === 'full' || cmpDecimal(addDecimal(used, gain), target) === 0) {
		return { outcome: 'exercised', amount: usual, added: gain, ends: true };
	}
	if (terms.target_rule === 'none') return none('target_not_paid', true);

	const rawShare = divDecimal(mulDecimal(usual, left), gain, 2, 'half-from-zero');
	const share = roundDecimal(rawShare ?? DECIMAL_ZERO, 2, 'half-from-zero');
	return { outcome: 'exercised', amount: share, added: left, ends: true };
}

function pairRate(pair: string, on: string, rates: readonly FxRateRow[]) {
	const b = usdOn(base(pair), on, rates);
	const q = usdOn(quote(pair), on, rates);
	return b === null || q === null ? null : toNum(decimal(b)) / toNum(decimal(q));
}

export function pairHistory(pair: string, rates: readonly FxRateRow[]) {
	const days = new Map<string, FxRateRow[]>();
	for (const row of rates) {
		if (row.currency !== base(pair) && row.currency !== quote(pair)) continue;
		const day = days.get(row.rate_date);
		if (day) day.push(row);
		else days.set(row.rate_date, [row]);
	}
	const out: [string, number][] = [];
	for (const day of [...days.keys()].sort()) {
		const rate = pairRate(pair, day, days.get(day) ?? []);
		if (rate !== null) out.push([day, rate]);
	}
	return out;
}

function baseAmount(terms: FxTerms, amount: ScaledDecimal, strike: ScaledDecimal) {
	if (terms.notional_currency === null || terms.notional_currency === base(terms.pair))
		return amount;
	if (terms.notional_currency === quote(terms.pair)) return ratio(amount, strike, 12);
	return null;
}

const fixingSide = (dealSide: FxSide | null, legSide?: FxSide | null): FxSide | null =>
	dealSide ?? legSide ?? null;

function baseUnits(
	pair: string,
	notionalCurrency: string | null,
	amount: number,
	strike: number | null
): number | null {
	if (notionalCurrency === null || notionalCurrency === base(pair)) return amount;
	if (notionalCurrency === quote(pair))
		return strike !== null && strike > 0 ? amount / strike : null;
	return null;
}

const num = (v: string | null) => (v === null ? null : Number(v));

export function fixingBaseUsd(
	terms: Pick<FxTerms, 'pair' | 'notional_currency' | 'notional' | 'strike'>,
	fixing: Pick<FxFixingFacts, 'notional' | 'strike'>,
	today: string,
	rates: readonly FxRateRow[]
): number | null {
	const raw = num(fixing.notional ?? terms.notional);
	const rate = usdOn(base(terms.pair), today, rates);
	if (raw === null || rate === null) return null;
	const units = baseUnits(
		terms.pair,
		terms.notional_currency,
		raw,
		num(fixing.strike ?? terms.strike)
	);
	return units === null ? null : units * Number(rate);
}

export function remainingNotionalUsd(
	terms: Pick<
		FxTerms,
		| 'structure'
		| 'pair'
		| 'notional_currency'
		| 'notional'
		| 'strike'
		| 'dci_deposit_currency'
		| 'dci_deposit_amount'
	>,
	open: readonly Pick<FxFixingFacts, 'notional' | 'strike'>[],
	today: string,
	rates: readonly FxRateRow[]
): number | null {
	if (open.length === 0) return null;
	if (terms.structure === 'dci') {
		const deposit = num(terms.dci_deposit_amount ?? terms.notional);
		const currency = terms.dci_deposit_currency ?? base(terms.pair);
		const rate = usdOn(currency, today, rates);
		return deposit === null || rate === null ? null : Math.abs(deposit * Number(rate));
	}
	let total = 0;
	let count = 0;
	for (const f of open) {
		const v = fixingBaseUsd(terms, f, today, rates);
		if (v === null) return null;
		total += Math.abs(v);
		count += 1;
	}
	return count === 0 ? null : total;
}

type FxFixingResult = {
	readonly id: string;
	readonly outcome: FxOutcome | null;
	readonly auto: boolean;
	readonly amount: string | null;
	readonly gain: string | null;
};
const EXCHANGED: readonly FxOutcome[] = ['exercised', 'leveraged'];

export function workOut(terms: FxTerms, fixings: readonly FxFixingFacts[]) {
	const sorted = [...fixings].sort((a, b) => cmpText(a.fixing_date, b.fixing_date));
	let used = ZERO;
	let ended = false;
	const results: FxFixingResult[] = [];
	for (const f of sorted) {
		const rate = optDec(f.fixing_rate);
		const step = rate === null ? null : evaluateFxFixingStep(terms, f, rate, used);
		const after = terms.ended_on !== null && f.fixing_date > terms.ended_on;
		let outcome: FxOutcome | null;
		let amount: ScaledDecimal | null;
		if (f.outcome !== null) {
			outcome = f.outcome;
			amount =
				EXCHANGED.includes(outcome) || outcome === 'target_not_paid'
					? (step?.amount ?? null)
					: ZERO;
			if (
				step !== null &&
				outcome !== 'not_exercised' &&
				outcome !== 'knocked_out' &&
				outcome !== 'ended'
			) {
				used = addDecimal(used, step.added);
				if (step.ends) ended = true;
			}
			if (outcome === 'knocked_out' && terms.knock_out_type === 'continuous') ended = true;
		} else if (ended || after) {
			outcome = 'ended';
			amount = ZERO;
		} else if (step === null) {
			outcome = null;
			amount = null;
		} else {
			outcome = step.outcome;
			amount = step.amount;
			used = addDecimal(used, step.added);
			if (step.ends) ended = true;
		}
		const exchanged = optDec(f.settled_amount) ?? amount;
		const strike = optDec(f.strike ?? terms.strike);
		const side = fixingSide(terms.side, f.side);
		const gain =
			outcome === null ||
			terms.structure === 'dci' ||
			side === null ||
			rate === null ||
			strike === null
				? null
				: !EXCHANGED.includes(outcome) || exchanged === null
					? ZERO
					: (() => {
							const units = baseAmount(terms, exchanged, strike);
							return units === null ? null : mulDecimal(perUnitGain(side, strike, rate), units);
						})();
		results.push({
			id: f.id,
			outcome,
			auto: f.outcome === null,
			amount: exchanged === null ? null : text(exchanged),
			gain: gain === null ? null : text(gain, 0)
		});
	}
	return { results, target_used: text(used, 8), ended };
}

export function gainIn(
	pair: string,
	gain: string,
	on: string,
	rates: readonly FxRateRow[],
	reportingCurrency: string
) {
	if (quote(pair) === reportingCurrency) return text(decimal(gain), 0);
	const from = usdOn(quote(pair), on, rates);
	const to = usdOn(reportingCurrency, on, rates);
	if (from === null || to === null) return null;
	const converted = ratio(mulDecimal(decimal(gain), decimal(from)), decimal(to), 8);
	return converted === null ? null : text(converted, 0);
}

export function gainUsd(pair: string, gain: string, on: string, rates: readonly FxRateRow[]) {
	return gainIn(pair, gain, on, rates, RATE_ANCHOR);
}

export function fxState(
	status: 'proposal' | 'draft' | 'live',
	worked: { readonly ended: boolean },
	terms: Pick<FxTerms, 'ended_on'>,
	fixings: readonly Pick<FxFixingFacts, 'fixing_date'>[],
	today: string
): 'proposal' | 'draft' | 'live' | 'ended' | 'terminated' {
	return fxStateKernel(status, worked, terms, fixings, today);
}

function toUsd(pair: string, amountQuote: number, rate: number, usdPerQuote: number | null) {
	if (quote(pair) === RATE_ANCHOR) return amountQuote;
	if (base(pair) === RATE_ANCHOR) return amountQuote / rate;
	return usdPerQuote === null ? null : amountQuote * usdPerQuote;
}

export function play(
	terms: FxTerms,
	open: readonly FxFixingFacts[],
	rateOf: (i: number) => number,
	used: string,
	usdPerQuote: number | null,
	knocked: ReadonlySet<number> = new Set()
) {
	let u = decimal(used);
	let ended = false;
	let usd = 0;
	let unvalued = false;
	let settled = 0;
	let reached = false;
	let ko = knocked.size > 0;
	let unknown = false;
	open.forEach((f, i) => {
		if (ended || knocked.has(i)) return;
		const rate = rateOf(i);
		const side = fixingSide(terms.side, f.side);
		const step = evaluateFxFixingStep(terms, f, decimal(rate.toFixed(8)), u);
		if (step === null || (side === null && terms.structure !== 'dci')) {
			unknown = true;
			return;
		}
		if (step.outcome === 'knocked_out') ko = true;
		if (step.ends) {
			ended = true;
			if (step.outcome !== 'knocked_out') reached = true;
		}
		u = addDecimal(u, step.added);
		if (!EXCHANGED.includes(step.outcome) || side === null) return;
		settled += 1;
		const strike = Number(f.strike ?? terms.strike);
		const amount = Number(text(step.amount));
		const units = baseUnits(terms.pair, terms.notional_currency, amount, strike);
		if (units === null) {
			unknown = true;
			unvalued = true;
			return;
		}
		const gain = (side === 'sell' ? strike - rate : rate - strike) * units;
		const gainInUsd = toUsd(terms.pair, gain, rate, usdPerQuote);
		if (gainInUsd === null) {
			unknown = true;
			unvalued = true;
			return;
		}
		usd += gainInUsd;
	});
	return {
		usd: unvalued ? null : usd,
		settled,
		of: open.length,
		knocked_out: ko,
		target_reached: reached,
		ended_early: ended,
		unknown
	};
}

function dciResult(terms: FxTerms, rate: number, yieldPct: number, days: number) {
	const deposit = Number(terms.dci_deposit_amount ?? terms.notional ?? 0);
	const strike = Number(terms.strike ?? 0);
	const interest = (deposit * yieldPct * days) / 36500;
	const inBase = terms.dci_deposit_currency === base(terms.pair);
	const converts = inBase ? rate > strike : rate < strike;
	const cost = !converts
		? 0
		: inBase
			? deposit * (1 - strike / rate)
			: deposit * (1 - rate / strike);
	return { converts, result: interest - cost };
}

const roundRate = (rate: number) =>
	rate >= 1000
		? Math.round(rate)
		: rate >= 50
			? Math.round(rate * 100) / 100
			: Math.round(rate * 10000) / 10000;

export function scenarios(
	terms: FxTerms,
	open: readonly FxFixingFacts[],
	spot: number,
	used: string,
	usdPerQuote: number | null,
	extra: readonly number[] = []
) {
	const rates = new Set<number>(
		[-6, -4, -2, 0, 2, 4, 6].map((p) => roundRate(spot * (1 + p / 100)))
	);
	for (const r of [num(terms.strike), num(terms.knock_out), ...extra])
		if (r !== null && r > 0) rates.add(r);
	return [...rates]
		.sort((a, b) => a - b)
		.map((rate) => ({
			rate,
			vs_today_pct: (rate / spot - 1) * 100,
			...play(terms, open, () => rate, used, usdPerQuote)
		}));
}

function position(
	terms: FxTerms,
	open: readonly FxFixingFacts[],
	spot: number,
	usdPerQuote: number | null
) {
	const fixings = open.map((f) => {
		const strike = num(f.strike ?? terms.strike);
		const side = fixingSide(terms.side, f.side);
		if (strike === null || side === null || terms.structure === 'dci')
			return { id: f.id, gain: null, usd: null, leveraged: false, firm: f.firm };
		const gain = side === 'sell' ? strike - spot : spot - strike;
		const lev = gain < 0 && (f.leveraged_notional ?? terms.leveraged_notional) !== null;
		const amount = Number(
			(lev ? (f.leveraged_notional ?? terms.leveraged_notional) : (f.notional ?? terms.notional)) ??
				0
		);
		const units = baseUnits(terms.pair, terms.notional_currency, amount, strike);
		return {
			id: f.id,
			gain,
			usd: units === null ? null : toUsd(terms.pair, gain * units, spot, usdPerQuote),
			leveraged: lev,
			firm: f.firm
		};
	});
	const firm = fixings.filter((f) => f.firm && f.usd !== null);
	const total = firm.length === 0 ? null : firm.reduce((s, f) => s + (f.usd ?? 0), 0);
	const ko = num(terms.knock_out);
	const strike = num(terms.strike);
	const koDistancePct = ko === null ? null : (Math.abs(ko - spot) / spot) * 100;
	const pastKo =
		ko === null ? false : (strike === null ? ko > spot : ko > strike) ? spot >= ko : spot <= ko;
	const known = fixings.filter((f) => f.gain !== null);
	const money =
		known.length === 0
			? null
			: known.every((f) => (f.gain ?? 0) > 0)
				? 'in'
				: known.every((f) => (f.gain ?? 0) <= 0)
					? 'out'
					: 'mixed';
	return { fixings, total_usd: total, ko_distance_pct: koDistancePct, past_ko: pastKo, money };
}

type Frequency = 'weekly' | 'fortnightly' | 'monthly' | 'quarterly';

const daysInMonth = (year: number, month: number): number =>
	new Date(Date.UTC(year, month, 0)).getUTCDate();

function addCalendarMonths(iso: string, months: number): PlainDate {
	const [y = 1970, m = 1, d = 1] = iso.split('-').map(Number);
	const total = y * 12 + (m - 1) + months;
	const ny = Math.floor(total / 12);
	const nm = (total % 12) + 1;
	const nd = Math.min(d, daysInMonth(ny, nm));
	return PlainDate.unsafe(
		`${String(ny).padStart(4, '0')}-${String(nm).padStart(2, '0')}-${String(nd).padStart(2, '0')}`
	);
}

export function schedule(
	frequency: Frequency,
	today: string,
	first: string | null,
	last: string | null,
	count: number | null
): PlainDate[] {
	const months = frequency === 'monthly' ? 1 : frequency === 'quarterly' ? 3 : 0;
	const days = frequency === 'weekly' ? 7 : frequency === 'fortnightly' ? 14 : 0;
	const step = (from: string, n: number): PlainDate =>
		months > 0 ? addCalendarMonths(from, months * n) : addDays(from, days * n);
	const start = first ?? step(today, 1);
	const limit = last === null ? Math.min(count ?? 12, 60) : 60;
	const out: PlainDate[] = [];
	for (let n = 0; out.length < limit; n++) {
		const d = step(start, n);
		if (last !== null && d > last) break;
		out.push(d);
	}
	return out;
}

function seeded(seed: string) {
	let h = 1779033703 ^ seed.length;
	for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 3432918353);
	let a = h >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

export function businessDays(today: string, last: string): PlainDate[] {
	const out: PlainDate[] = [];
	for (let d = addDays(today, 1); d <= last; d = PlainDate.addDays(d, 1)) {
		const [y = 1970, m = 1, day = 1] = d.split('-').map(Number);
		const w = new Date(Date.UTC(y, m - 1, day)).getUTCDay();
		if (w !== 0 && w !== 6) out.push(d);
	}
	return out;
}

const percentile = (sorted: readonly number[], p: number) =>
	sorted[Math.round(p * (sorted.length - 1))] ?? 0;

export type Odds = {
	readonly window: 'calm' | 'long';
	readonly days: number;
	readonly vol_pct: number;
	readonly p_knock_out: number | null;
	readonly p_target: number | null;
	readonly p_pays: number | null;
	readonly typical: number | null;
	readonly bad: number | null;
	readonly p_convert: number | null;
};
type OddsReason = 'no_fixings' | 'no_side' | 'no_business_days' | 'insufficient_history';
type OddsResult =
	| { readonly ok: true; readonly odds: Odds[] }
	| { readonly ok: false; readonly reason: OddsReason };

export function odds(
	terms: FxTerms & {
		readonly forward_reference: string | null;
		readonly forward_reference_date: string | null;
		readonly spot_reference: string | null;
		readonly dci_yield_pct: string | null;
		readonly trade_date: string | null;
	},
	open: readonly FxFixingFacts[],
	history: readonly [string, number][],
	spot: number,
	today: string,
	used: string,
	usdPerQuote: number | null,
	seed: string,
	options: {
		readonly paths?: number;
		readonly windows?: readonly ('calm' | 'long')[];
		readonly towards?: { readonly rate: number; readonly by: string | null };
	} = {}
): OddsResult {
	const last = open.at(-1)?.fixing_date;
	if (last === undefined) return { ok: false, reason: 'no_fixings' };
	if (terms.structure !== 'dci' && terms.side === null) return { ok: false, reason: 'no_side' };
	const grid = businessDays(today, last);
	if (grid.length === 0) return { ok: false, reason: 'no_business_days' };
	const at_ = open.map((f) =>
		Math.max(
			0,
			grid.findIndex((d) => d >= f.fixing_date)
		)
	);
	const paths = options.paths ?? 3000;
	const out: Odds[] = [];
	for (const window of options.windows ?? (['calm', 'long'] as const)) {
		const size = window === 'calm' ? 63 : 252;
		const recent = history.filter(([d]) => d <= today).slice(-(size + 1));
		const moves: number[] = [];
		let previous: number | undefined;
		for (const [, rate] of recent) {
			const m = previous === undefined ? null : Math.log(rate / previous);
			if (m !== null && Math.abs(m) < 0.1) moves.push(m);
			previous = rate;
		}
		if (moves.length < 40) continue;
		const mean = moves.reduce((s, m) => s + m, 0) / moves.length;
		const centred = moves.map((m) => m - mean);
		const sd = Math.sqrt(centred.reduce((s, m) => s + m * m, 0) / (centred.length - 1));
		const n = grid.length;
		let drift = 0;
		let driftDays = n;
		const towards = options.towards;
		if (towards !== undefined) {
			const by = towards.by;
			driftDays = Math.max(1, by === null ? n : grid.filter((d) => d <= by).length);
			drift = Math.log(towards.rate / spot) / driftDays;
		} else if (terms.forward_reference !== null) {
			const toDate = terms.forward_reference_date ?? last;
			const days = toDate > today ? businessDays(today, toDate).length : n;
			drift =
				Math.log(Number(terms.forward_reference) / Number(terms.spot_reference ?? spot)) /
				Math.max(1, days);
		}
		const random = seeded(`${seed}-${window}-${options.towards === undefined ? 'plain' : 'view'}`);
		const results: number[] = [];
		let unvalued = false;
		let ko = 0;
		let target = 0;
		let converted = 0;
		const koLevel = num(terms.knock_out);
		const koAbove = koLevel !== null && koLevel > Number(terms.strike ?? spot);
		for (let p = 0; p < paths; p++) {
			const level: number[] = [];
			let log = Math.log(spot);
			for (let d = 0; d < n; d++) {
				log += (centred[Math.floor(random() * centred.length)] ?? 0) + (d < driftDays ? drift : 0);
				level.push(Math.exp(log));
			}
			if (terms.structure === 'dci') {
				const rate = level.at(-1) ?? spot;
				const days = Math.max(1, daysBetween(terms.trade_date ?? today, last));
				const r = dciResult(terms, rate, Number(terms.dci_yield_pct ?? 0), days);
				if (r.converts) converted += 1;
				const deposit = terms.dci_deposit_currency ?? base(terms.pair);
				const usdValue =
					deposit === RATE_ANCHOR
						? r.result
						: base(terms.pair) === RATE_ANCHOR
							? r.result / rate
							: quote(terms.pair) === RATE_ANCHOR
								? r.result * rate
								: usdPerQuote === null
									? null
									: deposit === base(terms.pair)
										? r.result * rate * usdPerQuote
										: r.result * usdPerQuote;
				if (usdValue === null) unvalued = true;
				else results.push(usdValue);
				continue;
			}
			const knocked = new Set<number>();
			if (koLevel !== null && terms.knock_out_type === 'continuous') {
				let from = 0;
				let hit = -1;
				at_.forEach((to, i) => {
					if (hit >= 0) return;
					const seg = level.slice(from, to + 1);
					if (seg.some((v) => (koAbove ? v >= koLevel : v <= koLevel))) hit = i;
					from = to + 1;
				});
				if (hit >= 0) for (let i = hit; i < open.length; i++) knocked.add(i);
			}
			const r = play(terms, open, (i) => level[at_[i] ?? 0] ?? spot, used, usdPerQuote, knocked);
			if (r.knocked_out) ko += 1;
			if (r.target_reached) target += 1;
			if (r.usd === null) unvalued = true;
			else results.push(r.usd);
		}
		const sorted = [...results].sort((a, b) => a - b);
		out.push({
			window,
			days: moves.length,
			vol_pct: sd * Math.sqrt(252) * 100,
			p_knock_out: koLevel === null || terms.structure === 'dci' ? null : ko / paths,
			p_target: terms.target === null ? null : target / paths,
			p_pays: unvalued ? null : sorted.filter((v) => v < 0).length / paths,
			typical: unvalued ? null : percentile(sorted, 0.5),
			bad: unvalued ? null : percentile(sorted, 0.05),
			p_convert: terms.structure === 'dci' ? converted / paths : null
		});
	}
	return out.length === 0 ? { ok: false, reason: 'insufficient_history' } : { ok: true, odds: out };
}

export function pointsToWeigh(
	terms: FxTerms,
	open: readonly FxFixingFacts[],
	spot: number,
	odds_: readonly Odds[],
	remainingUsd: number | null,
	today: string
) {
	const high = (pick: (o: Odds) => number | null) => Math.max(...odds_.map((o) => pick(o) ?? 0));
	const out: {
		readonly warn: boolean;
		readonly key: MessageKey;
		readonly values: Record<string, string | number>;
	}[] = [];
	if (terms.knock_out !== null && terms.structure !== 'dci')
		out.push({
			warn: high((o) => o.p_knock_out) > 0.3,
			key: 'fx.point.knock_out',
			values: { pct: Math.round(high((o) => o.p_knock_out) * 100) }
		});
	const pays = odds_.map((o) => o.p_pays).filter((x): x is number => x !== null);
	if (pays.length > 0)
		out.push({
			warn: Math.max(...pays) > 0.4,
			key: 'fx.point.pays',
			values: { pct: Math.round(Math.max(...pays) * 100) }
		});
	const bads = odds_.map((o) => o.bad).filter((x): x is number => x !== null);
	if (bads.length > 0 && remainingUsd !== null) {
		const bad = Math.min(...bads);
		out.push({
			warn: bad < -0.1 * remainingUsd,
			key: 'fx.point.bad',
			values: { usd: Math.round(bad) }
		});
	}
	const ko = num(terms.knock_out);
	if (ko !== null)
		out.push({
			warn: (Math.abs(ko - spot) / spot) * 100 < 3,
			key: 'fx.point.ko_distance',
			values: { pct: ((Math.abs(ko - spot) / spot) * 100).toFixed(1) }
		});
	if (terms.structure === 'dci')
		out.push({
			warn: high((o) => o.p_convert) > 0.4,
			key: 'fx.point.convert',
			values: { pct: Math.round(high((o) => o.p_convert) * 100) }
		});
	const ratios = open.flatMap((f) => {
		const baseNotional = num(f.notional ?? terms.notional);
		if (baseNotional === null || baseNotional <= 0) return [];
		const levNotional = num(f.leveraged_notional ?? terms.leveraged_notional);
		return [levNotional === null ? 0 : levNotional / baseNotional];
	});
	if (ratios.length > 0) {
		const lev = Math.max(...ratios);
		out.push(
			lev > 1
				? { warn: true, key: 'fx.point.leverage', values: { times: lev.toFixed(1) } }
				: { warn: false, key: 'fx.point.no_leverage', values: {} }
		);
	}
	const strike = num(terms.strike);
	if (strike !== null && terms.side !== null) {
		const better = (strike / spot - 1) * 100 * (terms.side === 'buy' ? -1 : 1);
		out.push({
			warn: better <= 0,
			key: better > 0 ? 'fx.point.strike_better' : 'fx.point.strike_worse',
			values: { pct: Math.abs(better).toFixed(2) }
		});
	}
	const conditional = open.filter((f) => !f.firm).length;
	if (conditional > 0)
		out.push({ warn: true, key: 'fx.point.conditional', values: { n: conditional } });
	if (terms.knock_in !== null) out.push({ warn: true, key: 'fx.point.knock_in', values: {} });
	const last = open.at(-1)?.fixing_date;
	if (last !== undefined && daysBetween(today, last) > 12 * 30.5)
		out.push({
			warn: true,
			key: 'fx.point.term',
			values: { months: Math.round(daysBetween(today, last) / 30.5) }
		});
	return out;
}

type TermsRead = ValueOf<{ readonly kind: 'object'; readonly fields: typeof FX_TERMS_READ }>;
export function dealFrom(read: TermsRead) {
	const pair = (read.pair ?? '').toUpperCase().replace(/[^A-Z]/g, '');
	return {
		pair: pair.length === 6 ? pair : null,
		terms: {
			bank_reference: read.bank_reference ?? null,
			trade_date: read.trade_date ?? null,
			structure: read.structure ?? ('other' as const),
			structure_as_written: read.structure_as_written ?? null,
			side: read.side ?? null,
			notional_currency: read.notional_currency ?? null,
			notional: read.notional ?? null,
			leveraged_notional: read.leveraged_notional ?? null,
			strike: read.strike ?? null,
			knock_out: read.knock_out ?? null,
			knock_out_type: read.knock_out_type ?? null,
			knock_in: read.knock_in ?? null,
			spot_reference: read.spot_reference ?? null,
			forward_reference: read.forward_reference ?? null,
			forward_reference_date: read.forward_reference_date ?? null,
			target: read.target ?? null,
			target_rule: read.target_rule ?? ('prorata' as const),
			dci_deposit_currency: read.dci_deposit_currency ?? null,
			dci_deposit_amount: read.dci_deposit_amount ?? null,
			dci_yield_pct: read.dci_yield_pct ?? null,
			terms: read.terms ?? null
		},
		fixings: [...(read.fixings ?? [])]
			.sort((a, b) => cmpText(a.fixing_date, b.fixing_date))
			.map((f) => ({
				fixing_date: f.fixing_date,
				settlement_date: f.settlement_date ?? null,
				side: f.side ?? null,
				notional: f.notional ?? null,
				leveraged_notional: f.leveraged_notional ?? null,
				strike: f.strike ?? null,
				firm: f.firm ?? true,
				condition: f.condition ?? null,
				condition_side: f.condition_side ?? null,
				condition_level: f.condition_level ?? null,
				fixing_rate: f.fixing_rate ?? null
			}))
	};
}

export const refKey = (value: string | null | undefined) =>
	(value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

export type FxDealRow = FxTerms & {
	readonly id: string;
	readonly status: 'proposal' | 'draft' | 'live';
	readonly trade_date: string | null;
	readonly spot_reference: string | null;
	readonly forward_reference: string | null;
	readonly forward_reference_date: string | null;
	readonly dci_yield_pct: string | null;
	readonly fixings: readonly FxFixingFacts[];
};
type FxFixingInput = Pick<FxFixingFacts, 'id' | 'fixing_date' | 'firm'> &
	Partial<Omit<FxFixingFacts, 'id' | 'fixing_date' | 'firm'>> & { readonly note?: string | null };
type FxDealInput = Pick<FxDealRow, 'id' | 'status' | 'structure' | 'pair' | 'target_rule'> &
	Partial<Omit<FxDealRow, 'id' | 'status' | 'structure' | 'pair' | 'target_rule' | 'fixings'>> & {
		readonly notes?: string | null;
		readonly fixings: readonly FxFixingInput[];
	};

export function toFxDealRow(raw: FxDealInput) {
	return {
		id: raw.id,
		status: raw.status,
		structure: raw.structure,
		pair: raw.pair,
		side: raw.side ?? null,
		trade_date: raw.trade_date ?? null,
		notional_currency: raw.notional_currency ?? null,
		notional: raw.notional ?? null,
		leveraged_notional: raw.leveraged_notional ?? null,
		strike: raw.strike ?? null,
		knock_out: raw.knock_out ?? null,
		knock_out_type: raw.knock_out_type ?? null,
		knock_in: raw.knock_in ?? null,
		spot_reference: raw.spot_reference ?? null,
		forward_reference: raw.forward_reference ?? null,
		forward_reference_date: raw.forward_reference_date ?? null,
		target: raw.target ?? null,
		target_rule: raw.target_rule,
		dci_deposit_currency: raw.dci_deposit_currency ?? null,
		dci_deposit_amount: raw.dci_deposit_amount ?? null,
		dci_yield_pct: raw.dci_yield_pct ?? null,
		ended_on: raw.ended_on ?? null,
		notes: raw.notes ?? null,
		fixings: raw.fixings.map((f) => ({
			id: f.id,
			fixing_date: f.fixing_date,
			settlement_date: f.settlement_date ?? null,
			side: f.side ?? null,
			notional: f.notional ?? null,
			leveraged_notional: f.leveraged_notional ?? null,
			strike: f.strike ?? null,
			firm: f.firm,
			condition: f.condition ?? null,
			condition_side: f.condition_side ?? null,
			condition_level: f.condition_level ?? null,
			fixing_rate: f.fixing_rate ?? null,
			outcome: f.outcome ?? null,
			settled_amount: f.settled_amount ?? null,
			note: f.note ?? null
		}))
	};
}

export function dealView(deal: FxDealRow, rates: readonly FxRateRow[], today: string) {
	const worked = workOut(deal, deal.fixings);
	const result = new Map(worked.results.map((r) => [r.id, r]));
	const sorted = [...deal.fixings].sort((a, b) => cmpText(a.fixing_date, b.fixing_date));
	const open = sorted.filter(
		(f) => f.fixing_date >= today && (result.get(f.id)?.outcome ?? null) === null
	);
	const needsRate = sorted.filter(
		(f) => f.fixing_date < today && (result.get(f.id)?.outcome ?? null) === null
	);
	const spot = pairRate(deal.pair, today, rates);
	const q = usdOn(quote(deal.pair), today, rates);
	const usdPerQuote = q === null ? null : Number(q);
	const target = num(deal.target);
	return {
		worked,
		result,
		open,
		needsRate,
		spot,
		usdPerQuote,
		remaining_usd: remainingNotionalUsd(deal, open, today, rates),
		state: fxState(deal.status, worked, deal, deal.fixings, today),
		position: spot === null ? null : position(deal, open, spot, usdPerQuote),
		target_used_pct:
			target === null || target === 0 ? null : (Number(worked.target_used) / target) * 100,
		last: sorted.at(-1)?.fixing_date ?? null
	};
}

export type DealView = ReturnType<typeof dealView>;
export const WATCH_KEYS = [
	'fx.watch.ko',
	'fx.watch.past_ko',
	'fx.watch.target',
	'fx.watch.out',
	'fx.watch.dci',
	'fx.watch.last'
] as const;
export type WatchKey = (typeof WATCH_KEYS)[number];

export function watch(deal: FxDealRow, view: DealView, today: string) {
	const out: {
		readonly warn: boolean;
		readonly key: WatchKey;
		readonly values: Record<string, string | number>;
	}[] = [];
	const p = view.position;
	if (p !== null && p.ko_distance_pct !== null && (p.past_ko || p.ko_distance_pct < 3))
		out.push({
			warn: true,
			key: p.past_ko ? 'fx.watch.past_ko' : 'fx.watch.ko',
			values: { pct: p.ko_distance_pct.toFixed(1) }
		});
	if (view.target_used_pct !== null && view.target_used_pct >= 75)
		out.push({
			warn: true,
			key: 'fx.watch.target',
			values: { pct: view.target_used_pct.toFixed(0) }
		});
	if (p?.money === 'out') out.push({ warn: true, key: 'fx.watch.out', values: {} });
	const strike = num(deal.strike);
	if (
		deal.structure === 'dci' &&
		view.spot !== null &&
		strike !== null &&
		Math.abs(view.spot - strike) / view.spot < 0.01
	)
		out.push({ warn: true, key: 'fx.watch.dci', values: {} });
	if (view.last !== null && view.last >= today && daysBetween(today, view.last) <= 30)
		out.push({
			warn: false,
			key: 'fx.watch.last',
			values: { days: daysBetween(today, view.last) }
		});
	return out;
}

export const OPEN_DEALS = { where: { status: { in: ['draft', 'live'] } }, limit: 1000 } as const;
