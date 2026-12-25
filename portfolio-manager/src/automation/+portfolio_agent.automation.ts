import { BigDecimal, DateTime, Effect, Option, Result } from 'effect';
import { automation, is_instance, msg, type CreateInput } from '@norbital-ai/fuselage';
import { isConnected } from '../lib/portfolio/channel.ts';
import {
	NEWS_URL,
	QUOTE_URL,
	RATES_URL,
	movementOf,
	parseHeadlines,
	parseQuote,
	parseRates,
	QUOTE_SOURCE,
	RATES_SOURCE,
	cite,
	numbered,
	quoteSymbol,
	readPage,
	search,
	sourceOf,
	unlinked,
	type Quote,
	type Read,
	type Source
} from '../lib/portfolio/market.ts';
import { computeMetrics, costInBase, isPosition, lineValue } from '../lib/portfolio/book.ts';

/** How many dated P&L entries a line keeps, and how many of the largest lines are researched in the browser. */
const PNL_DAYS = 90;
const RESEARCHED = 6;
/** The most lines a book and the most subscribers a report has; a run past either refuses rather than leave some out. */
const LINES = 200;
const SUBSCRIBERS = 1000;
/** Plain web reads (quotes, news feeds) in flight at once; the browser has one tab, so its pages go one at a time. */
const READS = 4;
/** The base currency of a workspace with no `portfolio_settings` row. */
const DEFAULT_CURRENCY = 'USD';
/** How the report is written: the model's instructions and the agent brief carry the same rules. */
const WRITING = [
	'1. Plain words. Short sentences. Plain prose, no lists, no markdown.',
	'2. No hype, no jokes, no filler, no repetition.',
	'3. Every number carries its unit, and its date where it has one.',
	'4. Every claim cites its source inline as "per [n]", n from the numbered sources. Leave out any claim you cannot cite.',
	'5. Cut anything that does not change a decision on this book.',
	'6. Never invent a figure, a headline or a source.'
].join('\n');

/** A figure as the stored decimal, two places. */
const fixed = (value: number): string =>
	BigDecimal.format(
		BigDecimal.scale(
			BigDecimal.round(BigDecimal.fromNumberUnsafe(value), {
				scale: 2,
				mode: 'half-from-zero'
			}),
			2
		)
	);
