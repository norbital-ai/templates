// Pure zero-runtime-dep portfolio report prompt assembly, position citation entries, and history service.
import {
	divDecimal,
	mulDecimal,
	subDecimal,
	type Instant,
	type PlainDate,
	type ScaledDecimal
} from '@norbital-ai/fuselage/pure';
import {
	HUNDRED,
	ZERO,
	costInBase,
	dec,
	formatDecimal,
	formatMoneyAmount,
	formatNumberDecimal,
	isPosition,
	round2,
	valueLine,
	type DateOfInstant,
	type Metrics,
	type RateOf,
	type Statement
} from '../book/+service.ts';
import {
	QUOTE_SOURCE,
	RATES_SOURCE,
	cite,
	movementOf,
	numbered,
	sourceOf,
	type Quote,
	type Read,
	type Source
} from '../market/+service.ts';

export const WRITING_RULES = [
	'1. Plain words. Short sentences. Plain prose, no lists, no markdown.',
	'2. No hype, no jokes, no filler, no repetition.',
	'3. Every number carries its unit, and its date where it has one.',
	'4. Every claim cites its source inline as "per [n]", n from the numbered sources. Leave out any claim you cannot cite.',
	'5. Cut anything that does not change a decision on this book.',
	'6. Never invent a figure, a headline or a source.'
].join('\n');

export const CALL_FIELDS = {
	headline: { kind: 'text' },
	happened: { kind: 'text' },
	matters: { kind: 'text' },
	call: { kind: 'enum', values: ['buy', 'sell', 'hold', 'watch'] },
	reason: { kind: 'text' },
	confidence: { kind: 'decimal', scale: 2, optional: true }
} as const;

export const CALL_INSTRUCTIONS =
	'headline: a plain headline. happened: one paragraph on what happened. matters: one paragraph on why it matters for this book. reason: one or two sentences behind the call. happened, matters and reason each cite at least one source as [n].';

export const fixedOrNull = (value: number | null): string | null =>
	value === null ? null : formatNumberDecimal(value, 2);

export const signalsOfQuote = (quote: Quote) => ({
	change_1w_pct: fixedOrNull(quote.change_1w_pct),
	change_1m_pct: fixedOrNull(quote.change_1m_pct),
	change_1y_pct: fixedOrNull(quote.year?.change_1y_pct ?? null),
	trend: quote.trend,
	money_flow: fixedOrNull(quote.flow?.money_flow ?? null),
	pressure: quote.flow?.pressure ?? null,
	rsi: fixedOrNull(quote.rsi),
	from_high_pct: fixedOrNull(quote.year?.from_high_pct ?? null),
	volatility_pct: fixedOrNull(quote.volatility_pct)
});

export const tradingSummary = (quote: Quote): string =>
	[
		quote.change_pct === null ? '' : `day ${quote.change_pct}%`,
		quote.change_1w_pct === null ? '' : `week ${quote.change_1w_pct}%`,
		quote.change_1m_pct === null ? '' : `month ${quote.change_1m_pct}%`,
		quote.year === null ? '' : `year ${quote.year.change_1y_pct}%`,
		quote.trend === null
			? ''
			: `trend ${quote.trend} (price and 50-session average against the 200-session average)`,
		quote.flow === null
			? ''
			: `20-session money flow ${quote.flow.money_flow} (${quote.flow.pressure} pressure)`,
		quote.volume_ratio === null ? '' : `volume ${quote.volume_ratio}x its 20-session average`,
		quote.rsi === null ? '' : `RSI(14) ${quote.rsi}`,
		quote.year === null ? '' : `${quote.year.from_high_pct}% from the 52-week high`,
		quote.volatility_pct === null ? '' : `volatility ${quote.volatility_pct}% a year`
	]
		.filter((part) => part.length > 0)
		.join(', ');

export type MarketRow = {
	readonly symbol: string;
	readonly instrument: string;
	readonly level: string;
	readonly change_pct: string | null;
	readonly change_1w_pct: string | null;
	readonly change_1m_pct: string | null;
	readonly change_1y_pct: string | null;
	readonly trend: Quote['trend'];
	readonly pressure: NonNullable<Quote['flow']>['pressure'] | null;
};

