import { DateTime, Effect, Option, Result } from 'effect';
import {
	automation,
	msg,
	type AutomationCtx,
	type CreateInput,
	type Id,
	type Row,
	type UpdateInput
} from '@norbital-ai/fuselage';
import { computeMetrics, isPosition, isQuoteBeforeStatement } from '../service/book/+service.ts';
import {
	CHAT_DRIVERS,
	resolveDeliveryChannel,
	summarizeDeliveryResolution
} from '../service/channel/+service.ts';
import {
	NEWS_URL,
	QUOTE_SOURCE,
	QUOTE_URL,
	RATES_URL,
	parseHeadlines,
	parseQuote,
	parseRates,
	quoteSymbol,
	unlinked,
	type Read,
	type Source
} from '../service/market/+service.ts';
import { readPage, search } from '../service/market/io.ts';
import {
	CALL_FIELDS,
	WRITING_RULES,
	assembleDailyReport,
	buildHoldingResearchResult,
	buildLeadPrompt,
	buildPositionsPrompt,
	collectLeadSources,
	collectMarkets,
	collectUsedCurrencies,
	computeDayChange,
	evaluateBookLine,
	formatTotalsLine,
	latestStatementDateOf,
	marketRowOf,
	toAnalysedPositions,
	type AnalysedPosition,
	type BasePositionEntry,
	type CitedPositionEntry,
	type EvaluatedBookLine,
	type PositionPromptPlan,
	type ReportWarning
} from '../service/report/+service.ts';

const zonedDateOf = (instant: string, tz: string): string =>
	DateTime.formatIsoDate(DateTime.makeZonedUnsafe(instant, { timeZone: tz }));

const formatAsOf = (now: string, tz: string): string =>
	DateTime.format(DateTime.makeZonedUnsafe(now, { timeZone: tz }), {
		locale: 'en-US',
		timeZone: tz,
		year: 'numeric',
		month: 'short',
		day: 'numeric',
		hour: '2-digit',
		minute: '2-digit',
		timeZoneName: 'short'
	});

const PNL_DAYS = 90;
const RESEARCHED = 6;
const LINES = 200;
const SUBSCRIBERS = 1000;
const READS = 4;
const DEFAULT_CURRENCY = 'USD' as const;

type AgentCtx = Pick<
	AutomationCtx,
	| 'query'
	| 'update'
	| 'create'
	| 'web'
	| 'browser'
	| 'ai'
	| 'convert'
	| 'notify'
	| 'progress'
	| 'refuse'
	| 'today'
	| 'now'
	| 'tz'
>;

type HoldingRow = Row<'holding'>;
type BenchmarkConfig = NonNullable<Row<'portfolio_settings'>['benchmarks']>[number];

type RunSink = {
	readonly log: string[];
	readonly warnings: ReportWarning[];
};

const warn = (
	sink: RunSink,
	category: ReportWarning['category'],
	subject: string,
	message: string
) => sink.warnings.push({ category, subject, message });

const readWeb = (ctx: Pick<AgentCtx, 'web'>, url: string, raw = false) =>
	ctx.web.read(url, { raw }).pipe(
		Effect.tapCause((cause) => Effect.logWarning(`web.read failed for ${url}`, cause)),
		Effect.result
	);

const resolveChannelDelivery = Effect.fnUntraced(function* (
	selectedId: string | null,
	subscriberCount: number,
	ctx: Pick<AgentCtx, 'query'>,
	sink: RunSink
) {
	const { sys_envoy, sys_envoy_channel, sys_integration } = yield* Effect.all(
		{
			sys_envoy: ctx.query.sys_envoy({
				name: 'default',
				where: { active: { eq: true } },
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
				omit: ['scope', 'group_messages']
			}),
			sys_integration: ctx.query.sys_integration({
				name: 'default',
				where: {
					active: { eq: true },
					owner: { is_null: true },
					integration: { in: [...CHAT_DRIVERS] }
				},
				omit: ['configuration', 'import_start', 'listen', 'classifier', 'status']
			})
		},
		{ concurrency: 'unbounded' }
	);

	const { resolution } = resolveDeliveryChannel({
		envoys: sys_envoy.rows,
		bindings: sys_envoy_channel.rows,
		integrations: sys_integration.rows,
		selectedId
	});
	const plan = summarizeDeliveryResolution(resolution, subscriberCount);
	if (plan.logLine !== null) sink.log.push(plan.logLine);
	if (plan.warning !== null) sink.warnings.push(plan.warning);
	return plan.via;
});

