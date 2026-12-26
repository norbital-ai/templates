import { BigDecimal, Effect, Option, Result } from 'effect';
import {
	automation,
	is_instance,
	msg,
	type CreateInput,
	type UpdateInput
} from '@norbital-ai/fuselage';
import {
	computeMetrics,
	costInBase,
	isPosition,
	isQuoteBeforeStatement,
	valueLine
} from '../lib/portfolio/book.ts';
import { CHAT_DRIVERS, resolveDeliveryChannel } from '../lib/portfolio/channel.ts';
import {
	HUNDRED,
	dec,
	formatDecimal,
	formatNumberDecimal,
	roundDecimal,
	type D
} from '../lib/portfolio/format.ts';
import {
	NEWS_URL,
	QUOTE_SOURCE,
	QUOTE_URL,
	RATES_SOURCE,
	RATES_URL,
	cite,
	movementOf,
	parseHeadlines,
	parseQuote,
	parseRates,
	quoteSymbol,
	readPage,
	search,
	sourceOf,
	unlinked,
	type Quote,
	type Read,
	type Source
} from '../lib/portfolio/market.ts';
import {
	CALL_FIELDS,
	WRITING_RULES,
	buildDataLine,
	buildFxUsed,
	buildLeadPrompt,
	buildPositionReportEntry,
	buildPositionsPrompt,
	dedupeMarkets,
	formatTotalsLine,
	marketRowOf,
	nextPnlHistory,
	signalsOfQuote,
	type AnalysedPosition,
	type MarketRow
} from '../lib/portfolio/report.ts';

const PNL_DAYS = 90;
const RESEARCHED = 6;
const LINES = 200;
const SUBSCRIBERS = 1000;
const READS = 4;
const DEFAULT_CURRENCY = 'USD';