export const marketRowOf = (symbol: string, instrument: string, quote: Quote): MarketRow => ({
	symbol,
	instrument,
	level: formatNumberDecimal(quote.price, 2),
	change_pct: fixedOrNull(quote.change_pct),
	change_1w_pct: fixedOrNull(quote.change_1w_pct),
	change_1m_pct: fixedOrNull(quote.change_1m_pct),
	change_1y_pct: fixedOrNull(quote.year?.change_1y_pct ?? null),
	trend: quote.trend,
	pressure: quote.flow?.pressure ?? null
});

export const dedupeMarkets = (rows: readonly MarketRow[]): MarketRow[] => {
	const seen = new Set<string>();
	const unique: MarketRow[] = [];
	for (const row of rows) {
		const key = row.symbol.toUpperCase();
		if (seen.has(key)) continue;
		seen.add(key);
		unique.push(row);
	}
	return unique;
};

export type AnalysedPosition<ID extends string = string> = {
	readonly id: ID;
	readonly instrument: string;
	readonly symbol: string | null;
	readonly asset_class: string;
	readonly currency: Uppercase<string>;
	readonly research_direction: string | null;
	readonly quote: Quote | null;
	readonly live_change_pct: string | null;
	readonly value: ScaledDecimal;
	readonly cost: ScaledDecimal | null;
	readonly pnl: ScaledDecimal | null;
	readonly pnl_pct: ScaledDecimal | null;
	readonly pages: readonly Read[];
};

export type PositionPromptPlan = {
	readonly prompt: string;
	readonly lineKeyById: ReadonlyMap<string, string>;
	readonly allowedSourcesById: ReadonlyMap<string, readonly (Source | undefined)[]>;
};

export const buildPositionsPrompt = (input: {
	readonly today: string;
	readonly base: string;
	readonly reportFocus: string;
	readonly positions: readonly AnalysedPosition[];
}): PositionPromptPlan | null => {
	const eligible = input.positions.filter((one) => one.pages.length > 0 || one.quote !== null);
	if (eligible.length === 0) return null;

	const lineKeyById = new Map<string, string>();
	const ranges: { readonly id: string; readonly start: number; readonly sources: Source[] }[] = [];
	const blockLines: string[] = [];
	let sourceNumber = 1;

	for (const [index, one] of eligible.entries()) {
		const key = `L${index + 1}`;
		lineKeyById.set(one.id, key);
		const costPart =
			one.cost === null ? 'cost unavailable' : `cost ${input.base} ${formatMoneyAmount(one.cost)}`;
		const pnlPart =
			one.pnl === null
				? 'P&L unavailable'
				: `P&L ${input.base} ${formatMoneyAmount(one.pnl)}${one.pnl_pct === null ? '' : ` (${formatDecimal(one.pnl_pct)}%)`}`;
		const facts = [
			`Line ${key}:`,
			`Holding: ${one.instrument} (${one.symbol ?? 'no ticker'}), ${one.asset_class}, ${one.currency}.`,
			`Per [1]: ${costPart}, worth ${input.base} ${formatMoneyAmount(one.value)}, ${pnlPart}.`,
			one.quote ? `Per [1], the trading: ${tradingSummary(one.quote)}.` : '',
			one.research_direction ? `Research direction: ${one.research_direction}.` : ''
		];

		const start = sourceNumber;
		const lineSources: Source[] = [];
		for (const page of one.pages) {
			const src = sourceOf(page);
			lineSources.push(src);
			const num = ++sourceNumber;
			facts.push(
				`[${num}] ${src.publisher}: ${page.label}${page.text ? ` — ${page.text.slice(0, 900)}` : ''}`
			);
		}
		ranges.push({ id: one.id, start, sources: lineSources });
		blockLines.push(...facts.filter((part) => part.length > 0));
	}

	const allowedSourcesById = new Map<string, readonly (Source | undefined)[]>();
	for (const { id, start, sources } of ranges) {
		const allowed: (Source | undefined)[] = Array.from({ length: sourceNumber }, () => undefined);
		allowed[0] = QUOTE_SOURCE;
		for (const [offset, src] of sources.entries()) {
			allowed[start + offset] = src;
		}
		allowedSourcesById.set(id, allowed);
	}

	const prompt = [
		`Today is ${input.today}. The book is valued in ${input.base}.`,
		input.reportFocus ? `Standing report focus: ${input.reportFocus}` : '',
		`[1] ${QUOTE_SOURCE.publisher}: ${QUOTE_SOURCE.title}`,
		...blockLines,
		`One section per line, with its key in line. ${CALL_INSTRUCTIONS} A section cites [1] and its own line's sources only.`
	]
		.filter((part) => part.length > 0)
		.join('\n');

	return { prompt, lineKeyById, allowedSourcesById };
};