const fetchRates = Effect.fnUntraced(function* (
	base: string,
	ctx: Pick<AgentCtx, 'web'>,
	sink: RunSink
) {
	const ratesPage = yield* readWeb(ctx, RATES_URL(base));
	if (Result.isFailure(ratesPage)) {
		sink.log.push(`rates ${base}: fetch failed (${ratesPage.failure.message})`);
		warn(sink, 'fx', base, `FX rates fetch failed: ${ratesPage.failure.message}`);
		return new Map<string, number>();
	}
	const parsedRates = parseRates(ratesPage.success.text, base);
	if (!parsedRates.ok) {
		yield* Effect.logWarning(`rates ${base} parse failed: ${parsedRates.error}`);
		sink.log.push(`rates ${base}: ${parsedRates.error}`);
		warn(sink, 'fx', base, `FX rates unavailable: ${parsedRates.error}`);
		return new Map<string, number>();
	}
	sink.log.push(`rates ${base}: ${parsedRates.value.size} currencies`);
	return parsedRates.value;
});

const fetchHoldingQuote = Effect.fnUntraced(function* (
	row: HoldingRow,
	ctx: Pick<AgentCtx, 'web' | 'tz'>,
	sink: RunSink
) {
	const ticker = row.symbol ? quoteSymbol(row.symbol) : null;
	if (!ticker) return { row, ticker: null, quote: null };
	const page = yield* readWeb(ctx, QUOTE_URL(ticker));
	if (Result.isFailure(page)) {
		sink.log.push(`quote ${ticker}: fetch failed (${page.failure.message})`);
		warn(sink, 'quote', ticker, `Quote fetch failed: ${page.failure.message}`);
		return { row, ticker, quote: null };
	}
	const parsed = parseQuote(page.success.text);
	if (!parsed.ok) {
		yield* Effect.logWarning(`quote ${ticker} parse failed: ${parsed.error}`);
		sink.log.push(`quote ${ticker}: ${parsed.error}`);
		warn(sink, 'quote', ticker, `Quote unavailable: ${parsed.error}`);
		return { row, ticker, quote: null };
	}
	const observedDate =
		parsed.value.observedAt === null ? null : zonedDateOf(parsed.value.observedAt, ctx.tz);
	if (isQuoteBeforeStatement(observedDate, row.price_date)) {
		warn(sink, 'quote', ticker, 'Quote predates the latest statement.');
		return { row, ticker, quote: null };
	}
	sink.log.push(`quote ${ticker}: ${parsed.value.price}`);
	return { row, ticker, quote: { ...parsed.value, source: QUOTE_URL(ticker) } };
});

const fetchBenchmarkRow = Effect.fnUntraced(function* (
	one: BenchmarkConfig,
	ctx: Pick<AgentCtx, 'web'>,
	sink: RunSink
) {
	const page = yield* readWeb(ctx, QUOTE_URL(one.symbol));
	if (Result.isFailure(page)) {
		sink.log.push(`benchmark ${one.symbol}: fetch failed (${page.failure.message})`);
		warn(
			sink,
			'benchmark',
			one.name ?? one.symbol,
			`Benchmark fetch failed: ${page.failure.message}`
		);
		return null;
	}
	const parsed = parseQuote(page.success.text);
	if (!parsed.ok) {
		yield* Effect.logWarning(`benchmark ${one.symbol} parse failed: ${parsed.error}`);
		sink.log.push(`benchmark ${one.symbol}: ${parsed.error}`);
		warn(sink, 'benchmark', one.name ?? one.symbol, `Benchmark quote unavailable: ${parsed.error}`);
		return null;
	}
	sink.log.push(`benchmark ${one.symbol}: ${parsed.value.price}`);
	return marketRowOf(one.symbol, one.name ?? one.symbol, parsed.value);
});

const fetchFallbackHeadlines = Effect.fnUntraced(function* (
	row: HoldingRow,
	reads: Map<string, Read[]>,
	ctx: Pick<AgentCtx, 'web'>,
	sink: RunSink
) {
	const name = row.symbol ?? row.instrument;
	const feed = yield* readWeb(ctx, NEWS_URL(`${name} stock`), true);
	if (Result.isFailure(feed)) {
		sink.log.push(`news ${name}: fetch failed (${feed.failure.message})`);
		warn(sink, 'research', name, `News feed fetch failed: ${feed.failure.message}`);
		return;
	}
	const headlines = parseHeadlines(feed.success.html ?? feed.success.text);
	sink.log.push(`news ${name}: ${headlines.length} item(s)`);
	reads.set(
		row.id,
		headlines.map((one) => ({ label: one.title, url: one.url, text: '' }))
	);
});