export default automation({
	description: 'automations.portfolio_agent.description',
	input: { send: { kind: 'bool', optional: true, default: true } },
	concurrency: { max: 1 },
	on: [{ cron: '0 8 * * *' }],
	policies: ['portfolio_automation'],
	run: function* (input, ctx) {
		const log: string[] = [];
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
		if (input.send !== false && report_subscription.next !== null) {
			return yield* ctx.refuse('errors.too_many_subscribers', {
				values: { subscribers: String(SUBSCRIBERS) }
			});
		}

		const settings = portfolio_settings.rows[0];
		const base = settings?.base_currency ?? DEFAULT_CURRENCY;
		const reportFocus = settings?.report_focus?.trim() ?? '';
		const subscribers = input.send === false ? [] : report_subscription.rows.map((one) => one.user);
		if (holding.rows.length === 0) return;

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

		const { resolution } = resolveDeliveryChannel({
			envoys: sys_envoy.rows,
			bindings: sys_envoy_channel.rows,
			integrations: sys_integration.rows,
			selectedId: settings?.report_channel ?? null
		});

		const via: NonNullable<ReturnType<typeof chatInstanceId>>[] = [];
		const pushChannel = (id: string) => {
			const row = sys_integration.rows.find((one) => one.id === id);
			const instanceId = row === undefined ? null : chatInstanceId(row);
			if (instanceId !== null) via.push(instanceId);
		};

		let deliveryLog = '';
		switch (resolution.kind) {
			case 'selected_ready':
			case 'auto_single':
				pushChannel(resolution.channel.id);
				deliveryLog = `${subscribers.length} subscriber(s) sent through ${resolution.channel.label}`;
				break;
			case 'selected_not_deployed':
				deliveryLog = `${subscribers.length} subscriber(s) notified in the app only: ${resolution.channel.label} has no active envoy deployed`;
				if (subscribers.length > 0) warn('delivery', resolution.channel.name, deliveryLog);
				break;
			case 'selected_unpaired':
				deliveryLog = `${subscribers.length} subscriber(s) notified in the app only: selected delivery channel${resolution.channel ? ` ${resolution.channel.name}` : ''} is not connected`;
				if (subscribers.length > 0)
					warn('delivery', resolution.channel?.name ?? 'Delivery channel', deliveryLog);
				break;
			case 'multiple_connected':
				deliveryLog = `${subscribers.length} subscriber(s) notified in the app only: ${resolution.count} connected envoy channels found — choose one in Configuration`;
				if (subscribers.length > 0) warn('delivery', 'Delivery channel', deliveryLog);
				break;
			case 'unpaired_envoy':
				deliveryLog = `${subscribers.length} subscriber(s) notified in the app only: envoy channel is not connected yet`;
				if (subscribers.length > 0) warn('delivery', 'Delivery channel', deliveryLog);
				break;
			case 'no_envoy':
				deliveryLog = `${subscribers.length} subscriber(s) notified in the app only: no envoy is deployed on a chat account`;
				break;
		}
		if (subscribers.length > 0) log.push(deliveryLog);

		yield* ctx.progress({ text: 'Fetching FX rates, quotes and benchmarks', ratio: 0.2 });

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

		const rateOf = (code: string) => (code === base ? 1 : rates.get(code));

		const priced = yield* Effect.forEach(
			holding.rows,
			Effect.fnUntraced(function* (row: (typeof holding.rows)[number]) {
				const ticker = row.symbol ? quoteSymbol(row.symbol) : null;
				if (!ticker) return { row, ticker: null, quote: null };
				const page = yield* read(QUOTE_URL(ticker));
				if (Result.isFailure(page)) {
					log.push(`quote ${ticker}: fetch failed (${page.failure.message})`);
					warn('quote', ticker, `Quote fetch failed: ${page.failure.message}`);
					return { row, ticker, quote: null };
				}
				const parsed = parseQuote(page.success.text);
				if (Result.isFailure(parsed)) {
					yield* Effect.logWarning(`quote ${ticker} parse failed: ${parsed.failure}`);
					log.push(`quote ${ticker}: ${parsed.failure}`);
					warn('quote', ticker, `Quote unavailable: ${parsed.failure}`);
					return { row, ticker, quote: null };
				}
				if (isQuoteBeforeStatement(parsed.success.observedAt, row.price_date, ctx.tz)) {
					warn('quote', ticker, 'Quote predates the latest statement.');
					return { row, ticker, quote: null };
				}
				log.push(`quote ${ticker}: ${parsed.success.price}`);
				return { row, ticker, quote: { ...parsed.success, source: QUOTE_URL(ticker) } };
			}),
			{ concurrency: READS }
		);

		const benchmarkRows = yield* Effect.forEach(
			settings?.benchmarks ?? [],
			Effect.fnUntraced(function* (
				one: NonNullable<NonNullable<typeof settings>['benchmarks']>[number]
			) {
				const page = yield* read(QUOTE_URL(one.symbol));
				if (Result.isFailure(page)) {
					log.push(`benchmark ${one.symbol}: fetch failed (${page.failure.message})`);
					warn(
						'benchmark',
						one.name ?? one.symbol,
						`Benchmark fetch failed: ${page.failure.message}`
					);
					return null;
				}
				const parsed = parseQuote(page.success.text);
				if (Result.isFailure(parsed)) {
					yield* Effect.logWarning(`benchmark ${one.symbol} parse failed: ${parsed.failure}`);
					log.push(`benchmark ${one.symbol}: ${parsed.failure}`);
					warn(
						'benchmark',
						one.name ?? one.symbol,
						`Benchmark quote unavailable: ${parsed.failure}`
					);
					return null;
				}
				log.push(`benchmark ${one.symbol}: ${parsed.success.price}`);
				return marketRowOf(one.symbol, one.name ?? one.symbol, parsed.success);
			}),
			{ concurrency: READS }
		);

		type LiveUpdate = ReturnType<typeof signalsOfQuote> & {
			readonly quote_basis: {
				readonly source: string;
				readonly currency: string;
				readonly base_currency: string;
				readonly observed_at: Quote['observedAt'];
			};
			readonly live_price: string;
			readonly live_change_pct: string | null;
			readonly live_value_base: string;
			readonly price_updated_at: typeof ctx.now;
			readonly volume_ratio: string | null;
			readonly movement: ReturnType<typeof movementOf>;
		};

		const book: {
			readonly row: (typeof holding.rows)[number];
			readonly ticker: string | null;
			readonly quote: (Quote & { readonly source: string }) | null;
			readonly live: LiveUpdate | null;
			readonly value: D;
			readonly cost: D | null;
			readonly pnl: D | null;
			readonly pnl_pct: D | null;
		}[] = [];

		for (const { row, ticker, quote } of priced) {
			const valued =
				quote === null ? null : { price: quote.price, currency: quote.currency ?? row.currency };
			if (quote !== null && valued !== null && rateOf(valued.currency) === undefined) {
				warn(
					'fx',
					valued.currency,
					`No ${valued.currency}/${base} FX rate available to revalue ${row.symbol ?? row.instrument}; statement rate kept.`
				);
			}
			const { value, unconverted } = valueLine(row, valued, rateOf, base, ctx.tz);
			if (unconverted) {
				warn(
					'fx',
					row.currency,
					`No ${row.currency}/${base} FX rate available to value ${row.symbol ?? row.instrument} in ${base}.`
				);
			}

			const live: LiveUpdate | null =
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
							price_updated_at: ctx.now,
							volume_ratio:
								quote.volume_ratio === null ? null : formatNumberDecimal(quote.volume_ratio, 2),
							movement: movementOf(quote.volume_ratio),
							...signalsOfQuote(quote)
						}
					: null;

			const cost = isPosition(row) ? costInBase(row, rateOf, base) : null;
			if (isPosition(row) && row.cost_value !== null && cost === null && !unconverted) {
				warn(
					'fx',
					row.currency,
					`No ${row.currency}/${base} FX rate available to convert cost for ${row.symbol ?? row.instrument}.`
				);
			}
			const pnl =
				!isPosition(row) || unconverted || cost === null
					? null
					: roundDecimal(BigDecimal.subtract(value, cost), 2);
			const pnl_pct =
				pnl !== null && cost !== null && BigDecimal.isPositive(cost)
					? roundDecimal(BigDecimal.divideUnsafe(BigDecimal.multiply(pnl, HUNDRED), cost), 2)
					: null;

			book.push({ row, ticker, quote, live, value, cost, pnl, pnl_pct });
		}

		const metrics = computeMetrics(
			book.map(({ row, value, pnl }) => ({
				asset_class: row.asset_class,
				currency: row.currency,
				value,
				unrealised_pl: isPosition(row) ? pnl : null
			}))
		);

		yield* ctx.progress({ text: 'Researching market and positions', ratio: 0.45 });

		const marketReads = yield* search(ctx, 'stock market today', 3, log);
		const positionRows = book.flatMap(({ row }) => (isPosition(row) ? [row] : []));
		const reads = new Map<string, Read[]>();

		for (const row of positionRows.slice(0, RESEARCHED)) {
			reads.set(row.id, [
				...(yield* search(ctx, `${row.symbol ?? row.instrument} stock news`, 2, log))
			]);
		}

		yield* Effect.forEach(
			positionRows.filter((row) => (reads.get(row.id) ?? []).length === 0),
			Effect.fnUntraced(function* (row: (typeof positionRows)[number]) {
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

		for (const row of positionRows) {
			for (const source of row.sources ?? []) {
				const text = yield* readPage(ctx, source.url);
				log.push(
					`source ${source.label}: ${Option.isSome(text) ? `${text.value.length} characters` : 'nothing readable'}`
				);
				if (Option.isSome(text)) {
					reads.set(row.id, [
						...(reads.get(row.id) ?? []),
						{ label: source.label, url: source.url, text: text.value }
					]);
				} else {
					warn('research', source.label, `Stored source ${source.url} returned no readable text.`);
				}
			}
		}

		yield* ctx.progress({ text: 'Writing position calls and report', ratio: 0.7 });

		const analysed: AnalysedPosition[] = book.flatMap((item) =>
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

		const plan = buildPositionsPrompt({
			today: ctx.today,
			base,
			reportFocus,
			positions: analysed
		});

		const batchResult =
			plan === null
				? null
				: yield* ctx.ai.sys_2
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
							Effect.tapCause((cause) =>
								Effect.logWarning('model infer failed for the lines', cause)
							),
							Effect.result
						);

		if (batchResult !== null && Result.isFailure(batchResult)) {
			warn('model', 'Position analysis', `Model analysis failed: ${batchResult.failure.message}`);
		}

		const batchSections =
			batchResult !== null && Result.isSuccess(batchResult) ? batchResult.success.sections : [];

		const sections: NonNullable<ReturnType<typeof buildPositionReportEntry>['cited']>['entry'][] =
			[];
		const positions: NonNullable<CreateInput<'report'>['positions']>[number][] = [];
		const citedSources: Source[] = [];
		const writes: { target: (typeof holding.rows)[number]; set: UpdateInput<'holding'> }[] = [];

		const bookById = new Map(book.map((item) => [item.row.id, item]));
		for (const item of book) {
			if (!isPosition(item.row) && item.live !== null) {
				writes.push({ target: item.row, set: item.live });
			}
		}

		for (const position of analysed) {
			const item = bookById.get(position.id);
			if (item === undefined) continue;
			const { row, live } = item;
			const name = row.symbol ?? row.instrument;
			const lineKey = plan?.lineKeyById.get(row.id);
			const modelSection =
				lineKey === undefined ? null : (batchSections.find((one) => one.line === lineKey) ?? null);
			const allowedSources = plan?.allowedSourcesById.get(row.id) ?? [QUOTE_SOURCE];

			const { entry, cited } = buildPositionReportEntry({
				position,
				totalAssets: metrics.total_assets,
				modelSection,
				allowedSources
			});
			positions.push(entry);

			log.push(
				`model ${name}: ${
					lineKey === undefined
						? 'nothing read'
						: batchResult !== null && Result.isFailure(batchResult)
							? `failed (${batchResult.failure.message})`
							: cited
								? cited.entry.call
								: 'dropped, uncited'
				}`
			);

			if (cited) {
				sections.push(cited.entry);
				citedSources.push(...cited.sources);
			}

			const history = nextPnlHistory(
				row.pnl_history,
				ctx.today,
				position.pnl,
				position.pnl_pct,
				PNL_DAYS
			);
			const patch: UpdateInput<'holding'> = {
				...(live ?? {}),
				...(history === undefined ? {} : { pnl_history: history }),
				...(cited === null
					? {}
					: {
							research_summary: cited.entry.analysis,
							research_at: ctx.now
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

			if (Object.keys(patch).length > 0) {
				writes.push({ target: row, set: patch });
			}
		}

		if (writes.length > 0) {
			const holdingsAnswer = yield* ctx.update.holding(writes);
			if (holdingsAnswer.kind !== 'committed')
				return yield* ctx.refuse('errors.holdings_not_updated');
		}

		const holdingMarkets: MarketRow[] = book.flatMap(({ row, ticker, quote }) =>
			quote && ticker ? [marketRowOf(ticker, row.instrument, quote)] : []
		);
		const markets = dedupeMarkets([
			...benchmarkRows.filter((row): row is MarketRow => row !== null),
			...holdingMarkets
		]);
		const quoted = markets.length > 0;

		const latestStatementDate = holding.rows
			.flatMap((one) => (one.price_date === null ? [] : [one.price_date]))
			.sort()
			.at(-1);

		const dataLine = buildDataLine({
			now: ctx.now,
			tz: ctx.tz,
			...(latestStatementDate === undefined ? {} : { latestStatementDate }),
			hasQuotes: quoted,
			hasRates: rates.size > 0
		});

		const report = yield* ctx.query.report({
			name: 'default',
			where: { for_date: { lte: ctx.today } },
			order_by: { for_date: 'desc' },
			limit: 2
		});
		const existing = report.rows.find((one) => one.for_date === ctx.today);
		const previous = report.rows.find((one) => one.for_date !== ctx.today);
		const dayChange =
			previous && previous.base_currency === base
				? roundDecimal(BigDecimal.subtract(metrics.net_assets, dec(previous.net_assets)), 2)
				: null;

		const totals = formatTotalsLine({
			base,
			netAssets: metrics.net_assets,
			dayChange,
			...(previous === undefined ? {} : { previousDate: previous.for_date })
		});

		const leadSources = [
			...new Set([QUOTE_SOURCE, RATES_SOURCE, ...marketReads.map(sourceOf), ...citedSources])
		];
		const viewResult = yield* ctx.ai.sys_2
			.infer({
				mode: 'single',
				label: 'lead',
				system: `You write the lead and the market paragraph of a daily portfolio report for the owner of the book.\n${WRITING_RULES}`,
				prompt: buildLeadPrompt({
					today: ctx.today,
					totals,
					metrics,
					reportFocus,
					markets,
					sections,
					marketReads,
					sources: leadSources
				}),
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

		const sources = [
			...new Map(
				[...citedSources, ...(lead?.sources ?? []), ...(move?.sources ?? [])].map((one) => [
					one.url,
					{ ...one, at: ctx.now }
				])
			).values()
		];

		const usedCurrencies = new Set<string>();
		for (const { row, quote } of book) {
			usedCurrencies.add(row.currency);
			if (quote?.currency) usedCurrencies.add(quote.currency);
		}

		yield* Effect.log(`portfolio_agent ${ctx.today}\n${log.join('\n')}`);

		const filed: Omit<CreateInput<'report'>, 'for_date'> = {
			base_currency: base,
			headline,
			summary,
			markets,
			market_view: [dataLine, move?.text ?? ''].filter((part) => part.length > 0).join('\n\n'),
			net_assets: formatDecimal(metrics.net_assets, 2),
			invested: formatDecimal(metrics.invested, 2),
			cash: formatDecimal(metrics.cash, 2),
			liabilities: formatDecimal(metrics.liabilities, 2),
			unrealised_pl:
				metrics.unrealised_pl === null ? null : formatDecimal(metrics.unrealised_pl, 2),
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
			positions,
			sources,
			warnings
		};

		yield* ctx.progress({ text: 'Filing daily report', ratio: 0.85 });
		const answer = existing
			? yield* ctx.update.report([{ target: existing, set: filed }])
			: yield* ctx.create.report([{ for_date: ctx.today, ...filed }]);
		const written = answer.records.find((record) => record.model === 'report') ?? existing;
		if (answer.kind !== 'committed' || written === undefined)
			return yield* ctx.refuse('errors.report_not_filed');

		const title = msg('notifications.portfolio_report.title', { date: ctx.today });
		const reportOnce = `report-${ctx.today}`;
		const reportLink = { model: 'report' as const, id: written.id };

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
	}
});