export type ModelSection = {
	readonly line: string;
	readonly headline: string;
	readonly happened: string;
	readonly matters: string;
	readonly call: 'buy' | 'sell' | 'hold' | 'watch';
	readonly reason: string;
	readonly confidence?: string | null;
};

export type BasePositionEntry = {
	readonly holding_id: string;
	readonly instrument: string;
	readonly symbol: string | null;
	readonly currency: Uppercase<string>;
	readonly value: string;
	readonly weight: string;
	readonly change_pct: string | null;
	readonly pnl: string | null;
	readonly pnl_pct: string | null;
};

export type CitedPositionEntry = BasePositionEntry & {
	readonly call: ModelSection['call'];
	readonly headline: string;
	readonly analysis: string;
	readonly confidence: string | null;
};

export type PositionReportResult =
	| {
			readonly entry: BasePositionEntry;
			readonly cited: null;
	  }
	| {
			readonly entry: CitedPositionEntry;
			readonly cited: {
				readonly entry: CitedPositionEntry;
				readonly sources: readonly Source[];
			};
	  };

export const buildPositionReportEntry = (input: {
	readonly position: AnalysedPosition;
	readonly totalAssets: ScaledDecimal;
	readonly modelSection: ModelSection | null;
	readonly allowedSources: readonly (Source | undefined)[];
}): PositionReportResult => {
	const { position, totalAssets, modelSection, allowedSources } = input;
	const weight =
		totalAssets.value > 0n
			? round2(
					divDecimal(mulDecimal(position.value, HUNDRED), totalAssets, 2, 'half-from-zero') ?? ZERO
				)
			: ZERO;

	const baseLine: BasePositionEntry = {
		holding_id: position.id,
		instrument: position.instrument,
		symbol: position.symbol,
		currency: position.currency,
		value: formatDecimal(position.value, 2),
		weight: formatDecimal(weight, 2),
		change_pct: position.live_change_pct,
		pnl: position.pnl === null ? null : formatDecimal(position.pnl, 2),
		pnl_pct: position.pnl_pct === null ? null : formatDecimal(position.pnl_pct, 2)
	};

	if (modelSection === null) return { entry: baseLine, cited: null };

	const happened = cite(modelSection.happened, allowedSources);
	const matters = cite(modelSection.matters, allowedSources);
	const reason = cite(modelSection.reason, allowedSources);
	if (!happened || !matters || !reason) {
		return { entry: baseLine, cited: null };
	}

	const fullEntry: CitedPositionEntry = {
		...baseLine,
		call: modelSection.call,
		headline: modelSection.headline,
		analysis: [
			`**What happened:** ${happened.text}`,
			`**Why it matters for the book:** ${matters.text}`,
			`**Call:** ${modelSection.call.toUpperCase()}. ${reason.text}`
		].join('\n\n'),
		confidence: modelSection.confidence ?? null
	};

	return {
		entry: fullEntry,
		cited: {
			entry: fullEntry,
			sources: [...happened.sources, ...matters.sources, ...reason.sources]
		}
	};
};

export type PnlHistoryEntry = {
	readonly date: PlainDate;
	readonly pnl: string;
	readonly pnl_pct?: string | null;
};