const researchPositions = Effect.fnUntraced(function* (
	positionRows: readonly HoldingRow[],
	ctx: Pick<AgentCtx, 'browser' | 'web'>,
	sink: RunSink
) {
	const marketReads = yield* search(ctx, 'stock market today', 3, sink.log);
	const reads = new Map<string, Read[]>();

	for (const row of positionRows.slice(0, RESEARCHED)) {
		reads.set(row.id, [
			...(yield* search(ctx, `${row.symbol ?? row.instrument} stock news`, 2, sink.log))
		]);
	}

	yield* Effect.forEach(
		positionRows.filter((row) => (reads.get(row.id) ?? []).length === 0),
		(row) => fetchFallbackHeadlines(row, reads, ctx, sink),
		{ concurrency: READS, discard: true }
	);

	for (const row of positionRows) {
		for (const source of row.sources ?? []) {
			const text = yield* readPage(ctx, source.url);
			sink.log.push(
				`source ${source.label}: ${Option.isSome(text) ? `${text.value.length} characters` : 'nothing readable'}`
			);
			if (Option.isSome(text)) {
				reads.set(row.id, [
					...(reads.get(row.id) ?? []),
					{ label: source.label, url: source.url, text: text.value }
				]);
			} else {
				warn(
					sink,
					'research',
					source.label,
					`Stored source ${source.url} returned no readable text.`
				);
			}
		}
	}

	return { marketReads, reads };
});

const inferPositionSections = Effect.fnUntraced(function* (
	plan: PositionPromptPlan | null,
	ctx: Pick<AgentCtx, 'ai'>,
	sink: RunSink
) {
	if (plan === null) return { sections: [], failureMessage: null };
	const result = yield* ctx.ai.sys_2
		.infer({
			mode: 'single',
			label: 'lines',
			system: `You write one short section on each holding for the owner of the book.\n${WRITING_RULES}`,
			prompt: plan.prompt,
			output: {
				kind: 'object',
				fields: {
					sections: {
						kind: 'object',
						many: true,
						fields: { line: { kind: 'text' }, ...CALL_FIELDS }
					}
				}
			}
		})
		.pipe(
			Effect.tapCause((cause) => Effect.logWarning('model infer failed for the lines', cause)),
			Effect.result
		);
	if (Result.isFailure(result)) {
		warn(sink, 'model', 'Position analysis', `Model analysis failed: ${result.failure.message}`);
		return { sections: [], failureMessage: result.failure.message };
	}
	return { sections: result.success.sections, failureMessage: null };
});

const inferReportLead = Effect.fnUntraced(function* (
	prompt: string,
	ctx: Pick<AgentCtx, 'ai'>,
	sink: RunSink
) {
	const result = yield* ctx.ai.sys_2
		.infer({
			mode: 'single',
			label: 'lead',
			system: `You write the lead and the market paragraph of a daily portfolio report for the owner of the book.\n${WRITING_RULES}`,
			prompt,
			output: { kind: 'object', fields: { lead: { kind: 'text' }, market: { kind: 'text' } } }
		})
		.pipe(
			Effect.tapCause((cause) => Effect.logWarning('model lead infer failed', cause)),
			Effect.result
		);
	if (Result.isFailure(result)) {
		warn(sink, 'model', 'Report lead', `Lead generation failed: ${result.failure.message}`);
		return { output: null, failureMessage: result.failure.message };
	}
	return { output: result.success, failureMessage: null };
});

const deliverReportNotifications = Effect.fnUntraced(function* (
	reportId: Id<'report'>,
	headline: string,
	summary: string,
	subscribers: readonly Id<'sys_user'>[],
	via: Effect.Success<ReturnType<typeof resolveChannelDelivery>>,
	book: readonly EvaluatedBookLine<HoldingRow>[],
	ctx: Pick<AgentCtx, 'progress' | 'convert' | 'notify' | 'today'>
) {
	const title = msg('notifications.portfolio_report.title', { date: ctx.today });
	const reportOnce = `report-${ctx.today}`;
	const reportLink = { model: 'report' as const, id: reportId };

	if (subscribers.length > 0) {
		yield* ctx.progress({ text: 'Delivering report to subscribers', ratio: 0.95 });
		const pdf = yield* ctx.convert.record('report', reportId, {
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
			link: reportLink,
			attachments: [pdf],
			once: reportOnce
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
			link: reportLink,
			once: reportOnce
		},
		...busy.map((line) => ({
			title: msg('notifications.movement.title', { symbol: line.symbol ?? line.instrument }),
			description: msg('notifications.movement.description', { instrument: line.instrument }),
			to: [{ policy: 'portfolio_manage' as const }],
			link: { model: 'holding' as const, id: line.id },
			once: `movement-${line.id}-${ctx.today}`
		}))
	]);
});

