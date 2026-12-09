import { sync, type SyncRow } from '@norbital-ai/fuselage';
import { BigDecimal, DateTime, Effect, Option, Schema } from 'effect';
import { addDays, decimal, text } from '../../../lib/calculations.js';
import { businessDays } from '../../../lib/fx.js';

const PATH =
	'monthly_statistical_bulletin_non610ora/exchange_rates_end_of_period_daily/views/exchange_rates_end_of_period_daily';
const KEY = /^([a-z]{3})_sgd(_100)?$/;
/** The central bank's own calendar: its days close in Singapore, published after midday (SGT, UTC+8). */
const ZONE = 'Asia/Singapore';
const PUBLISHED = 'T05:00:00Z';
/** A three-letter code is a currency field's value once it is upper case. */
const isCurrency = (code: string): code is Uppercase<string> => code === code.toUpperCase();
/** The feed's answer: one element per published day, a rate per currency key. */
const Answer = Schema.Struct({
	elements: Schema.Array(Schema.Record(Schema.String, Schema.Unknown))
});
/** What a read leaves: the window's days whose final rates are read, never asked for again. */
const Cursor = Schema.Struct({ final: Schema.Array(Schema.String) });

/**
 * The official daily rates: each of the last 16 days' weekdays the feed has not yet answered with a final rate is asked
 * for, and every currency the day publishes is saved as USD per unit (crossed through SGD; per-100 quotes divided
 * down). A preliminary rate is asked for again until it is final; a day with nothing published (a holiday) saves
 * nothing. `write` sends nothing: a rate Treasury keys in stays here, and the feed replaces it only on a day it
 * publishes (matched by currency and date).
 */
export default sync('fx_rate', 'mas_rates', {
	with: 'mas_rates',
	policies: ['fx_rates'],
	// three reads a day in the workspace's zone; today's rates are asked for once they are out
	every: '8h',
	read: function* ({ cursor }, ctx) {
		const today = ctx.today_in(ZONE);
		const out =
			DateTime.toEpochMillis(DateTime.makeUnsafe(ctx.now)) >=
			DateTime.toEpochMillis(DateTime.makeUnsafe(`${today}${PUBLISHED}`));
		const window = businessDays(addDays(today, -16), out ? today : addDays(today, -1));
		const known = Option.match(Schema.decodeUnknownOption(Cursor)(cursor), {
			onNone: (): readonly string[] => [],
			onSome: (kept) => kept.final
		});
		const due = window.filter((day) => !known.includes(day));
		if (due.length === 0) return { rows: [] };
		const published = yield* Effect.forEach(
			due,
			(day) =>
				ctx
					.request({
						method: 'GET',
						path: PATH,
						query: { end_of_day: day },
						output: { kind: 'json' }
					})
					.pipe(
						Effect.flatMap(Schema.decodeUnknownEffect(Answer)),
						Effect.map((answer) => ({ day, element: answer.elements[0] }))
					),
			{ concurrency: 'unbounded' }
		);
		const rows: SyncRow<'fx_rate'>[] = [];
		const final = new Set(known.filter((day) => window.some((one) => one === day)));
		for (const { day, element } of published) {
			if (element === undefined) continue;
			const sgd = new Map<Uppercase<string>, BigDecimal.BigDecimal>([['SGD', decimal('1')]]);
			for (const [k, v] of Object.entries(element)) {
				const m = KEY.exec(k);
				const code = m?.[1]?.toUpperCase();
				const n = typeof v === 'string' || typeof v === 'number' ? Number(v) : NaN;
				if (m === null || code === undefined || !isCurrency(code) || !Number.isFinite(n) || n <= 0)
					continue;
				sgd.set(code, BigDecimal.divideUnsafe(decimal(String(v)), decimal(m[2] ? '100' : '1')));
			}
			const usd = sgd.get('USD');
			if (usd === undefined) continue;
			const preliminary = String(element['preliminary']) === '1';
			for (const [currency, perUnit] of sgd)
				if (currency !== 'USD')
					rows.push({
						$id: `${currency}:${day}`,
						currency,
						rate_date: day,
						usd_per_unit: text(BigDecimal.divideUnsafe(perUnit, usd), 12),
						preliminary
					});
			if (!preliminary) final.add(day);
		}
		return { rows, cursor: { final: [...final].sort() } };
	},
	write: function* () {
		// a keyed rate never leaves this workspace: every change is acknowledged as local
	}
});