export const nextPnlHistory = (
	existing: readonly PnlHistoryEntry[] | null | undefined,
	today: PlainDate,
	pnl: ScaledDecimal | null,
	pnlPct: ScaledDecimal | null,
	maxDays = 90
): readonly PnlHistoryEntry[] | undefined => {
	if (pnl === null) return undefined;
	return [
		...(existing ?? []).filter((entry) => entry.date !== today),
		{
			date: today,
			pnl: formatDecimal(pnl, 2),
			pnl_pct: pnlPct === null ? null : formatDecimal(pnlPct, 2)
		}
	]
		.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
		.slice(-maxDays);
};

export const formatTotalsLine = (input: {
	readonly base: string;
	readonly netAssets: ScaledDecimal;
	readonly dayChange: ScaledDecimal | null;
	readonly previousDate?: string;
}): string => {
	const delta =
		input.dayChange === null
			? ''
			: ` (${input.dayChange.value < 0n ? '' : '+'}${formatMoneyAmount(input.dayChange)} since ${input.previousDate})`;
	return `net assets ${input.base} ${formatMoneyAmount(input.netAssets)}${delta}`;
};

export const buildDataLine = (input: {
	readonly asOf: string;
	readonly latestStatementDate?: string;
	readonly hasQuotes: boolean;
	readonly hasRates: boolean;
}): string =>
	[
		`Data as of ${input.asOf}`,
		input.latestStatementDate === undefined
			? ''
			: `; holdings per the statement of ${input.latestStatementDate}`,
		input.hasQuotes
			? `; prices per [${QUOTE_SOURCE.publisher}](${QUOTE_SOURCE.url})`
			: '; no quote answered',
		input.hasRates
			? `; rates per [${RATES_SOURCE.publisher}](${RATES_SOURCE.url})`
			: `; no rate answered, so lines stand at the statement's rates`,
		'.'
	].join('');

export const buildLeadPrompt = (input: {
	readonly today: string;
	readonly totals: string;
	readonly metrics: Metrics;
	readonly reportFocus: string;
	readonly markets: readonly MarketRow[];
	readonly sections: readonly {
		readonly symbol: string | null;
		readonly instrument: string;
		readonly headline: string;
	}[];
	readonly marketReads: readonly Read[];
	readonly sources: readonly Source[];
}): string =>
	[
		`Today is ${input.today}. Per [1] and [2]: ${input.totals}; invested ${formatMoneyAmount(input.metrics.invested)}, cash ${formatMoneyAmount(input.metrics.cash)}, owed ${formatMoneyAmount(input.metrics.liabilities)}.`,
		input.reportFocus ? `Standing report focus: ${input.reportFocus}` : '',
		`Per [1]: ${input.markets.map((one) => `${one.instrument} ${one.change_pct === null ? 'no change read' : `${one.change_pct}% on the day`}${one.change_1m_pct === null ? '' : `, ${one.change_1m_pct}% on the month`}${one.trend === null ? '' : `, trend ${one.trend}`}${one.pressure === null ? '' : `, ${one.pressure} pressure`}`).join('; ')}.`,
		'Sections in this report:',
		input.sections.map((one) => `- ${one.symbol ?? one.instrument}: ${one.headline}`).join('\n') ||
			'- none',
		'What the agent read on the market:',
		input.marketReads.map((one) => `- ${one.label}: ${one.text.slice(0, 1200)}`).join('\n') ||
			'- nothing',
		'Sources:',
		numbered(input.sources),
		'lead: one sentence, the single most important thing for this book today. market: one short paragraph explaining the move. Both cite at least one source as [n].'
	]
		.filter((part) => part.length > 0)
		.join('\n');

export const buildFxUsed = (
	rates: ReadonlyMap<string, number>,
	base: string,
	usedCurrencies: ReadonlySet<string>
) =>
	[...rates]
		.filter(([code]) => code !== base && usedCurrencies.has(code))
		.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
		.map(([code, rate]) => ({
			pair: `${code}/${base}`,
			rate: formatNumberDecimal(rate, 6)
		}));

export type ReportWarningCategory =
	'fx' | 'quote' | 'benchmark' | 'research' | 'model' | 'delivery';

export type ReportWarning = {
	readonly category: ReportWarningCategory;
	readonly subject: string;
	readonly message: string;
};