/** Nullable variant of `fixed`: null stays null. */
const fixedOrNull = (value: number | null): string | null => (value === null ? null : fixed(value));
/** The signals as stored on a holding and a markets row. */
const signals = (quote: Quote) => ({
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
/** The trading in words for the model: only what the bars carried. */
const tradingOf = (quote: Quote) =>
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

/**
 * The one agent. Once a day it prices the book, measures each line's trading, files each line's P&L for the day,
 * researches the market and the largest lines in its browser, asks the model for the market view and one call per
 * position, files the day's report and sends it to every subscriber through the envoy's accounts.
 */
export default automation({
	description: 'automations.portfolio_agent.description',
	input: { send: { kind: 'bool', optional: true, default: true } },
	// market data and the date move the report, so the cron never rests on an unchanged database
	on: [{ cron: '0 8 * * *' }],
	policies: ['portfolio_automation'],
	run: function* (input, ctx) {
		/** What the run read and found, step by step: logged once at the end. */
		const log: string[] = [];
		/** What it could not do, for the book's owner: kept on the report. */
		const warnings: NonNullable<CreateInput<'report'>['warnings']>[number][] = [];
		const warn = (
			category: (typeof warnings)[number]['category'],
			subject: string,
			message: string
		) => warnings.push({ category, subject, message });
		const read = (url: string, raw = false) =>
			ctx.web.read(url, { raw }).pipe(
				Effect.tapCause((cause) => Effect.logWarning(`web.read failed for ${url}`, cause)),
				Effect.result
			);

		yield* ctx.progress({ text: 'Reading book and settings', ratio: 0.05 });

		const { holding, portfolio_settings, report_subscription } = yield* Effect.all(
			{
				holding: ctx.query.holding({
					name: 'default',
					order_by: { value_base: 'desc' },
					limit: LINES
				}),
				portfolio_settings: ctx.query.portfolio_settings({ name: 'default', limit: 2 }),
				report_subscription: ctx.query.report_subscription({ name: 'row', limit: SUBSCRIBERS })
			},
			{ concurrency: 'unbounded' }
		);
		if (portfolio_settings.rows.length > 1) return yield* ctx.refuse('errors.settings_ambiguous');
		if (holding.next !== null)
			return yield* ctx.refuse('errors.book_too_large', { values: { lines: String(LINES) } });
		if (input.send !== false && report_subscription.next !== null)
			return yield* ctx.refuse('errors.too_many_subscribers', {
				values: { subscribers: String(SUBSCRIBERS) }
			});
		const settings = portfolio_settings.rows[0];
		const base = settings?.base_currency ?? DEFAULT_CURRENCY;
		const reportFocus = settings?.report_focus?.trim() ?? '';
		const subscribers = input.send === false ? [] : report_subscription.rows.map((one) => one.user);
		if (holding.rows.length === 0) return;
		/**
		 * Delivery channel selection: explicit `portfolio_settings.report_channel`, else auto-fallback only when
		 * exactly one connected chat envoy channel exists. Never queues on unpaired channels or duplicates across many.
		 */
		const { sys_envoy, sys_envoy_channel, sys_integration } = yield* Effect.all(
			{
				sys_envoy: ctx.query.sys_envoy({
					name: 'default',
					where: { active: { eq: true } },
					limit: 100,
					omit: [
						'audience',
						'task',
						'policies',
						'group_messages',
						'delegation',
						'triage',
						'triage_scope',
						'dm'
					]
				}),
				sys_envoy_channel: ctx.query.sys_envoy_channel({
					name: 'default',
					where: { active: { eq: true } },
					limit: 100,
					omit: ['scope', 'group_messages']
				}),
				sys_integration: ctx.query.sys_integration({
					name: 'default',
					where: { active: { eq: true }, owner: { is_null: true } },
					limit: 100,
					omit: ['configuration', 'import_start', 'listen', 'classifier']
				})
			},
			{ concurrency: 'unbounded' }
		);
		const chatInstanceId = (one: (typeof sys_integration.rows)[number]) =>
			is_instance('whatsapp', one) ||
			is_instance('telegram', one) ||
			is_instance('slack', one) ||
			is_instance('discord', one)
				? one.id
				: null;
		const activeEnvoys = new Set(sys_envoy.rows.map((e) => e.id));
		const envoyChannelIds = new Set(
			sys_envoy_channel.rows.filter((ec) => activeEnvoys.has(ec.envoy)).map((ec) => ec.integration)
		);
		const envoyChatChannels = sys_integration.rows.flatMap((one) => {
			const instanceId = chatInstanceId(one);
			return envoyChannelIds.has(one.id) && instanceId !== null ? [{ ...one, instanceId }] : [];
		});
		const connectedChannels = envoyChatChannels.filter((one) => isConnected(one.status));

		const via: NonNullable<ReturnType<typeof chatInstanceId>>[] = [];
		let deliveryLog = '';
		const selectedChannelId = settings?.report_channel ?? null;
		const [soleConnected] = connectedChannels;
		if (selectedChannelId !== null) {
			const selected = sys_integration.rows.find((one) => one.id === selectedChannelId);
			const selectedInstanceId = selected === undefined ? null : chatInstanceId(selected);
			if (selected !== undefined && selectedInstanceId !== null && isConnected(selected.status)) {
				via.push(selectedInstanceId);
				deliveryLog = `${subscribers.length} subscriber(s) sent through ${selected.name} (${selected.integration})`;
			} else {
				deliveryLog = `${subscribers.length} subscriber(s) notified in the app only: selected delivery channel${selected ? ` ${selected.name}` : ''} is not connected`;
				if (subscribers.length > 0)
					warn('delivery', selected?.name ?? 'Delivery channel', deliveryLog);
			}
		} else if (connectedChannels.length === 1 && soleConnected !== undefined) {
			via.push(soleConnected.instanceId);
			deliveryLog = `${subscribers.length} subscriber(s) sent through ${soleConnected.name} (${soleConnected.integration})`;
		} else if (connectedChannels.length > 1) {
			deliveryLog = `${subscribers.length} subscriber(s) notified in the app only: ${connectedChannels.length} connected envoy channels found — choose one in Configuration`;
			if (subscribers.length > 0) warn('delivery', 'Delivery channel', deliveryLog);
		} else if (envoyChatChannels.length > 0) {
			deliveryLog = `${subscribers.length} subscriber(s) notified in the app only: envoy channel is not connected yet`;
			if (subscribers.length > 0) warn('delivery', 'Delivery channel', deliveryLog);
		} else {
			deliveryLog = `${subscribers.length} subscriber(s) notified in the app only: no envoy is deployed on a chat account`;
		}
		if (subscribers.length > 0) log.push(deliveryLog);

		yield* ctx.progress({ text: 'Fetching FX rates and quotes', ratio: 0.2 });
		const ratesPage = yield* read(RATES_URL(base));
		let rates: ReadonlyMap<string, number> = new Map();
		if (Result.isFailure(ratesPage)) {
			log.push(`rates ${base}: fetch failed (${ratesPage.failure.message})`);
			warn('fx', base, `FX rates fetch failed: ${ratesPage.failure.message}`);
		} else {
			const parsedRates = parseRates(ratesPage.success.text, base);
			if (Result.isFailure(parsedRates)) {
				yield* Effect.logWarning(`rates ${base} parse failed: ${parsedRates.failure}`);
				log.push(`rates ${base}: ${parsedRates.failure}`);
				warn('fx', base, `FX rates unavailable: ${parsedRates.failure}`);
			} else {
				rates = parsedRates.success;
				log.push(`rates ${base}: ${rates.size} currencies`);
			}
		}

		/** Each tickered line priced from the market; the rest keep their last values. */
		type Live = ReturnType<typeof signals> & {
			quote_basis: {
				source: string;
				currency: string;
				base_currency: string;
				observed_at: Quote['observedAt'];
			};
			live_price: string;
			live_change_pct: string | null;
			live_value_base: string;
			price_updated_at: typeof ctx.now;
			volume_ratio: string | null;
			movement: ReturnType<typeof movementOf>;
		};
		const book: {
			row: (typeof holding.rows)[number];
			quote: Quote | null;
			live: Live | null;
			value: BigDecimal.BigDecimal;
		}[] = [];
		/** Base per unit of a currency at this run; base itself is 1. */
		const rateOf = (code: string) => (code === base ? 1 : rates.get(code));
		/** Each tickered line's quote, a few at a time: the chart endpoint takes one symbol a request. */
		const priced = yield* Effect.forEach(
			holding.rows,
			Effect.fnUntraced(function* (row: (typeof holding.rows)[number]) {
				const ticker = row.symbol ? quoteSymbol(row.symbol) : null;
				if (!ticker) return { row, quote: null };
				const page = yield* read(QUOTE_URL(ticker));
				if (Result.isFailure(page)) {
					log.push(`quote ${ticker}: fetch failed (${page.failure.message})`);
					warn('quote', ticker, `Quote fetch failed: ${page.failure.message}`);
					return { row, quote: null };
				}
				const parsed = parseQuote(page.success.text);
				if (Result.isFailure(parsed)) {
					yield* Effect.logWarning(`quote ${ticker} parse failed: ${parsed.failure}`);
					log.push(`quote ${ticker}: ${parsed.failure}`);
					warn('quote', ticker, `Quote unavailable: ${parsed.failure}`);
					return { row, quote: null };
				}
				const observed = parsed.success.observedAt;
				if (
					observed !== null &&
					row.price_date !== null &&
					observed.slice(0, 10) < row.price_date
				) {
					warn('quote', ticker, 'Quote predates the latest statement.');
					return { row, quote: null };
				}
				log.push(`quote ${ticker}: ${parsed.success.price}`);
				return { row, quote: { ...parsed.success, source: QUOTE_URL(ticker) } };
			}),
			{ concurrency: READS }
		);
		for (const { row, quote } of priced) {
			const valued =
				quote === null ? null : { price: quote.price, currency: quote.currency ?? row.currency };
			if (quote !== null && valued !== null && rateOf(valued.currency) === undefined) {
				warn(
					'fx',
					valued.currency,
					`No ${valued.currency}/${base} FX rate available to revalue ${row.symbol ?? row.instrument}; statement rate kept.`
				);
			}
			const value = lineValue(row, valued, rateOf, base);
			/** A quote counts once its currency has a rate: then the line is priced at it. */
			const live: Live | null =
				quote && valued && rateOf(valued.currency) !== undefined
					? {
							quote_basis: {
								source: quote.source,
								currency: valued.currency,
								base_currency: base,
								observed_at: quote.observedAt
							},
							live_price: BigDecimal.format(
								BigDecimal.scale(
									BigDecimal.round(BigDecimal.fromNumberUnsafe(quote.price), {
										scale: 4,
										mode: 'half-from-zero'
									}),
									4
								)
							),
							live_change_pct:
								quote.change_pct === null
									? null
									: BigDecimal.format(
											BigDecimal.scale(
												BigDecimal.round(BigDecimal.fromNumberUnsafe(quote.change_pct), {
													scale: 2,
													mode: 'half-from-zero'
												}),
												2
											)
										),
							live_value_base: BigDecimal.format(
								BigDecimal.scale(BigDecimal.round(value, { scale: 2, mode: 'half-from-zero' }), 2)
							),
							price_updated_at: ctx.now,
							volume_ratio:
								quote.volume_ratio === null
									? null
									: BigDecimal.format(
											BigDecimal.scale(
												BigDecimal.round(BigDecimal.fromNumberUnsafe(quote.volume_ratio), {
													scale: 2,
													mode: 'half-from-zero'
												}),
												2
											)
										),
							movement: movementOf(quote.volume_ratio),
							...signals(quote)
						}
					: null;
			book.push({ row, quote, live, value });
		}
		/** Unrealised P&L in base: each position's value now less its cost; cash and facilities carry none. */
		const metrics = computeMetrics(
			book.map(({ row, value }) => ({
				asset_class: row.asset_class,
				currency: row.currency,
				value,
				unrealised_pl: isPosition(row)
					? BigDecimal.subtract(value, costInBase(row))
					: BigDecimal.fromBigInt(0n)
			}))
		);

		yield* ctx.progress({ text: 'Researching market and positions', ratio: 0.45 });
		/**
		 * The market, searched in the browser; then each position (below): a line the browser finds nothing on, or past the
		 * largest few, reads its news feed. Each line's stored sources are read too.
		 */
		const market = yield* search(ctx, 'stock market today', 3, log);
		const lines = book.flatMap(({ row }) => (isPosition(row) ? [row] : []));
		/** Every position's news: the largest ones searched in the browser, one page at a time (the run has one tab). */
		const reads = new Map<string, Read[]>();
		for (const row of lines.slice(0, RESEARCHED))
			reads.set(row.id, [
				...(yield* search(ctx, `${row.symbol ?? row.instrument} stock news`, 2, log))
			]);
		/** The rest, and a line the browser found nothing on, from their news feed, a few at a time. */
		yield* Effect.forEach(
			lines.filter((row) => (reads.get(row.id) ?? []).length === 0),
			Effect.fnUntraced(function* (row: (typeof lines)[number]) {
				const name = row.symbol ?? row.instrument;
				const feed = yield* read(NEWS_URL(`${name} stock`), true);
				if (Result.isFailure(feed)) {
					log.push(`news ${name}: fetch failed (${feed.failure.message})`);
					warn('research', name, `News feed fetch failed: ${feed.failure.message}`);
					return;
				}
				const headlines = parseHeadlines(feed.success.html ?? feed.success.text);
				log.push(`news ${name}: ${headlines.length} item(s)`);
				reads.set(
					row.id,
					headlines.map((one) => ({ label: one.title, url: one.url, text: '' }))
				);
			}),
			{ concurrency: READS, discard: true }
		);
		/** Each line's stored sources, read in the browser. */
		for (const row of lines)
			for (const source of row.sources ?? []) {
				const text = yield* readPage(ctx, source.url);
				log.push(
					`source ${source.label}: ${Option.isSome(text) ? `${text.value.length} characters` : 'nothing readable'}`
				);
				if (Option.isSome(text))
					reads.set(row.id, [
						...(reads.get(row.id) ?? []),
						{ label: source.label, url: source.url, text: text.value }
					]);
				else
					warn('research', source.label, `Stored source ${source.url} returned no readable text.`);
			}

		yield* ctx.progress({ text: 'Writing position calls and report', ratio: 0.7 });

		/** What a call on a line answers; the model is asked for it the same way in both calls below. */
		const CALL = {
			headline: { kind: 'text' },
			happened: { kind: 'text' },
			matters: { kind: 'text' },
			call: { kind: 'enum', values: ['buy', 'sell', 'hold', 'watch'] },
			reason: { kind: 'text' },
			confidence: { kind: 'decimal', scale: 2, optional: true }
		} as const;
		const ASK =
			'headline: a plain headline. happened: one paragraph on what happened. matters: one paragraph on why it matters for this book. reason: one or two sentences behind the call. happened, matters and reason each cite at least one source as [n].';
		/** Each position with its cost, P&L and P&L % in base, and what was read on it. */
		const analysed = book.flatMap(({ row, quote, live, value }) => {
			if (!isPosition(row)) return [];
			const cost = costInBase(row);
			const pnl = BigDecimal.scale(
				BigDecimal.round(BigDecimal.subtract(value, cost), {
					scale: 2,
					mode: 'half-from-zero'
				}),
				2
			);
			const pnl_pct = BigDecimal.isPositive(cost)
				? BigDecimal.scale(
						BigDecimal.round(
							BigDecimal.divideUnsafe(BigDecimal.multiply(pnl, BigDecimal.fromBigInt(100n)), cost),
							{ scale: 2, mode: 'half-from-zero' }
						),
						2
					)
				: null;
			return [{ row, quote, live, value, cost, pnl, pnl_pct, pages: reads.get(row.id) ?? [] }];
		});
		/** A line as the model reads it: what it is, its figures and its trading, per [1] (the quotes). */
		const factsOf = ({ row, quote, value, cost, pnl, pnl_pct }: (typeof analysed)[number]) => [
			`Holding: ${row.instrument} (${row.symbol ?? 'no ticker'}), ${row.asset_class}, ${row.currency}.`,
			`Per [1]: cost ${base} ${new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(BigDecimal.toNumberUnsafe(BigDecimal.scale(BigDecimal.round(cost, { scale: 2, mode: 'half-from-zero' }), 2)))}, worth ${base} ${new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(BigDecimal.toNumberUnsafe(BigDecimal.scale(BigDecimal.round(value, { scale: 2, mode: 'half-from-zero' }), 2)))}, P&L ${base} ${new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(BigDecimal.toNumberUnsafe(BigDecimal.scale(BigDecimal.round(pnl, { scale: 2, mode: 'half-from-zero' }), 2)))}${pnl_pct === null ? '' : ` (${BigDecimal.format(pnl_pct)}%)`}.`,
			quote ? `Per [1], the trading: ${tradingOf(quote)}.` : '',
			row.research_direction ? `Research direction: ${row.research_direction}.` : ''
		];
		/**
		 * A line read in depth (a page's text) gets a call of its own. The rest, with headlines or the quote alone, share one
		 * call answering a section per line under its key (`L1`, `L2`, …), their sources numbered across the lines.
		 */
		const minor = analysed.filter(
			({ quote, pages }) =>
				(pages.length > 0 || quote !== null) && pages.every((one) => one.text.length === 0)
		);
		const minorKey = new Map(minor.map(({ row }, index) => [row.id, `L${index + 1}`]));
		const minorSources = [QUOTE_SOURCE, ...minor.flatMap(({ pages }) => pages.map(sourceOf))];
		const minorLines: string[] = [];
		let sourceNumber = 1;
		for (const [index, one] of minor.entries())
			minorLines.push(
				`Line L${index + 1}:`,
				...factsOf(one),
				...one.pages.map((page) => `[${++sourceNumber}] ${sourceOf(page).publisher}: ${page.label}`)
			);
		const batch =
			minor.length === 0
				? null
				: yield* ctx.ai.sys_2
						.infer({
							mode: 'single',
							label: 'lines',
							system: `You write one short section on each of several holdings for the owner of the book.\n${WRITING}`,
							prompt: [
								`Today is ${ctx.today}. The book is valued in ${base}.`,
								reportFocus ? `Standing report focus: ${reportFocus}` : '',
								`[1] ${QUOTE_SOURCE.publisher}: ${QUOTE_SOURCE.title}`,
								...minorLines,
								`One section per line, with its key in line. ${ASK} A section cites [1] and its own line's sources only.`
							]
								.filter((part) => part.length > 0)
								.join('\n'),
							output: {
								kind: 'object',
								fields: {
									sections: {
										kind: 'object',
										many: true,
										fields: { line: { kind: 'text' }, ...CALL }
									}
								}
							}
						})
						.pipe(
							Effect.tapCause((cause) =>
								Effect.logWarning('model infer failed for the lines', cause)
							),
							Effect.result
						);
		if (batch !== null && Result.isFailure(batch)) {
			warn('model', 'Position analysis', `Model analysis failed: ${batch.failure.message}`);
		}

		/**
		 * One section per material line: a line the agent read something on gets a call, kept only when every paragraph
		 * cites what was read; an uncited answer is dropped. Every line takes its price read and its P&L for the day.
		 */
		const sections = [];
		const positions = [];
		const cited: Source[] = [];
		const writes = [];
		for (const { row, live } of book)
			if (!isPosition(row) && live) writes.push({ target: row, set: live });
		for (const position of analysed) {
			const { row, quote, live, value, pnl, pnl_pct, pages } = position;
			const name = row.symbol ?? row.instrument;
			const key = minorKey.get(row.id);
			const sources = key === undefined ? [QUOTE_SOURCE, ...pages.map(sourceOf)] : minorSources;
			/** A line with news read or a quote gets a call: the quote's trading is itself a source ([1]). */
			const callResult =
				key !== undefined
					? batch === null
						? null
						: Result.map(batch, (answer) => answer.sections.find((one) => one.line === key))
					: pages.length === 0 && quote === null
						? null
						: yield* ctx.ai.sys_2
								.infer({
									mode: 'single',
									label: name,
									system: `You write one short section on one holding for the owner of the book.\n${WRITING}`,
									prompt: [
										`Today is ${ctx.today}. The book is valued in ${base}.`,
										reportFocus ? `Standing report focus: ${reportFocus}` : '',
										...factsOf(position),
										'Sources:',
										`[1] ${QUOTE_SOURCE.publisher}: ${QUOTE_SOURCE.title}`,
										...pages.map(
											(page, index) =>
												`[${index + 2}] ${sourceOf(page).publisher}: ${page.label}${page.text ? ` — ${page.text.slice(0, 900)}` : ''}`
										),
										ASK
									]
										.filter((part) => part.length > 0)
										.join('\n'),
									output: { kind: 'object', fields: CALL }
								})
								.pipe(
									Effect.tapCause((cause) =>
										Effect.logWarning(`model infer failed for ${name}`, cause)
									),
									Effect.result
								);
			const call =
				callResult !== null && Result.isSuccess(callResult) ? (callResult.success ?? null) : null;
			const happened = call && cite(call.happened, sources);
			const matters = call && cite(call.matters, sources);
			const reason = call && cite(call.reason, sources);
			/** The line as this run valued it; a cited call joins it. Today's change only: a stale one is no snapshot. */
			const line = {
				instrument: row.instrument,
				symbol: row.symbol,
				value: BigDecimal.format(value),
				weight: BigDecimal.format(
					BigDecimal.isPositive(metrics.total_assets)
						? BigDecimal.scale(
								BigDecimal.round(
									BigDecimal.divideUnsafe(
										BigDecimal.multiply(value, BigDecimal.fromBigInt(100n)),
										metrics.total_assets
									),
									{ scale: 2, mode: 'half-from-zero' }
								),
								2
							)
						: BigDecimal.fromBigInt(0n)
				),
				change_pct: live ? live.live_change_pct : null,
				pnl: BigDecimal.format(pnl),
				pnl_pct: pnl_pct === null ? null : BigDecimal.format(pnl_pct)
			};
			const section =
				call && happened && matters && reason
					? {
							entry: {
								...line,
								call: call.call,
								headline: call.headline,
								analysis: [
									`**What happened:** ${happened.text}`,
									`**Why it matters for the book:** ${matters.text}`,
									`**Call:** ${call.call.toUpperCase()}. ${reason.text}`
								].join('\n\n'),
								confidence: call.confidence ?? null
							},
							sources: [...happened.sources, ...matters.sources, ...reason.sources]
						}
					: null;
			positions.push(section ? section.entry : line);
			if (key === undefined && callResult !== null && Result.isFailure(callResult)) {
				warn('model', name, `Model analysis failed: ${callResult.failure.message}`);
			}
			log.push(
				`model ${name}: ${
					callResult === null
						? 'nothing read'
						: Result.isFailure(callResult)
							? `failed (${callResult.failure.message})`
							: section
								? section.entry.call
								: 'dropped, uncited'
				}`
			);
			if (section) {
				sections.push(section.entry);
				cited.push(...section.sources);
			}
			writes.push({
				target: row,
				set: {
					...live,
					pnl_history: [
						...(row.pnl_history ?? []).filter((entry) => entry.date !== ctx.today),
						{
							date: ctx.today,
							pnl: BigDecimal.format(
								BigDecimal.scale(BigDecimal.round(pnl, { scale: 2, mode: 'half-from-zero' }), 2)
							),
							pnl_pct:
								pnl_pct === null
									? null
									: BigDecimal.format(
											BigDecimal.scale(
												BigDecimal.round(pnl_pct, { scale: 2, mode: 'half-from-zero' }),
												2
											)
										)
						}
					]
						.sort((a, b) => a.date.localeCompare(b.date))
						.slice(-PNL_DAYS),
					...(pages.length > 0
						? {
								research_summary: section ? section.entry.analysis : row.research_summary,
								research_at: ctx.now,
								insights: pages.slice(0, 6).map((one) => ({
									headline: one.label.slice(0, 300),
									source_name: sourceOf(one).publisher,
									url: one.url
								}))
							}
						: {})
				}
			});
		}
		if (writes.length > 0) {
			const holdingsAnswer = yield* ctx.update.holding(writes);
			if (holdingsAnswer.kind !== 'committed')
				return yield* ctx.refuse('errors.holdings_not_updated');
		}

		/** A markets row: the price, the move over a day, a week, a month and a year, the trend and the pressure. */
		const marketRow = (instrument: string, quote: Quote) => ({
			instrument,
			level: fixed(quote.price),
			change_pct: fixedOrNull(quote.change_pct),
			change_1w_pct: fixedOrNull(quote.change_1w_pct),
			change_1m_pct: fixedOrNull(quote.change_1m_pct),
			change_1y_pct: fixedOrNull(quote.year?.change_1y_pct ?? null),
			trend: quote.trend,
			pressure: quote.flow?.pressure ?? null
		});
		/** The benchmarks the settings name, quoted like the book's lines; one that does not answer is left out. */
		const benchmarks = [];
		for (const one of settings?.benchmarks ?? []) {
			const page = yield* read(QUOTE_URL(one.symbol));
			if (Result.isFailure(page)) {
				log.push(`benchmark ${one.symbol}: fetch failed (${page.failure.message})`);
				warn(
					'benchmark',
					one.name ?? one.symbol,
					`Benchmark fetch failed: ${page.failure.message}`
				);
				continue;
			}
			const parsed = parseQuote(page.success.text);
			if (Result.isFailure(parsed)) {
				yield* Effect.logWarning(`benchmark ${one.symbol} parse failed: ${parsed.failure}`);
				log.push(`benchmark ${one.symbol}: ${parsed.failure}`);
				warn('benchmark', one.name ?? one.symbol, `Benchmark quote unavailable: ${parsed.failure}`);
				continue;
			}
			log.push(`benchmark ${one.symbol}: ${parsed.success.price}`);
			benchmarks.push(marketRow(one.name ?? one.symbol, parsed.success));
		}
		/** The benchmarks, then every quoted line of the book. */
		const markets = [
			...benchmarks,
			...book.flatMap(({ row, quote }) => (quote ? [marketRow(row.instrument, quote)] : []))
		];
		const quoted = markets.length > 0;
		const asOf = DateTime.format(DateTime.makeZonedUnsafe(ctx.now, { timeZone: ctx.tz }), {
			locale: 'en-US',
			timeZone: ctx.tz,
			year: 'numeric',
			month: 'short',
			day: 'numeric',
			hour: '2-digit',
			minute: '2-digit',
			timeZoneName: 'short'
		});
		/** The latest statement the book stands on: lines without a quote keep its amounts, revalued at today's rates. */
		const statement = holding.rows
			.flatMap((one) => (one.price_date === null ? [] : [one.price_date]))
			.sort()
			.at(-1);
		const dataLine = [
			`Data as of ${asOf}`,
			statement === undefined ? '' : `; holdings per the statement of ${statement}`,
			quoted
				? `; prices per [${QUOTE_SOURCE.publisher}](${QUOTE_SOURCE.url})`
				: '; no quote answered',
			rates.size > 0
				? `; rates per [${RATES_SOURCE.publisher}](${RATES_SOURCE.url})`
				: `; no rate answered, so lines stand at the statement's rates`,
			'.'
		].join('');

		const report = yield* ctx.query.report({
			name: 'default',
			where: { for_date: { lte: ctx.today } },
			order_by: { for_date: 'desc' },
			limit: 2
		});
		const existing = report.rows.find((one) => one.for_date === ctx.today);
		const previous = report.rows.find((one) => one.for_date !== ctx.today);
		const dayChange = previous
			? BigDecimal.scale(
					BigDecimal.round(
						BigDecimal.subtract(
							metrics.net_assets,
							BigDecimal.fromStringUnsafe(previous.net_assets)
						),
						{ scale: 2, mode: 'half-from-zero' }
					),
					2
				)
			: null;
		const totals = `net assets ${base} ${new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(BigDecimal.toNumberUnsafe(BigDecimal.scale(BigDecimal.round(metrics.net_assets, { scale: 2, mode: 'half-from-zero' }), 2)))}${dayChange === null ? '' : ` (${BigDecimal.isNegative(dayChange) ? '' : '+'}${new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(BigDecimal.toNumberUnsafe(BigDecimal.scale(BigDecimal.round(dayChange, { scale: 2, mode: 'half-from-zero' }), 2)))} since ${previous?.for_date})`}`;

		/** The lead and the market paragraph, cited from the market reads, the providers and the sections' sources. */
		const leadSources = [
			...new Set([QUOTE_SOURCE, RATES_SOURCE, ...market.map(sourceOf), ...cited])
		];
		const viewResult = yield* ctx.ai.sys_2
			.infer({
				mode: 'single',
				label: 'lead',
				system: `You write the lead and the market paragraph of a daily portfolio report for the owner of the book.\n${WRITING}`,
				prompt: [
					`Today is ${ctx.today}. Per [1] and [2]: ${totals}; invested ${new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(BigDecimal.toNumberUnsafe(BigDecimal.scale(BigDecimal.round(metrics.invested, { scale: 2, mode: 'half-from-zero' }), 2)))}, cash ${new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(BigDecimal.toNumberUnsafe(BigDecimal.scale(BigDecimal.round(metrics.cash, { scale: 2, mode: 'half-from-zero' }), 2)))}, owed ${new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(BigDecimal.toNumberUnsafe(BigDecimal.scale(BigDecimal.round(metrics.liabilities, { scale: 2, mode: 'half-from-zero' }), 2)))}.`,
					reportFocus ? `Standing report focus: ${reportFocus}` : '',
					`Per [1]: ${markets.map((one) => `${one.instrument} ${one.change_pct === null ? 'no change read' : `${one.change_pct}% on the day`}${one.change_1m_pct === null ? '' : `, ${one.change_1m_pct}% on the month`}${one.trend === null ? '' : `, trend ${one.trend}`}${one.pressure === null ? '' : `, ${one.pressure} pressure`}`).join('; ')}.`,
					'Sections in this report:',
					sections.map((one) => `- ${one.symbol ?? one.instrument}: ${one.headline}`).join('\n') ||
						'- none',
					'What the agent read on the market:',
					market.map((one) => `- ${one.label}: ${one.text.slice(0, 1200)}`).join('\n') ||
						'- nothing',
					'Sources:',
					numbered(leadSources),
					'lead: one sentence, the single most important thing for this book today. market: one short paragraph explaining the move. Both cite at least one source as [n].'
				]
					.filter((part) => part.length > 0)
					.join('\n'),
				output: { kind: 'object', fields: { lead: { kind: 'text' }, market: { kind: 'text' } } }
			})
			.pipe(
				Effect.tapCause((cause) => Effect.logWarning('model lead infer failed', cause)),
				Effect.result
			);
		if (Result.isFailure(viewResult)) {
			warn('model', 'Report lead', `Lead generation failed: ${viewResult.failure.message}`);
		}
		const view = Result.isSuccess(viewResult) ? viewResult.success : null;
		const lead = view && cite(view.lead, leadSources);
		const move = view && cite(view.market, leadSources);
		log.push(
			`model lead: ${
				Result.isFailure(viewResult)
					? `failed (${viewResult.failure.message})`
					: `${lead ? 'cited' : 'dropped, uncited'}; market ${move ? 'cited' : 'dropped, uncited'}`
			}`
		);
		const headline =
			lead?.text ??
			`${totals.charAt(0).toUpperCase()}${totals.slice(1)}${quoted ? `, per [${QUOTE_SOURCE.publisher}](${QUOTE_SOURCE.url})` : ''}.`;
		const summary = [
			`- Markets: ${totals}`,
			...sections.slice(0, 3).map((one) => `- ${one.symbol ?? one.instrument}: ${one.headline}`)
		].join('\n');
		const title = msg('notifications.portfolio_report.title', { date: ctx.today });
		const sources = [
			...new Map(
				[...cited, ...(lead?.sources ?? []), ...(move?.sources ?? [])].map((one) => [
					one.url,
					{ ...one, at: ctx.now }
				])
			).values()
		];

		yield* Effect.log(`portfolio_agent ${ctx.today}\n${log.join('\n')}`);
		const filed: Omit<CreateInput<'report'>, 'for_date'> = {
			base_currency: base,
			headline,
			summary,
			markets,
			market_view: [dataLine, move?.text ?? ''].filter((part) => part.length > 0).join('\n\n'),
			net_assets: BigDecimal.format(
				BigDecimal.scale(
					BigDecimal.round(metrics.net_assets, { scale: 2, mode: 'half-from-zero' }),
					2
				)
			),
			invested: BigDecimal.format(
				BigDecimal.scale(
					BigDecimal.round(metrics.invested, { scale: 2, mode: 'half-from-zero' }),
					2
				)
			),
			cash: BigDecimal.format(
				BigDecimal.scale(BigDecimal.round(metrics.cash, { scale: 2, mode: 'half-from-zero' }), 2)
			),
			liabilities: BigDecimal.format(
				BigDecimal.scale(
					BigDecimal.round(metrics.liabilities, { scale: 2, mode: 'half-from-zero' }),
					2
				)
			),
			unrealised_pl: BigDecimal.format(
				BigDecimal.scale(
					BigDecimal.round(metrics.unrealised_pl, { scale: 2, mode: 'half-from-zero' }),
					2
				)
			),
			day_change:
				dayChange === null
					? null
					: BigDecimal.format(
							BigDecimal.scale(BigDecimal.round(dayChange, { scale: 2, mode: 'half-from-zero' }), 2)
						),
			allocation: metrics.allocation.map((one) => ({
				label: one.label,
				value: BigDecimal.format(
					BigDecimal.scale(BigDecimal.round(one.value, { scale: 2, mode: 'half-from-zero' }), 2)
				),
				weight: BigDecimal.format(
					BigDecimal.scale(BigDecimal.round(one.weight, { scale: 2, mode: 'half-from-zero' }), 2)
				)
			})),
			exposure: metrics.exposure.map((one) => ({
				currency: one.label,
				value: BigDecimal.format(one.value),
				weight: BigDecimal.format(one.weight)
			})),
			/** Every rate a line or a quote was valued at. */
			fx_used: [...rates]
				.filter(
					([code]) =>
						code !== base &&
						book.some(({ row, quote }) => row.currency === code || quote?.currency === code)
				)
				.map(([code, rate]) => ({
					pair: `${code}/${base}`,
					rate: BigDecimal.format(
						BigDecimal.scale(
							BigDecimal.round(BigDecimal.fromNumberUnsafe(rate), {
								scale: 6,
								mode: 'half-from-zero'
							}),
							6
						)
					)
				})),
			positions,
			sources,
			warnings
		};
		yield* ctx.progress({ text: 'Filing daily report', ratio: 0.85 });
		const answer = existing
			? yield* ctx.update.report([{ target: existing, set: filed }])
			: yield* ctx.create.report([{ for_date: ctx.today, ...filed }]);
		/** An unchanged rewrite writes no row: the day's report then stands as read. */
		const written = answer.records.find((record) => record.model === 'report') ?? existing;
		if (answer.kind !== 'committed' || written === undefined)
			return yield* ctx.refuse('errors.report_not_filed');

		/**
		 * The report's own record view rendered to PDF goes to every subscriber: in their inbox, and through each account
		 * an envoy is deployed on to their own handle there (WhatsApp at their phone, Telegram, Slack or Discord).
		 */
		if (subscribers.length > 0) {
			yield* ctx.progress({ text: 'Delivering report to subscribers', ratio: 0.95 });
			const pdf = yield* ctx.convert.record('report', written.id, {
				to: 'pdf',
				name: `portfolio-report-${ctx.today}.pdf`
			});
			yield* ctx.notify({
				title,
				description: msg('notifications.portfolio_report.subscriber_description', {
					headline: unlinked(headline),
					summary: unlinked(summary)
				}),
				to: subscribers.map((user) => ({ user })),
				via,
				attachments: [pdf],
				once: `report-sent-${ctx.today}`
			});
		}

		const busy = book.filter(({ live }) => live?.movement === 'surge').map(({ row }) => row);
		yield* ctx.notify([
			{
				title,
				description: msg('notifications.portfolio_report.manager_description', {
					headline: unlinked(headline)
				}),
				to: [{ policy: 'portfolio_manage' }],
				once: `report-${ctx.today}`
			},
			...busy.map((line) => ({
				title: msg('notifications.movement.title', { symbol: line.symbol ?? line.instrument }),
				description: msg('notifications.movement.description', { instrument: line.instrument }),
				to: [{ policy: 'portfolio_manage' as const }],
				once: `movement-${line.id}-${ctx.today}`
			}))
		]);
	}
});
