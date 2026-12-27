import { Effect, Layer, Predicate, Schema, Stream } from 'effect';
import {
	Ai,
	JobResult,
	Render,
	TestWorkspace,
	WebRead,
	expect,
	it,
	type AiRequest,
	type AiResponse
} from '@norbital-ai/fuselage-cli/test';
import { PlainDate, id_of, type Id } from '@norbital-ai/fuselage';
import { type Provider } from '@norbital-ai/fuselage/engine';
import { ActRefused, ReadFailed } from '@norbital-ai/fuselage/errors';

const root = new URL('..', import.meta.url).pathname;

const decimal = (expected: number) => ({
	asymmetricMatch: (value: unknown) => typeof value === 'string' && Number(value) === expected,
	toString: () => `Decimal(${expected})`
});

const answer = (value: object): AiResponse => ({
	content: JSON.stringify(value),
	tool_calls: [],
	finish: 'stop',
	usage: { input: 0, output: 0 }
});

const settled = (answerObj: { readonly kind: string }) =>
	answerObj.kind === 'committed' ? Effect.void : Effect.die(new Error(answerObj.kind));

const ACME_NEWS = 'https://news.example/acme';
const ACME_LINK = `[news.example](${ACME_NEWS})`;

const feed = (title: string, url: string) =>
	`<rss><channel><item><title>${title}</title><link>${url}</link></item></channel></rss>`;

const chartPayload = (opts: {
	price: number;
	previous: number;
	currency: string;
	observedSec: number;
	volumes?: number[];
}) =>
	JSON.stringify({
		chart: {
			result: [
				{
					meta: {
						currency: opts.currency,
						regularMarketPrice: opts.price,
						regularMarketTime: opts.observedSec,
						previousClose: opts.previous
					},
					indicators: {
						quote: [
							{
								close: [opts.previous, opts.price],
								volume: opts.volumes ?? [100, 100, 100, 100, 100, 100]
							}
						]
					}
				}
			]
		}
	});

const rendered: string[] = [];
const render = Layer.succeed(Render, {
	pdf: ({ path }) =>
		Effect.sync(() => {
			rendered.push(path);
			return new TextEncoder().encode('%PDF-1.7');
		})
});

let webResponder: (url: string) => { readonly text: string; readonly html?: string } = (url) => ({
	text: '',
	html: !url.startsWith('https://news.google.com/')
		? ''
		: url.includes('ACME')
			? feed('Acme wins a large order', ACME_NEWS)
			: feed('Bond yields ease', 'https://news.example/bonds')
});

const web = Layer.succeed(WebRead, {
	read: (url) =>
		Effect.sync(() => {
			const res = webResponder(url);
			return {
				url,
				title: null,
				text: res.text,
				...(res.html === undefined ? {} : { html: res.html })
			};
		})
});

const defaultLinesAnswer = answer({
	sections: [
		{
			line: 'L1',
			headline: 'Acme wins a large order',
			happened: 'Acme won a large order, per [2].',
			matters: 'The line is the largest in the book, per [1].',
			call: 'hold',
			reason: 'The order backs the backlog, per [2].',
			confidence: 0.6
		},
		{
			line: 'L2',
			headline: 'Bond yields ease',
			happened: 'Yields eased.',
			matters: 'Duration risk is the watch item.',
			call: 'watch',
			reason: 'Nothing changed.'
		}
	]
});
const defaultLeadAnswer = answer({
	lead: 'Acme won a large order, per [3].',
	market: 'Rates were steady, per [1].'
});

let aiQueue: AiResponse[] = [];
const setAiReplies = (...replies: AiResponse[]) => {
	aiQueue = [...replies];
};

const ai = Layer.succeed(Ai, {
	ask: Ai.noSystem1,
	maxChoices: undefined,
	deciders: Effect.succeed({ models: [], default: 'default' }),
	models: ['default'],
	catalog: Effect.succeed({ models: [], default: 'default' }),
	infer: (_request: AiRequest) =>
		Stream.suspend(() => {
			const next = aiQueue.shift() ?? answer({ lead: 'Uncited.', market: 'Uncited.' });
			return Stream.make({ _tag: 'Response' as const, response: next });
		}),
	embed: () => Effect.succeed([])
});

const whatsapp: Provider = {
	driver: 'whatsapp',
	id: 'fake',
	label: 'Fake',
	setup: { kind: 'form', steps: [], fields: [{ name: 'key', label: 'Key', secret: true }] },
	async open(ctx) {
		return {
			async pair(input) {
				const key = Predicate.isObject(input) ? input['key'] : undefined;
				if (typeof key !== 'string') throw new Error('a key is required');
				await ctx.credentials.write(new Map([['credential', { key }]]));
				await ctx.status({ state: 'connected', account: key });
			},
			async close() {}
		};
	}
};

const ports = Layer.mergeAll(render, web, ai);