export type LiveSnapshot<TInstant extends string = Instant> = ReturnType<typeof signalsOfQuote> & {
	readonly quote_basis: {
		readonly source: string;
		readonly currency: string;
		readonly base_currency: string;
		readonly observed_at: Quote['observedAt'];
	};
	readonly live_price: string;
	readonly live_change_pct: string | null;
	readonly live_value_base: string;
	readonly price_updated_at: TInstant;
	readonly volume_ratio: string | null;
	readonly movement: ReturnType<typeof movementOf>;
};

export type EvaluatedBookLine<TRow, TInstant extends string = Instant> = {
	readonly row: TRow;
	readonly ticker: string | null;
	readonly quote: (Quote & { readonly source: string }) | null;
	readonly live: LiveSnapshot<TInstant> | null;
	readonly value: ScaledDecimal;
	readonly cost: ScaledDecimal | null;
	readonly pnl: ScaledDecimal | null;
	readonly pnl_pct: ScaledDecimal | null;
	readonly warnings: readonly ReportWarning[];
};

export const evaluateBookLine = <
	TRow extends Statement & {
		readonly instrument: string;
		readonly symbol: string | null;
		readonly asset_class: string;
	},
	TInstant extends string
>(input: {
	readonly row: TRow;
	readonly ticker: string | null;
	readonly quote: (Quote & { readonly source: string }) | null;
	readonly rateOf: RateOf;
	readonly base: string;
	readonly now: TInstant;
	readonly dateOf: DateOfInstant;
}): EvaluatedBookLine<TRow, TInstant> => {
	const { row, ticker, quote, rateOf, base, now, dateOf } = input;
	const warnings: ReportWarning[] = [];
	const valued =
		quote === null ? null : { price: quote.price, currency: quote.currency ?? row.currency };
	if (quote !== null && valued !== null && rateOf(valued.currency) === undefined) {
		warnings.push({
			category: 'fx',
			subject: valued.currency,
			message: `No ${valued.currency}/${base} FX rate available to revalue ${row.symbol ?? row.instrument}; statement rate kept.`
		});
	}
	const { value, unconverted } = valueLine(row, valued, rateOf, base, dateOf);
	if (unconverted) {
		warnings.push({
			category: 'fx',
			subject: row.currency,
			message: `No ${row.currency}/${base} FX rate available to value ${row.symbol ?? row.instrument} in ${base}.`
		});
	}

	const live: LiveSnapshot<TInstant> | null =
		quote && valued && rateOf(valued.currency) !== undefined
			? {
					quote_basis: {
						source: quote.source,
						currency: valued.currency,
						base_currency: base,
						observed_at: quote.observedAt
					},
					live_price: formatNumberDecimal(quote.price, 4),
					live_change_pct:
						quote.change_pct === null ? null : formatNumberDecimal(quote.change_pct, 2),
					live_value_base: formatDecimal(value, 2),
					price_updated_at: now,
					volume_ratio:
						quote.volume_ratio === null ? null : formatNumberDecimal(quote.volume_ratio, 2),
					movement: movementOf(quote.volume_ratio),
					...signalsOfQuote(quote)
				}
			: null;

	const position = isPosition(row);
	const cost = position ? costInBase(row, rateOf, base) : null;
	if (position && row.cost_value !== null && cost === null && !unconverted) {
		warnings.push({
			category: 'fx',
			subject: row.currency,
			message: `No ${row.currency}/${base} FX rate available to convert cost for ${row.symbol ?? row.instrument}.`
		});
	}
	const pnl = !position || unconverted || cost === null ? null : round2(subDecimal(value, cost));
	const pnl_pct =
		pnl !== null && cost !== null && cost.value > 0n
			? (divDecimal(mulDecimal(pnl, HUNDRED), cost, 2, 'half-from-zero') ?? null)
			: null;

	return { row, ticker, quote, live, value, cost, pnl, pnl_pct, warnings };
};

