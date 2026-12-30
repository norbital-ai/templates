import { sync, type SyncRow } from '@norbital-ai/fuselage';
import { DateTime, Effect, Option, Schema } from 'effect';
import {
	addDays,
	decimal,
	ratio,
	text,
	type ScaledDecimal
} from '../../../service/calculations/+service.ts';
import { businessDays } from '../../../service/fx/+service.ts';

const PATH =
	'monthly_statistical_bulletin_non610ora/exchange_rates_end_of_period_daily/views/exchange_rates_end_of_period_daily';
const KEY = /^([a-z]{3})_sgd(_100)?$/;
/** The central bank's own calendar: its days close in Singapore, published after midday (SGT, UTC+8). */
const ZONE = 'Asia/Singapore';
const PUBLISHED = 'T05:00:00Z';
const isCurrency = (code: string): code is Uppercase<string> => code === code.toUpperCase();
const Answer = Schema.Struct({
	elements: Schema.Array(Schema.Record(Schema.String, Schema.Unknown))
});
const Cursor = Schema.Struct({
	final: Schema.Array(Schema.String),
	holidays: Schema.optionalKey(Schema.Array(Schema.String))
});

export default sync('fx_rate', 'mas_rates', {
	with: 'mas_rates',
	policies: ['fx_rates'],
	starters: ['treasury'],
	read: function* ({ cursor }, ctx) {
		const today = ctx.today_in(ZONE);
		const out =
			DateTime.toEpochMillis(DateTime.makeUnsafe(ctx.now)) >=
			DateTime.toEpochMillis(DateTime.makeUnsafe(`${today}${PUBLISHED}`));
		const window = businessDays(addDays(today, -16), out ? today : addDays(today, -1));
		const parsedCursor: {
			readonly final: readonly string[];
			readonly holidays: readonly string[];
		} = Option.match(Schema.decodeUnknownOption(Cursor)(cursor), {
			onNone: () => ({ final: [], holidays: [] }),
			onSome: (kept) => ({ final: kept.final, holidays: kept.holidays ?? [] })
		});
		const skip = new Set([...parsedCursor.final, ...parsedCursor.holidays]);
		const due = window.filter((day) => !skip.has(day));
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
			{ concurrency: 4 }
		);
		const rows: SyncRow<'fx_rate'>[] = [];
		const inWindow = new Set<string>(window);
		const final = new Set(parsedCursor.final.filter((day) => inWindow.has(day)));
		const holidays = new Set(parsedCursor.holidays.filter((day) => inWindow.has(day)));
		for (const { day, element } of published) {
			if (element === undefined) {
				if (day < today) holidays.add(day);
				continue;
			}
			const sgd = new Map<Uppercase<string>, ScaledDecimal>([['SGD', decimal('1')]]);
			for (const [k, v] of Object.entries(element)) {
				const m = KEY.exec(k);
				const code = m?.[1]?.toUpperCase();
				const n = typeof v === 'string' || typeof v === 'number' ? Number(v) : NaN;
				if (m === null || code === undefined || !isCurrency(code) || !Number.isFinite(n) || n <= 0)
					continue;
				const perUnit = ratio(decimal(String(v)), decimal(m[2] ? '100' : '1'), 16);
				if (perUnit !== null) sgd.set(code, perUnit);
			}
			const usd = sgd.get('USD');
			if (usd === undefined) continue;
			const preliminary = String(element['preliminary']) === '1';
			for (const [currency, perUnit] of sgd) {
				if (currency === 'USD') continue;
				const usdPerUnit = ratio(perUnit, usd, 12);
				if (usdPerUnit !== null)
					rows.push({
						$id: `${currency}:${day}`,
						currency,
						rate_date: day,
						usd_per_unit: text(usdPerUnit, 12),
						preliminary
					});
			}
			if (!preliminary) final.add(day);
		}
		return { rows, cursor: { final: [...final].sort(), holidays: [...holidays].sort() } };
	},
	write: function* () {
		// a keyed rate never leaves this workspace: every change is acknowledged as local
	}
});