const applyPositionResearch = (input: {
	readonly book: readonly EvaluatedBookLine<HoldingRow>[];
	readonly analysed: readonly AnalysedPosition<Id<'holding'>>[];
	readonly plan: PositionPromptPlan | null;
	readonly batchSections: readonly {
		readonly line: string;
		readonly headline: string;
		readonly happened: string;
		readonly matters: string;
		readonly call: 'buy' | 'sell' | 'hold' | 'watch';
		readonly reason: string;
		readonly confidence?: string | null;
	}[];
	readonly batchFailureMessage: string | null;
	readonly totalAssets: ReturnType<typeof computeMetrics>['total_assets'];
	readonly today: AgentCtx['today'];
	readonly now: AgentCtx['now'];
	readonly log: string[];
}) => {
	const sections: CitedPositionEntry[] = [];
	const positions: (BasePositionEntry | CitedPositionEntry)[] = [];
	const citedSources: Source[] = [];
	const writes: { target: HoldingRow; set: UpdateInput<'holding'> }[] = [];

	const bookById = new Map(input.book.map((item) => [item.row.id, item]));
	for (const item of input.book) {
		if (!isPosition(item.row) && item.live !== null) {
			writes.push({ target: item.row, set: item.live });
		}
	}

	for (const position of input.analysed) {
		const item = bookById.get(position.id);
		if (item === undefined) continue;
		const result = buildHoldingResearchResult({
			instrument: item.row.instrument,
			symbol: item.row.symbol,
			existingHistory: item.row.pnl_history,
			live: item.live,
			position,
			totalAssets: input.totalAssets,
			lineKey: input.plan?.lineKeyById.get(item.row.id),
			batchSections: input.batchSections,
			batchFailureMessage: input.batchFailureMessage,
			allowedSources: input.plan?.allowedSourcesById.get(item.row.id) ?? [QUOTE_SOURCE],
			today: input.today,
			now: input.now,
			maxPnlDays: PNL_DAYS
		});
		positions.push(result.entry);
		input.log.push(result.logLine);
		if (result.cited) {
			sections.push(result.cited.entry);
			citedSources.push(...result.cited.sources);
		}
		if (Object.keys(result.patch).length > 0) {
			writes.push({ target: item.row, set: result.patch });
		}
	}

	return { sections, positions, citedSources, writes };
};

const loadBookAndSettings = Effect.fnUntraced(function* (
	send: boolean | null | undefined,
	ctx: Pick<AgentCtx, 'query' | 'refuse'>
) {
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
	if (send !== false && report_subscription.next !== null) {
		return yield* ctx.refuse('errors.too_many_subscribers', {
			values: { subscribers: String(SUBSCRIBERS) }
		});
	}
	const settings = portfolio_settings.rows[0];
	return {
		rows: holding.rows,
		settings,
		base: settings?.base_currency ?? DEFAULT_CURRENCY,
		reportFocus: settings?.report_focus?.trim() ?? '',
		subscribers: send === false ? [] : report_subscription.rows.map((one) => one.user)
	};
});

const updateHoldingWrites = Effect.fnUntraced(function* (
	writes: readonly { readonly target: HoldingRow; readonly set: UpdateInput<'holding'> }[],
	ctx: Pick<AgentCtx, 'update' | 'refuse'>
) {
	if (writes.length === 0) return;
	const holdingsAnswer = yield* ctx.update.holding(writes);
	if (holdingsAnswer.kind !== 'committed') return yield* ctx.refuse('errors.holdings_not_updated');
});

const fileDailyReport = Effect.fnUntraced(function* (
	filed: Omit<CreateInput<'report'>, 'for_date'>,
	existing: Row<'report'> | undefined,
	ctx: Pick<AgentCtx, 'update' | 'create' | 'refuse' | 'today'>
) {
	const answer = existing
		? yield* ctx.update.report([{ target: existing, set: filed }])
		: yield* ctx.create.report([{ for_date: ctx.today, ...filed }]);
	const written = answer.records.find((record) => record.model === 'report') ?? existing;
	if (answer.kind !== 'committed' || written === undefined)
		return yield* ctx.refuse('errors.report_not_filed');
	return written.id;
});