export const buildHoldingResearchResult = <TInstant extends string>(input: {
	readonly instrument: string;
	readonly symbol: string | null;
	readonly existingHistory: readonly PnlHistoryEntry[] | null | undefined;
	readonly live: LiveSnapshot<TInstant> | null;
	readonly position: AnalysedPosition;
	readonly totalAssets: ScaledDecimal;
	readonly lineKey: string | undefined;
	readonly batchSections: readonly ModelSection[];
	readonly batchFailureMessage: string | null;
	readonly allowedSources: readonly (Source | undefined)[];
	readonly today: PlainDate;
	readonly now: TInstant;
	readonly maxPnlDays: number;
}) => {
	const {
		instrument,
		symbol,
		existingHistory,
		live,
		position,
		totalAssets,
		lineKey,
		batchSections,
		batchFailureMessage,
		allowedSources,
		today,
		now,
		maxPnlDays
	} = input;
	const name = symbol ?? instrument;
	const modelSection =
		lineKey === undefined ? null : (batchSections.find((one) => one.line === lineKey) ?? null);
	const { entry, cited } = buildPositionReportEntry({
		position,
		totalAssets,
		modelSection,
		allowedSources
	});

	const logLine = `model ${name}: ${
		lineKey === undefined
			? 'nothing read'
			: batchFailureMessage !== null
				? `failed (${batchFailureMessage})`
				: cited
					? cited.entry.call
					: 'dropped, uncited'
	}`;

	const history = nextPnlHistory(
		existingHistory,
		today,
		position.pnl,
		position.pnl_pct,
		maxPnlDays
	);
	const patch = {
		...(live ?? {}),
		...(history === undefined ? {} : { pnl_history: history }),
		...(cited === null
			? {}
			: {
					research_summary: cited.entry.analysis,
					research_at: now
				}),
		...(position.pages.length === 0
			? {}
			: {
					insights: position.pages.slice(0, 6).map((one) => ({
						headline: one.label.slice(0, 300),
						source_name: sourceOf(one).publisher,
						url: one.url
					}))
				})
	};

	return { entry, cited, logLine, patch };
};

export const collectLeadSources = (
	marketReads: readonly Read[],
	citedSources: readonly Source[]
): readonly Source[] => [
	...new Set([QUOTE_SOURCE, RATES_SOURCE, ...marketReads.map(sourceOf), ...citedSources])
];

export const computeDayChange = (
	netAssets: ScaledDecimal,
	previous: { readonly base_currency: string; readonly net_assets: string } | undefined,
	base: string
): ScaledDecimal | null =>
	previous && previous.base_currency === base
		? round2(subDecimal(netAssets, dec(previous.net_assets)))
		: null;

export const latestStatementDateOf = (
	rows: readonly { readonly price_date: string | null }[]
): string | undefined =>
	rows
		.flatMap((one) => (one.price_date === null ? [] : [one.price_date]))
		.sort()
		.at(-1);

export const collectUsedCurrencies = (
	book: readonly {
		readonly row: { readonly currency: string };
		readonly quote: { readonly currency: string | null } | null;
	}[]
): ReadonlySet<string> =>
	new Set(
		book.flatMap(({ row, quote }) =>
			quote?.currency ? [row.currency, quote.currency] : [row.currency]
		)
	);

export const collectMarkets = (
	benchmarkRows: readonly (MarketRow | null)[],
	book: readonly {
		readonly row: { readonly instrument: string };
		readonly ticker: string | null;
		readonly quote: Quote | null;
	}[]
): readonly MarketRow[] =>
	dedupeMarkets([
		...benchmarkRows.filter((row): row is MarketRow => row !== null),
		...book.flatMap(({ row, ticker, quote }) =>
			quote && ticker ? [marketRowOf(ticker, row.instrument, quote)] : []
		)
	]);

export const toAnalysedPositions = <
	TRow extends {
		readonly id: string;
		readonly instrument: string;
		readonly symbol: string | null;
		readonly asset_class: string;
		readonly currency: Uppercase<string>;
		readonly research_direction: string | null;
	},
	TInstant extends string