it.layer(
	TestWorkspace.layer({
		root,
		now: '2026-11-01T23:00:00.000Z',
		ports,
		providers: [whatsapp]
	})
)('portfolio manager workspace', (it) => {
	it.effect(
		'enforces role boundaries, field ownership, singleton settings, and past-report immutability',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const owner = yield* t.as(t.member(['portfolio_manage']));
				const viewerMember = t.member(['portfolio_read']);
				const otherMember = t.member(['portfolio_read']);
				const viewer = yield* t.as(viewerMember);
				yield* t.as(otherMember);
				const admin = yield* t.as(t.admin);
				const viewerId = yield* Schema.decodeUnknownEffect(id_of('sys_user'))(viewerMember.id);
				const otherId = yield* Schema.decodeUnknownEffect(id_of('sys_user'))(otherMember.id);

				const gold = {
					instrument: 'Gold bar',
					asset_class: 'metal',
					currency: 'USD',
					value_base: '900'
				} as const;
				expect(yield* Effect.flip(viewer.create.holding([gold]))).toBeInstanceOf(ActRefused);
				expect(yield* Effect.flip(viewer.run('portfolio_agent', {}, JobResult))).toBeInstanceOf(
					ActRefused
				);

				const createdGold = yield* owner.create.holding([gold]);
				expect(createdGold.kind).toBe('committed');
				expect(
					yield* viewer.query.holding({ name: 'default', where: { asset_class: { eq: 'metal' } } })
				).toMatchObject({ rows: [{ instrument: 'Gold bar' }] });
				const [goldRow] = yield* t.db.rows(
					Schema.Struct({ id: id_of('holding'), revision: Schema.Int }),
					{ text: `SELECT id, revision FROM holding WHERE instrument = 'Gold bar'`, params: [] }
				);
				if (goldRow === undefined) return yield* Effect.die(new Error('missing gold'));
				expect(
					yield* Effect.flip(
						owner.update.holding([{ target: goldRow, set: { live_value_base: '9999' } }])
					)
				).toBeInstanceOf(ActRefused);
				const automationCaller = yield* t.as(t.member(['portfolio_automation']));
				expect(
					yield* Effect.flip(
						automationCaller.update.holding([{ target: goldRow, set: { market_value: '9999' } }])
					)
				).toBeInstanceOf(ActRefused);
				yield* settled(yield* owner.delete.holding([{ target: goldRow }]));

				const loanRefused = yield* Effect.flip(
					owner.create.holding([
						{ instrument: 'Bridge loan', asset_class: 'loan', currency: 'USD', value_base: '500' }
					])
				);
				expect(loanRefused).toMatchObject({ _tag: 'ActRefused', key: 'errors.loan_is_owed' });

				yield* settled(
					yield* owner.create.portfolio_settings([
						{ base_currency: 'USD', report_focus: 'Highlight cash yield' }
					])
				);
				const secondSettings = yield* Effect.flip(
					owner.create.portfolio_settings([{ base_currency: 'SGD' }])
				);
				expect(secondSettings).toMatchObject({
					_tag: 'ActRefused',
					key: 'errors.settings_singleton'
				});

				expect(
					yield* viewer.query.portfolio_settings({ name: 'currency', limit: 1 })
				).toMatchObject({ rows: [{ base_currency: 'USD' }] });
				expect(
					yield* Effect.flip(viewer.query.portfolio_settings({ name: 'default', limit: 1 }))
				).toBeInstanceOf(ReadFailed);

				yield* settled(yield* viewer.create.report_subscription([{ user: viewerId }]));
				const forOther = yield* Effect.flip(viewer.create.report_subscription([{ user: otherId }]));
				expect(forOther).toMatchObject({ _tag: 'ActRefused', key: 'errors.own_subscription' });
				yield* settled(yield* owner.create.report_subscription([{ user: otherId }]));
				expect(yield* viewer.query.report_subscription({ name: 'row', limit: 10 })).toMatchObject({
					rows: [{ user: viewerMember.id }]
				});
				expect(yield* owner.query.report_subscription({ name: 'row', limit: 10 })).toMatchObject({
					rows: [{}, {}]
				});
				const subs = yield* t.db.rows(
					Schema.Struct({
						id: id_of('report_subscription'),
						revision: Schema.Int,
						user: Schema.String
					}),
					{ text: `SELECT id, revision, "user" FROM report_subscription`, params: [] }
				);
				const targets = (user: string) =>
					subs
						.filter((one) => one.user === user)
						.map(({ id, revision }) => ({ target: { id, revision } }));
				yield* settled(yield* viewer.delete.report_subscription(targets(viewerMember.id)));
				expect(yield* viewer.query.report_subscription({ name: 'row', limit: 10 })).toMatchObject({
					rows: []
				});
				yield* settled(yield* owner.delete.report_subscription(targets(otherMember.id)));

				const pastReport = {
					for_date: PlainDate.make('2026-10-30'),
					base_currency: 'USD',
					headline: 'Filed',
					summary: 'Filed',
					net_assets: '100',
					invested: '100',
					cash: '0',
					liabilities: '0'
				} as const;
				expect(yield* Effect.flip(owner.create.report([pastReport]))).toBeInstanceOf(ActRefused);
				yield* settled(yield* admin.create.report([pastReport]));
				expect(yield* viewer.query.report({ name: 'default', limit: 5 })).toMatchObject({
					rows: [{ headline: 'Filed' }]
				});
				expect(yield* Effect.flip(admin.create.report([pastReport]))).toMatchObject({
					_tag: 'ActRefused',
					key: 'errors.report_exists'
				});
				const [filedRow] = yield* t.db.rows(
					Schema.Struct({ id: id_of('report'), revision: Schema.Int }),
					{ text: `SELECT id, revision FROM report WHERE for_date = '2026-10-30'`, params: [] }
				);
				if (filedRow === undefined) return yield* Effect.die(new Error('missing report'));
				expect(
					yield* Effect.flip(
						admin.update.report([{ target: filedRow, set: { headline: 'Tampered' } }])
					)
				).toMatchObject({ _tag: 'ActRefused', key: 'errors.report_immutable' });
				yield* settled(yield* owner.delete.report([{ target: filedRow }]));
			})
	);

	it.effect(
		'normalizes holding valuation cleanly and clears stale FX, cost, and live snapshots on edits',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const owner = yield* t.as(t.member(['portfolio_manage']));
				const admin = yield* t.as(t.admin);

				yield* settled(
					yield* owner.create.holding([
						{
							instrument: 'Tencent Holdings',
							symbol: '0700.HK',
							asset_class: 'equity',
							currency: 'HKD',
							quantity: '100',
							avg_cost: '300',
							unit_price: '400',
							fx_rate: '0.128'
						}
					])
				);
				expect(
					yield* owner.query.holding({
						name: 'default',
						where: { symbol: { eq: '0700.HK' } },
						limit: 1
					})
				).toMatchObject({
					rows: [
						{
							cost_value: decimal(30000),
							market_value: decimal(40000),
							value_base: decimal(5120),
							unrealised_pl: decimal(10000),
							statement_base_currency: 'USD'
						}
					]
				});

				expect(
					yield* Effect.flip(
						owner.create.holding([
							{ instrument: 'Keyence Corp', currency: 'JPY', quantity: '10', unit_price: '60000' }
						])
					)
				).toMatchObject({ _tag: 'ActRefused', key: 'errors.holding_rate' });
				expect(
					yield* Effect.flip(
						owner.create.holding([
							{
								instrument: 'Zero FX Corp',
								currency: 'EUR',
								market_value: '100',
								fx_rate: '0'
							}
						])
					)
				).toMatchObject({ _tag: 'ActRefused', key: 'errors.fx_rate_positive' });

				const [hkRow] = yield* t.db.rows(
					Schema.Struct({ id: id_of('holding'), revision: Schema.Int }),
					{ text: `SELECT id, revision FROM holding WHERE symbol = '0700.HK'`, params: [] }
				);
				if (hkRow === undefined) return yield* Effect.die(new Error('missing 0700.HK'));
				yield* settled(
					yield* admin.update.holding([
						{
							target: hkRow,
							set: {
								live_value_base: '6000',
								quote_basis: {
									source: 'https://finance.yahoo.com',
									currency: 'HKD',
									base_currency: 'USD'
								}
							}
						}
					])
				);
				const [hkRow2] = yield* t.db.rows(
					Schema.Struct({ id: id_of('holding'), revision: Schema.Int }),
					{ text: `SELECT id, revision FROM holding WHERE id = $1`, params: [hkRow.id] }
				);
				if (hkRow2 === undefined) return yield* Effect.die(new Error('missing 0700.HK rev2'));
				yield* settled(
					yield* owner.update.holding([
						{ target: hkRow2, set: { quantity: '200', currency: 'USD' } }
					])
				);
				expect(
					yield* owner.query.holding({ name: 'default', where: { id: { eq: hkRow.id } }, limit: 1 })
				).toMatchObject({
					rows: [
						{
							currency: 'USD',
							fx_rate: null,
							market_value: decimal(80000),
							value_base: decimal(80000),
							live_value_base: null,
							quote_basis: null
						}
					]
				});

				const [hkRow3] = yield* t.db.rows(
					Schema.Struct({ id: id_of('holding'), revision: Schema.Int }),
					{ text: `SELECT id, revision FROM holding WHERE id = $1`, params: [hkRow.id] }
				);
				if (hkRow3 === undefined) return yield* Effect.die(new Error('missing 0700.HK rev3'));
				yield* settled(
					yield* owner.update.holding([{ target: hkRow3, set: { asset_class: 'cash' } }])
				);
				expect(
					yield* owner.query.holding({ name: 'default', where: { id: { eq: hkRow.id } }, limit: 1 })
				).toMatchObject({
					rows: [{ asset_class: 'cash', cost_value: null, unrealised_pl: null }]
				});

				const [hkRow4] = yield* t.db.rows(
					Schema.Struct({ id: id_of('holding'), revision: Schema.Int }),
					{ text: `SELECT id, revision FROM holding WHERE id = $1`, params: [hkRow.id] }
				);
				if (hkRow4 !== undefined) {
					yield* settled(yield* owner.delete.holding([{ target: hkRow4 }]));
				}
			})
	);

	it.effect(
		'derives a base-currency line from its unit figures, again on a new quantity, and cash and loans from their base value',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const owner = yield* t.as(t.member(['portfolio_manage']));
				const names = ['Lion City Bank', 'Reserve cash account', 'Margin loan facility'];
				const lines = () =>
					owner.query.holding({
						name: 'default',
						where: { instrument: { in: names } },
						order_by: { instrument: 'asc' }
					});

				yield* settled(
					yield* owner.create.holding([
						{
							instrument: 'Lion City Bank',
							symbol: 'LCB.SI',
							asset_class: 'equity',
							currency: 'USD',
							quantity: '200',
							avg_cost: '150',
							unit_price: '185'
						},
						{
							instrument: 'Margin loan facility',
							asset_class: 'loan',
							currency: 'USD',
							value_base: '-7500'
						},
						{
							instrument: 'Reserve cash account',
							asset_class: 'cash',
							currency: 'USD',
							value_base: '25000'
						}
					])
				);
				const created = yield* lines();
				expect(created).toMatchObject({
					rows: [
						{
							cost_value: decimal(30000),
							market_value: decimal(37000),
							value_base: decimal(37000),
							unrealised_pl: decimal(7000)
						},
						{ market_value: decimal(-7500), value_base: decimal(-7500) },
						{ market_value: decimal(25000), value_base: decimal(25000) }
					]
				});

				const [bank] = created.rows;
				if (bank === undefined) return yield* Effect.die(new Error('missing LCB.SI'));
				yield* settled(yield* owner.update.holding([{ target: bank, set: { quantity: '250' } }]));
				const changed = yield* lines();
				expect(changed.rows[0]).toMatchObject({
					cost_value: decimal(37500),
					market_value: decimal(46250),
					value_base: decimal(46250),
					unrealised_pl: decimal(8750)
				});
				yield* settled(yield* owner.delete.holding(changed.rows.map((target) => ({ target }))));
			})
	);

	it.effect(
		'validates CSV statement imports atomically (positive and derived loans, duplicates, blank names, ticker and ISIN match, empty cells, risk_rating)',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const owner = yield* t.as(t.member(['portfolio_manage']));
				const FileImportOutput = Schema.Struct({
					applied: Schema.Boolean,
					findings: Schema.Array(
						Schema.Struct({
							at: Schema.Number,
							field: Schema.optionalKey(Schema.String),
							message: Schema.String,
							severity: Schema.Literals(['warn', 'refuse'])
						})
					)
				});

				const runCsv = (name: string, csv: string) =>
					Effect.gen(function* () {
						const upload = yield* owner.upload('holding.$import.statement', {
							name,
							mime: 'text/csv',
							bytes: new TextEncoder().encode(csv)
						});
						if (upload.kind !== 'committed') return yield* Effect.die(new Error('upload failed'));
						const sync = yield* owner.sync_control('holding', 'statement', {
							mode: 'import',
							file: upload.output.id
						});
						if (sync.kind !== 'committed') return yield* Effect.die(new Error('sync failed'));
						yield* t.run_due();
						const [row] = yield* t.db.rows(Schema.Struct({ output: FileImportOutput }), {
							text: 'SELECT output FROM sys_run WHERE id = $1',
							params: [sync.output.id]
						});
						return row?.output;
					});

				const blankOut = yield* runCsv(
					'blank.csv',
					['instrument,currency,market_value', '   ,USD,100'].join('\n')
				);
				expect(blankOut?.applied).toBe(false);
				expect(blankOut?.findings[0]?.field).toBe('instrument');

				const badOut = yield* runCsv(
					'bad.csv',
					[
						'instrument,symbol,asset_class,currency,quantity,unit_price,market_value,fx_rate',
						'Stated Loan,,loan,USD,1,,500,',
						'Derived Loan,,loan,USD,10,50,,',
						'Bad Fx,,equity,EUR,1,10,,0',
						'Dup Co,,equity,USD,1,10,,',
						'Dup Co,,equity,USD,2,10,,'
					].join('\n')
				);
				expect(badOut?.applied).toBe(false);
				expect(badOut?.findings.map((f) => f.field)).toEqual([
					'market_value',
					'unit_price',
					'fx_rate',
					'instrument'
				]);

				const createOut = yield* runCsv(
					'create.csv',
					[
						'instrument,symbol,isin,asset_class,currency,quantity,avg_cost,unit_price,market_value,risk_rating',
						'Euro Corp,EUC,US0000000001,equity,USD,10,100,120,,3',
						'Ticker Corp,TKR,,equity,USD,100,100,120,,',
						'Quiet Fund,,,fund,USD,500,,,5100,'
					].join('\n')
				);
				expect(createOut?.applied).toBe(true);

				const updateOut = yield* runCsv(
					'update.csv',
					[
						'instrument,symbol,isin,asset_class,currency,quantity,avg_cost,unit_price,fx_rate,risk_rating',
						'Euro Corp Renamed,,US0000000001,,USD,20,,,,4',
						'Ticker Corporation,TKR,,,USD,150,,130,,',
						'Quiet Fund,,,,USD,600,,,,',
						'Yen Corp,YEN,,,JPY,10,55000,60000,0.0067,'
					].join('\n')
				);
				expect(updateOut?.applied).toBe(true);
				const imported = yield* owner.query.holding({
					name: 'default',
					where: {
						or: [
							{ isin: { eq: 'US0000000001' } },
							{ symbol: { in: ['TKR', 'YEN'] } },
							{ instrument: { eq: 'Quiet Fund' } }
						]
					},
					order_by: { instrument: 'asc' }
				});
				expect(imported).toMatchObject({
					rows: [
						{ instrument: 'Euro Corp', quantity: decimal(20), risk_rating: 4 },
						{
							instrument: 'Quiet Fund',
							asset_class: 'fund',
							quantity: decimal(600),
							market_value: decimal(5100),
							value_base: decimal(5100)
						},
						{
							instrument: 'Ticker Corp',
							quantity: decimal(150),
							cost_value: decimal(15000),
							market_value: decimal(19500),
							value_base: decimal(19500),
							unrealised_pl: decimal(4500)
						},
						{
							instrument: 'Yen Corp',
							asset_class: 'equity',
							cost_value: decimal(550000),
							market_value: decimal(600000),
							value_base: decimal(4020),
							unrealised_pl: decimal(50000)
						}
					]
				});
				yield* settled(yield* owner.delete.holding(imported.rows.map((target) => ({ target }))));
				const exported = yield* owner.sync_control('holding', 'statement', {
					mode: 'export',
					to: 'csv'
				});
				expect(exported.kind).toBe('committed');
				yield* t.run_due();
			})
	);

	it.effect(
		'runs daily cron with live quotes, FX, surge movement, UTC+8 same-day quote, dual-currency positions, and deduplicated owner notifications',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const investorsTeam = yield* Schema.decodeUnknownEffect(id_of('sys_team'))(
					'019b76dc-0000-7000-8000-000000000001'
				);
				const ownerMember = t.member(['portfolio_manage'], { teams: [investorsTeam] });
				const unsubscribedOwnerMember = t.member(['portfolio_manage'], { teams: [investorsTeam] });
				const owner = yield* t.as(ownerMember);
				yield* t.as(unsubscribedOwnerMember);
				const viewerMember = t.member(['portfolio_read'], { phone: '+65 9000 0001' });
				const viewer = yield* t.as(viewerMember);
				const ownerId = yield* Schema.decodeUnknownEffect(id_of('sys_user'))(ownerMember.id);
				const viewerId = yield* Schema.decodeUnknownEffect(id_of('sys_user'))(viewerMember.id);

				const [settingsRow] = yield* t.db.rows(
					Schema.Struct({ id: id_of('portfolio_settings'), revision: Schema.Int }),
					{ text: `SELECT id, revision FROM portfolio_settings LIMIT 1`, params: [] }
				);
				if (settingsRow === undefined) return yield* Effect.die(new Error('missing settings'));
				yield* settled(
					yield* owner.update.portfolio_settings([
						{ target: settingsRow, set: { benchmarks: [{ name: 'S&P 500', symbol: '^GSPC' }] } }
					])
				);
				yield* settled(
					yield* owner.create.report_subscription([{ user: ownerId }, { user: viewerId }])
				);

				const [acme] = yield* t.db.rows(
					Schema.Struct({ id: id_of('holding'), revision: Schema.Int }),
					{
						text: `SELECT id, revision FROM holding WHERE symbol = 'ACME UW'`,
						params: []
					}
				);
				if (acme === undefined) return yield* Effect.die(new Error('missing ACME'));
				yield* settled(
					yield* owner.update.holding([
						{ target: acme, set: { price_date: PlainDate.make('2026-11-02') } }
					])
				);
				yield* settled(
					yield* owner.create.holding([
						{
							instrument: 'HSBC Holdings',
							symbol: 'HSBA.L',
							asset_class: 'equity',
							currency: 'GBP',
							quantity: '100',
							avg_cost: '6',
							unit_price: '7',
							fx_rate: '1.25'
						},
						{
							instrument: 'HSBC Holdings',
							symbol: '0005.HK',
							asset_class: 'equity',
							currency: 'HKD',
							quantity: '100',
							avg_cost: '60',
							unit_price: '70',
							fx_rate: '0.128'
						}
					])
				);

				const sgSameDaySec = Math.floor(Date.parse('2026-11-01T17:00:00.000Z') / 1000);
				webResponder = (url) => {
					if (url.includes('open.er-api.com/v6/latest/USD')) {
						return {
							text: JSON.stringify({
								result: 'success',
								rates: { USD: 1, GBP: 0.8, HKD: 8, SGD: 1.3 }
							})
						};
					}
					if (url.includes('/chart/ACME?')) {
						return {
							text: chartPayload({
								price: 130,
								previous: 120,
								currency: 'USD',
								observedSec: sgSameDaySec,
								volumes: [100, 100, 100, 100, 350, 400]
							})
						};
					}
					if (url.includes('/chart/HSBA.L?')) {
						return {
							text: chartPayload({
								price: 8,
								previous: 7,
								currency: 'GBP',
								observedSec: sgSameDaySec
							})
						};
					}
					if (url.includes('/chart/0005.HK?')) {
						return {
							text: chartPayload({
								price: 80,
								previous: 70,
								currency: 'HKD',
								observedSec: sgSameDaySec
							})
						};
					}
					if (url.includes('/chart/%5EGSPC?')) {
						return {
							text: chartPayload({
								price: 6000,
								previous: 5950,
								currency: 'USD',
								observedSec: sgSameDaySec
							})
						};
					}
					if (url.startsWith('https://news.google.com/') && url.includes('ACME')) {
						return { text: '', html: feed('Acme wins a large order', ACME_NEWS) };
					}
					return { text: '', html: '' };
				};

				setAiReplies(
					answer({
						sections: [
							{
								line: 'L1',
								headline: 'Acme wins a large order',
								happened: 'Acme won a large order, per [2].',
								matters: 'The line is the largest in the book, per [1].',
								call: 'hold',
								reason: 'The order backs the backlog, per [2].',
								confidence: 0.75
							},
							{
								line: 'L3',
								headline: 'HSBC London rallies',
								happened: 'Shares rose in London, per [1].',
								matters: 'Adds to GBP exposure, per [1].',
								call: 'buy',
								reason: 'Trading momentum is positive, per [1].'
							}
						]
					}),
					defaultLeadAnswer
				);

				t.clock.set('2026-11-02T00:01:00.000Z');
				yield* t.run_due();

				const reportRes = yield* owner.query.report({
					name: 'default',
					where: { for_date: { eq: PlainDate.make('2026-11-02') } },
					limit: 1
				});
				const day1 = reportRes.rows[0];
				expect(day1).toBeDefined();
				if (day1 === undefined) return;
				expect(day1.markets?.map((m) => m.symbol)).toEqual(['^GSPC', 'ACME', '0005.HK', 'HSBA.L']);
				expect(day1.positions).toHaveLength(4);
				expect(
					day1.positions
						?.filter((p) => p.instrument === 'HSBC Holdings')
						.map((p) => p.currency)
						.sort()
				).toEqual(['GBP', 'HKD']);
				expect(day1.fx_used).toEqual(
					expect.arrayContaining([
						expect.objectContaining({ pair: 'GBP/USD' }),
						expect.objectContaining({ pair: 'HKD/USD' })
					])
				);
				expect(day1.sources).toEqual(
					expect.arrayContaining([expect.objectContaining({ url: ACME_NEWS })])
				);

				expect(
					yield* owner.query.holding({
						name: 'default',
						where: { symbol: { eq: 'HSBA.L' } },
						limit: 1
					})
				).toMatchObject({
					rows: [
						{
							live_value_base: decimal(1000),
							research_summary: expect.stringContaining('Yahoo Finance'),
							research_at: expect.any(String)
						}
					]
				});

				const ownerNotices = yield* t.db.rows(Schema.Struct({ title: Schema.String }), {
					text: `SELECT title FROM sys_notification WHERE member = $1 ORDER BY title`,
					params: [ownerMember.id]
				});
				expect(ownerNotices).toEqual([
					{ title: 'Movement on ACME UW' },
					{ title: 'Portfolio report · 2026-11-02' }
				]);
				const unsubOwnerNotices = yield* t.db.rows(Schema.Struct({ title: Schema.String }), {
					text: `SELECT title FROM sys_notification WHERE member = $1 ORDER BY title`,
					params: [unsubscribedOwnerMember.id]
				});
				expect(unsubOwnerNotices).toEqual([
					{ title: 'Movement on ACME UW' },
					{ title: 'Portfolio report · 2026-11-02' }
				]);

				const viewerNotices = yield* t.db.rows(Schema.Struct({ title: Schema.String }), {
					text: `SELECT title FROM sys_notification WHERE member = $1`,
					params: [viewerMember.id]
				});
				expect(viewerNotices).toEqual([{ title: 'Portfolio report · 2026-11-02' }]);
				yield* t.syncs.deliver();
				expect(t.fakes.links.sent).toEqual([]);

				const pdfRun = yield* viewer.run('report_pdf', { report: [day1.id] }, JobResult);
				if (pdfRun.kind !== 'committed') return yield* Effect.die(new Error(pdfRun.kind));
				yield* t.run_due();
				expect(rendered.at(-1)).toContain(`?record=report/${day1.id}&print`);
				expect(
					yield* t.db.value(Schema.Unknown, {
						text: 'SELECT output FROM sys_run WHERE id = $1',
						params: [pdfRun.output.id]
					})
				).toMatchObject({
					files: [{ name: 'portfolio-report-2026-11-02.pdf', mime: 'application/pdf' }]
				});

				setAiReplies(defaultLinesAnswer, defaultLeadAnswer);
				yield* owner.run('portfolio_agent', { send: false }, JobResult);
				yield* t.run_due();
				expect(
					yield* owner.query.report({
						name: 'default',
						where: { for_date: { eq: PlainDate.make('2026-11-02') } },
						limit: 5
					})
				).toMatchObject({ rows: [{ for_date: '2026-11-02' }] });
				expect(
					yield* owner.query.holding({ name: 'default', where: { symbol: { eq: 'ACME UW' } } })
				).toMatchObject({ rows: [{ pnl_history: [{ date: '2026-11-02' }] }] });

				const hsbcRows = yield* t.db.rows(
					Schema.Struct({ id: id_of('holding'), revision: Schema.Int }),
					{
						text: `SELECT id, revision FROM holding WHERE instrument = 'HSBC Holdings'`,
						params: []
					}
				);
				yield* settled(yield* owner.delete.holding(hsbcRows.map((target) => ({ target }))));
			})
	);

	it.effect(
		'switches base currency to SGD with accurate SGD P&L, honors send: false, and enforces envoy channel delivery rules',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const owner = yield* t.as(t.member(['portfolio_manage']));
				const admin = yield* t.as(t.admin);

				const [settingsRow] = yield* t.db.rows(
					Schema.Struct({ id: id_of('portfolio_settings'), revision: Schema.Int }),
					{ text: `SELECT id, revision FROM portfolio_settings LIMIT 1`, params: [] }
				);
				if (settingsRow === undefined) return yield* Effect.die(new Error('missing settings'));
				yield* settled(
					yield* owner.update.portfolio_settings([
						{ target: settingsRow, set: { base_currency: 'SGD', benchmarks: [] } }
					])
				);

				webResponder = (url) => {
					if (url.includes('open.er-api.com/v6/latest/SGD')) {
						return {
							text: JSON.stringify({
								result: 'success',
								rates: { SGD: 1, USD: 1 / 1.3 }
							})
						};
					}
					if (url.startsWith('https://news.google.com/')) {
						return {
							text: '',
							html: url.includes('ACME')
								? feed('Acme wins a large order', ACME_NEWS)
								: feed('Bond yields ease', 'https://news.example/bonds')
						};
					}
					return { text: '', html: '' };
				};

				t.clock.set('2026-11-02T23:00:00.000Z');
				setAiReplies(defaultLinesAnswer, defaultLeadAnswer);
				yield* owner.run('portfolio_agent', { send: false }, JobResult);
				yield* t.run_due();

				const sgdRes = yield* owner.query.report({
					name: 'default',
					where: { for_date: { eq: PlainDate.make('2026-11-03') } },
					limit: 1
				});
				const sgdReport = sgdRes.rows[0];
				expect(sgdReport).toBeDefined();
				if (sgdReport === undefined) return;
				expect(sgdReport.base_currency).toBe('SGD');
				expect(sgdReport.net_assets).toEqual(decimal(23530));
				expect(sgdReport.unrealised_pl).toEqual(decimal(2730));
				expect(sgdReport.day_change).toBeNull();
				expect(sgdReport).toMatchObject({
					headline: `Acme won a large order, per ${ACME_LINK}.`,
					summary: '- Markets: net assets SGD 23,530.00\n- ACME UW: Acme wins a large order',
					market_view: expect.stringContaining(
						'Rates were steady, per [Yahoo Finance](https://finance.yahoo.com).'
					),
					positions: [
						{
							instrument: 'Acme Robotics Inc',
							call: 'hold',
							headline: 'Acme wins a large order',
							analysis: [
								`**What happened:** Acme won a large order, per ${ACME_LINK}.`,
								'**Why it matters for the book:** The line is the largest in the book, per [Yahoo Finance](https://finance.yahoo.com).',
								`**Call:** HOLD. The order backs the backlog, per ${ACME_LINK}.`
							].join('\n\n')
						},
						{
							instrument: 'Global Bond Index Fund',
							value: decimal(6630),
							pnl: decimal(130)
						}
					]
				});
				expect(sgdReport.positions?.[1]?.call ?? null).toBeNull();
				expect(
					yield* owner.query.holding({ name: 'default', where: { symbol: { eq: 'ACME UW' } } })
				).toMatchObject({
					rows: [
						{
							research_summary: expect.stringContaining(`per ${ACME_LINK}`),
							pnl_history: [{ date: '2026-11-02' }, { date: '2026-11-03', pnl: decimal(2600) }]
						}
					]
				});
				expect(
					yield* owner.query.holding({
						name: 'default',
						where: { instrument: { eq: 'Global Bond Index Fund' } },
						limit: 1
					})
				).toMatchObject({
					rows: [
						{
							research_summary: null,
							research_at: null,
							insights: [expect.objectContaining({ url: 'https://news.example/bonds' })]
						}
					]
				});
				expect(
					yield* t.db.rows(Schema.Struct({ title: Schema.String }), {
						text: `SELECT title FROM sys_notification WHERE title = 'Portfolio report · 2026-11-03' AND member IN (SELECT id FROM sys_user WHERE phone = '+65 9000 0001')`,
						params: []
					})
				).toEqual([]);

				yield* settled(
					yield* admin.create.sys_envoy([
						{ name: 'Desk A', policies: ['portfolio_read'] },
						{ name: 'Desk B', policies: ['portfolio_read'] }
					])
				);
				const envoys = yield* t.db.rows(
					Schema.Struct({ id: id_of('sys_envoy'), name: Schema.String }),
					{ text: `SELECT id, name FROM sys_envoy ORDER BY name`, params: [] }
				);
				const [deskA, deskB] = envoys;
				if (deskA === undefined || deskB === undefined)
					return yield* Effect.die(new Error('missing envoys'));
				yield* settled(
					yield* admin.create.sys_integration([
						{ integration: 'whatsapp', name: 'WA A' },
						{ integration: 'whatsapp', name: 'WA B' }
					])
				);
				const accounts = yield* t.db.rows(
					Schema.Struct({ id: id_of('sys_integration'), name: Schema.String }),
					{ text: `SELECT id, name FROM sys_integration ORDER BY name`, params: [] }
				);
				const [waA, waB] = accounts;
				if (waA === undefined || waB === undefined)
					return yield* Effect.die(new Error('missing accounts'));
				yield* t.db.write({
					text: `UPDATE sys_integration SET status = '{"state":"connected"}'::jsonb WHERE id IN ($1, $2)`,
					params: [waA.id, waB.id]
				});
				yield* settled(
					yield* admin.create.sys_envoy_channel([
						{ envoy: deskA.id, integration: waA.id },
						{ envoy: deskB.id, integration: waB.id }
					])
				);
				yield* t.db.write({
					text: `UPDATE sys_integration SET status = '{"state":"unpaired"}'::jsonb WHERE id IN ($1, $2)`,
					params: [waA.id, waB.id]
				});

				t.clock.set('2026-11-03T23:00:00.000Z');
				setAiReplies(defaultLinesAnswer, defaultLeadAnswer);
				yield* owner.run('portfolio_agent', {}, JobResult);
				yield* t.run_due();
				yield* t.syncs.deliver();
				expect(t.fakes.links.sent).toEqual([]);
				const [unpairedReport] = yield* t.db.rows(
					Schema.Struct({
						warnings: Schema.NullOr(Schema.Array(Schema.Struct({ category: Schema.String })))
					}),
					{ text: `SELECT warnings FROM report WHERE for_date = '2026-11-04'`, params: [] }
				);
				expect(unpairedReport?.warnings?.map((w) => w.category)).toContain('delivery');

				yield* t.integrations.pair(waA.id, { key: 'a1' });
				yield* t.integrations.pair(waB.id, { key: 'b1' });
				t.clock.set('2026-11-04T23:00:00.000Z');
				setAiReplies(defaultLinesAnswer, defaultLeadAnswer);
				yield* owner.run('portfolio_agent', {}, JobResult);
				yield* t.run_due();
				yield* t.syncs.deliver();
				expect(t.fakes.links.sent).toEqual([]);
				const [ambigReport] = yield* t.db.rows(
					Schema.Struct({
						day_change: Schema.NullOr(Schema.String),
						warnings: Schema.NullOr(Schema.Array(Schema.Struct({ category: Schema.String })))
					}),
					{
						text: `SELECT day_change::text, warnings FROM report WHERE for_date = '2026-11-05'`,
						params: []
					}
				);
				expect(ambigReport?.day_change).toEqual(decimal(0));
				expect(ambigReport?.warnings?.map((w) => w.category)).toContain('delivery');

				const [settingsRow2] = yield* t.db.rows(
					Schema.Struct({ id: id_of('portfolio_settings'), revision: Schema.Int }),
					{ text: `SELECT id, revision FROM portfolio_settings LIMIT 1`, params: [] }
				);
				if (settingsRow2 === undefined) return yield* Effect.die(new Error('missing settings2'));
				yield* settled(
					yield* owner.update.portfolio_settings([
						{ target: settingsRow2, set: { report_channel: waB.id } }
					])
				);
				t.clock.set('2026-11-05T23:00:00.000Z');
				setAiReplies(defaultLinesAnswer, defaultLeadAnswer);
				yield* owner.run('portfolio_agent', {}, JobResult);
				yield* t.run_due();
				yield* t.syncs.deliver();
				expect(t.fakes.links.sent).toHaveLength(1);
				expect(t.fakes.links.sent[0]).toMatchObject({
					instance: waB.id,
					message: expect.objectContaining({
						to: '6590000001@s.whatsapp.net',
						text: expect.stringContaining('Acme won a large order, per news.example.'),
						attachments: [expect.objectContaining({ mime: 'application/pdf' })]
					})
				});
				yield* t.event(waB.id, {
					kind: 'delivery',
					provider_id: `${waB.id}:1`,
					report: { kind: 'delivered', at: t.clock.now(), provider: 'fake' }
				});
				expect(
					yield* t.db.rows(Schema.Struct({ status: Schema.NullOr(Schema.String) }), {
						text: 'SELECT status FROM sys_message WHERE integration = $1',
						params: [waB.id]
					})
				).toContainEqual({ status: 'delivered' });
			})
	);

	it.effect(
		'files the report with a warning for each rate, quote and benchmark nobody answered',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const owner = yield* t.as(t.member(['portfolio_manage']));
				const [settingsRow] = yield* t.db.rows(
					Schema.Struct({ id: id_of('portfolio_settings'), revision: Schema.Int }),
					{ text: `SELECT id, revision FROM portfolio_settings LIMIT 1`, params: [] }
				);
				if (settingsRow === undefined) return yield* Effect.die(new Error('missing settings'));
				yield* settled(
					yield* owner.update.portfolio_settings([
						{ target: settingsRow, set: { benchmarks: [{ name: 'S&P 500', symbol: '^GSPC' }] } }
					])
				);
				webResponder = () => ({ text: '', html: '' });
				setAiReplies();
				t.clock.set('2026-11-07T00:01:00.000Z');
				yield* t.run_due();
				const { rows } = yield* owner.query.report({
					name: 'default',
					where: { for_date: { eq: PlainDate.make('2026-11-07') } },
					limit: 1
				});
				expect(rows[0]?.warnings?.map((one) => one.category)).toEqual(
					expect.arrayContaining(['fx', 'quote', 'benchmark'])
				);
			})
	);

	it.effect(
		'refuses a run when the book exceeds the 200-line cap without filing a partial report',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const owner = yield* t.as(t.member(['portfolio_manage']));
				yield* settled(
					yield* owner.create.holding(
						Array.from(
							{ length: 200 },
							(_, index) =>
								({
									instrument: `Deposit ${index + 1}`,
									asset_class: 'cash',
									currency: 'SGD',
									value_base: '1'
								}) as const
						)
					)
				);
				const standing = Effect.all(
					{
						report: owner.query.report({ name: 'default', limit: 20 }),
						holding: owner.query.holding({
							name: 'default',
							where: { symbol: { eq: 'ACME UW' } }
						})
					},
					{ concurrency: 'unbounded' }
				);
				const before = yield* standing;
				t.clock.set('2026-11-07T00:30:00.000Z');
				yield* owner.run('portfolio_agent', {}, JobResult);
				expect((yield* Effect.flip(t.run_due())).runs).toMatchObject([
					{ automation: 'portfolio_agent' }
				]);
				const after = yield* standing;
				expect(after.report.rows).toEqual(before.report.rows);
				expect(after.holding.rows).toEqual(before.holding.rows);
			})
	);
});