export default automation({
	description: 'automations.portfolio_agent.description',
	input: { send: { kind: 'bool', optional: true, default: true } },
	concurrency: { max: 1 },
	on: [{ cron: '0 8 * * *' }],
	policies: ['portfolio_automation'],
	starters: ['portfolio_manage'],
	run: function* (input, ctx) {
		const sink: RunSink = { log: [], warnings: [] };
		yield* ctx.progress({ text: 'Reading book and settings', ratio: 0.05 });

		const { rows, settings, base, reportFocus, subscribers } = yield* loadBookAndSettings(
			input.send,
			ctx
		);
		if (rows.length === 0) return;

		const via = yield* resolveChannelDelivery(
			settings?.report_channel ?? null,
			subscribers.length,
			ctx,
			sink
		);

		yield* ctx.progress({ text: 'Fetching FX rates, quotes and benchmarks', ratio: 0.2 });
		const rates = yield* fetchRates(base, ctx, sink);
		const rateOf = (code: string) => (code === base ? 1 : rates.get(code));
		const priced = yield* Effect.forEach(rows, (row) => fetchHoldingQuote(row, ctx, sink), {
			concurrency: READS
		});
		const benchmarkRows = yield* Effect.forEach(
			settings?.benchmarks ?? [],
			(one) => fetchBenchmarkRow(one, ctx, sink),
			{ concurrency: READS }
		);

		const book = priced.map(({ row, ticker, quote }) => {
			const evaluated = evaluateBookLine({
				row,
				ticker,
				quote,
				rateOf,
				base,
				now: ctx.now,
				dateOf: (instant) => zonedDateOf(instant, ctx.tz)
			});
			sink.warnings.push(...evaluated.warnings);
			return evaluated;
		});

		const metrics = computeMetrics(
			book.map(({ row, value, pnl }) => ({
				asset_class: row.asset_class,
				currency: row.currency,
				value,
				unrealised_pl: isPosition(row) ? pnl : null
			}))
		);

		yield* ctx.progress({ text: 'Researching market and positions', ratio: 0.45 });
		const positionRows = book.flatMap(({ row }) => (isPosition(row) ? [row] : []));
		const { marketReads, reads } = yield* researchPositions(positionRows, ctx, sink);

		yield* ctx.progress({ text: 'Writing position calls and report', ratio: 0.7 });
		const analysed = toAnalysedPositions(book, reads);
		const plan = buildPositionsPrompt({ today: ctx.today, base, reportFocus, positions: analysed });
		const batch = yield* inferPositionSections(plan, ctx, sink);
		const { sections, positions, citedSources, writes } = applyPositionResearch({
			book,
			analysed,
			plan,
			batchSections: batch.sections,
			batchFailureMessage: batch.failureMessage,
			totalAssets: metrics.total_assets,
			today: ctx.today,
			now: ctx.now,
			log: sink.log
		});

		yield* updateHoldingWrites(writes, ctx);

		const report = yield* ctx.query.report({
			name: 'default',
			where: { for_date: { lte: ctx.today } },
			order_by: { for_date: 'desc' },
			limit: 2
		});
		const existing = report.rows.find((one) => one.for_date === ctx.today);
		const previous = report.rows.find((one) => one.for_date !== ctx.today);
		const dayChange = computeDayChange(metrics.net_assets, previous, base);
		const totals = formatTotalsLine({
			base,
			netAssets: metrics.net_assets,
			dayChange,
			...(previous === undefined ? {} : { previousDate: previous.for_date })
		});

		const markets = collectMarkets(benchmarkRows, book);
		const leadSources = collectLeadSources(marketReads, citedSources);
		const lead = yield* inferReportLead(
			buildLeadPrompt({
				today: ctx.today,
				totals,
				metrics,
				reportFocus,
				markets,
				sections,
				marketReads,
				sources: leadSources
			}),
			ctx,
			sink
		);

		const assembled = assembleDailyReport({
			base,
			now: ctx.now,
			asOf: formatAsOf(ctx.now, ctx.tz),
			latestStatementDate: latestStatementDateOf(rows),
			totals,
			dayChange,
			metrics,
			markets,
			rates,
			usedCurrencies: collectUsedCurrencies(book),
			sections,
			positions,
			citedSources,
			leadSources,
			leadOutput: lead.output,
			leadFailureMessage: lead.failureMessage,
			warnings: sink.warnings
		});
		sink.log.push(assembled.leadLogLine);

		yield* Effect.log(`portfolio_agent ${ctx.today}\n${sink.log.join('\n')}`);
		yield* ctx.progress({ text: 'Filing daily report', ratio: 0.85 });

		const reportId = yield* fileDailyReport(assembled.filed, existing, ctx);
		yield* deliverReportNotifications(
			reportId,
			assembled.headline,
			assembled.summary,
			subscribers,
			via,
			book,
			ctx
		);
	}
});