>(
	book: readonly EvaluatedBookLine<TRow, TInstant>[],
	reads: ReadonlyMap<string, readonly Read[]>
): readonly AnalysedPosition<TRow['id']>[] =>
	book.flatMap((item) =>
		isPosition(item.row)
			? [
					{
						id: item.row.id,
						instrument: item.row.instrument,
						symbol: item.row.symbol,
						asset_class: item.row.asset_class,
						currency: item.row.currency,
						research_direction: item.row.research_direction,
						quote: item.quote,
						live_change_pct: item.live ? item.live.live_change_pct : null,
						value: item.value,
						cost: item.cost,
						pnl: item.pnl,
						pnl_pct: item.pnl_pct,
						pages: reads.get(item.row.id) ?? []
					}
				]
			: []
	);

export const assembleDailyReport = <TInstant extends string>(input: {
	readonly base: Uppercase<string>;
	readonly now: TInstant;
	readonly asOf: string;
	readonly latestStatementDate: string | undefined;
	readonly totals: string;
	readonly dayChange: ScaledDecimal | null;
	readonly metrics: Metrics;
	readonly markets: readonly MarketRow[];
	readonly rates: ReadonlyMap<string, number>;
	readonly usedCurrencies: ReadonlySet<string>;
	readonly sections: readonly CitedPositionEntry[];
	readonly positions: readonly (BasePositionEntry | CitedPositionEntry)[];
	readonly citedSources: readonly Source[];
	readonly leadSources: readonly Source[];
	readonly leadOutput: { readonly lead: string; readonly market: string } | null;
	readonly leadFailureMessage: string | null;
	readonly warnings: readonly ReportWarning[];
}) => {
	const {
		base,
		now,
		asOf,
		latestStatementDate,
		totals,
		dayChange,
		metrics,
		markets,
		rates,
		usedCurrencies,
		sections,
		positions,
		citedSources,
		leadSources,
		leadOutput,
		leadFailureMessage,
		warnings
	} = input;

	const quoted = markets.length > 0;
	const dataLine = buildDataLine({
		asOf,
		...(latestStatementDate === undefined ? {} : { latestStatementDate }),
		hasQuotes: quoted,
		hasRates: rates.size > 0
	});

	const lead = leadOutput && cite(leadOutput.lead, leadSources);
	const move = leadOutput && cite(leadOutput.market, leadSources);
	const leadLogLine = `model lead: ${
		leadFailureMessage !== null
			? `failed (${leadFailureMessage})`
			: `${lead ? 'cited' : 'dropped, uncited'}; market ${move ? 'cited' : 'dropped, uncited'}`
	}`;

	const headline =
		lead?.text ??
		`${totals.charAt(0).toUpperCase()}${totals.slice(1)}${quoted ? `, per [${QUOTE_SOURCE.publisher}](${QUOTE_SOURCE.url})` : ''}.`;
	const summary = [
		`- Markets: ${totals}`,
		...sections.slice(0, 3).map((one) => `- ${one.symbol ?? one.instrument}: ${one.headline}`)
	].join('\n');

	const sources = [
		...new Map(
			[...citedSources, ...(lead?.sources ?? []), ...(move?.sources ?? [])].map((one) => [
				one.url,
				{ ...one, at: now }
			])
		).values()
	];

	const filed = {
		base_currency: base,
		headline,
		summary,
		markets: [...markets],
		market_view: [dataLine, move?.text ?? ''].filter((part) => part.length > 0).join('\n\n'),
		net_assets: formatDecimal(metrics.net_assets, 2),
		invested: formatDecimal(metrics.invested, 2),
		cash: formatDecimal(metrics.cash, 2),
		liabilities: formatDecimal(metrics.liabilities, 2),
		unrealised_pl: metrics.unrealised_pl === null ? null : formatDecimal(metrics.unrealised_pl, 2),
		day_change: dayChange === null ? null : formatDecimal(dayChange, 2),
		allocation: metrics.allocation.map((one) => ({
			label: one.label,
			value: formatDecimal(one.value, 2),
			weight: formatDecimal(one.weight, 2)
		})),
		exposure: metrics.exposure.map((one) => ({
			currency: one.label,
			value: formatDecimal(one.value, 2),
			weight: formatDecimal(one.weight, 2)
		})),
		fx_used: buildFxUsed(rates, base, usedCurrencies),
		positions: [...positions],
		sources,
		warnings: [...warnings]
	};

	return { headline, summary, leadLogLine, filed };
};
