import { Effect, Layer, Predicate, Schema } from 'effect';
import { JobResult, TestWorkspace, expect, it } from '@norbital-ai/fuselage-cli/test';
import { PlainDate, id_of } from '@norbital-ai/fuselage';
import { Render, WebRead, type Provider } from '@norbital-ai/fuselage/engine';
import { ActRefused, ReadFailed } from '@norbital-ai/fuselage/errors';
import portfolioManagePolicy from '../src/access_control/policy/+portfolio_manage.policy.ts';
import portfolioReadPolicy from '../src/access_control/policy/+portfolio_read.policy.ts';

const root = new URL('..', import.meta.url).pathname;

/** A stored decimal (a string) equal to `expected`. */
const decimal = (expected: number) => ({
	asymmetricMatch: (value: unknown) => typeof value === 'string' && Number(value) === expected,
	toString: () => `Decimal(${expected})`
});
const answer = (value: object) => ({
	content: JSON.stringify(value),
	tool_calls: [],
	finish: 'stop' as const,
	usage: { input: 0, output: 0 }
});
/**
 * Both lines read headlines only, so one call answers a section for each ([1] the quotes, [2] Acme's story, [3] the
 * bond's): Acme's cites its sources; the bond's cites nothing and is dropped.
 */
const lines = answer({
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
/** Lead sources: [1] quotes, [2] rates, [3] Acme's story. */
const lead = answer({
	lead: 'Acme won a large order, per [3].',
	market: 'Rates were steady, per [1].'
});

/** The page renderer: keeps the path of each record view it prints; its PDF bytes are a stand-in. */
const rendered: string[] = [];
const render = Layer.succeed(Render, {
	pdf: ({ path }) =>
		Effect.sync(() => {
			rendered.push(path);
			return new TextEncoder().encode('%PDF-1.7');
		})
});
/** The web: Acme's news feed carries one story and the bond fund's one; quotes and rates read empty. */
const ACME_NEWS = 'https://news.example/acme';
const ACME_LINK = `[news.example](${ACME_NEWS})`;
const feed = (title: string, url: string) =>
	`<rss><channel><item><title>${title}</title><link>${url}</link></item></channel></rss>`;
const web = Layer.succeed(WebRead, {
	read: (url) =>
		Effect.succeed({
			url,
			title: null,
			text: '',
			html: !url.startsWith('https://news.google.com/')
				? ''
				: url.includes('ACME')
					? feed('Acme wins a large order', ACME_NEWS)
					: feed('Bond yields ease', 'https://news.example/bonds')
		})
});
const ports = Layer.mergeAll(render, web);

it.layer(TestWorkspace.layer({ root, ports }))('the book', (it) => {
	it.effect('an owner adds a holding; a viewer reads the book but cannot', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const owner = yield* t.as(t.member(['portfolio_manage']));
			const viewer = yield* t.as(t.member(['portfolio_read']));
			const gold = {
				instrument: 'Gold bar',
				asset_class: 'metal',
				currency: 'USD',
				value_base: '900'
			} as const;
			yield* owner.act({ 'holding.create': [gold] });
			const refused = yield* Effect.flip(viewer.act({ 'holding.create': [gold] }));
			expect(refused).toBeInstanceOf(ActRefused);
			expect(
				yield* viewer.query({
					holding: { where: { asset_class: { eq: 'metal' } }, fields: ['instrument'] }
				})
			).toMatchObject({ holding: { rows: [{ instrument: 'Gold bar' }] } });
		})
	);

	it.effect(
		'a client subscribes and unsubscribes only themselves; an owner sees every subscriber',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const owner = yield* t.as(t.member(['portfolio_manage']));
				const holder = t.member(['portfolio_read']);
				const other = t.member(['portfolio_read']);
				const client = yield* t.as(holder);
				yield* t.as(other);
				const otherId = yield* Schema.decodeUnknownEffect(id_of('sys_user'))(other.id);

				yield* settled(yield* client.act({ 'report_subscription.create': [{}] }));
				const someoneElse = yield* Effect.flip(
					client.act({ 'report_subscription.create': [{ user: otherId }] })
				);
				expect(someoneElse).toMatchObject({ _tag: 'ActRefused', key: 'errors.own_subscription' });
				yield* settled(yield* owner.act({ 'report_subscription.create': [{ user: otherId }] }));

				expect(yield* client.query({ report_subscription: { limit: 10 } })).toMatchObject({
					report_subscription: { rows: [{ user: holder.id }] }
				});
				expect(yield* owner.query({ report_subscription: { limit: 10 } })).toMatchObject({
					report_subscription: { rows: [{}, {}] }
				});

				const [row] = yield* t.db.rows(
					Schema.Struct({ id: id_of('report_subscription'), revision: Schema.Int }),
					{
						text: `SELECT id, revision FROM report_subscription WHERE "user" = $1`,
						params: [holder.id]
					}
				);
				if (row === undefined) return yield* Effect.die(new Error('no subscription'));
				yield* settled(yield* client.act({ 'report_subscription.delete': [{ target: row }] }));
				expect(yield* client.query({ report_subscription: { limit: 10 } })).toMatchObject({
					report_subscription: { rows: [] }
				});
			})
	);

	it.effect('a loan is owed, a day has one report and an owner cannot write one', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const owner = yield* t.as(t.member(['portfolio_manage']));
			const admin = yield* t.as(t.admin);
			const loan = yield* Effect.flip(
				owner.act({
					'holding.create': [
						{ instrument: 'Bridge loan', asset_class: 'loan', currency: 'USD', value_base: '500' }
					]
				})
			);
			expect(loan).toMatchObject({ _tag: 'ActRefused', key: 'errors.loan_is_owed' });

			const report = {
				for_date: PlainDate.make('2026-11-01'),
				base_currency: 'USD',
				headline: 'Draft',
				summary: 'Draft',
				net_assets: '1',
				invested: '1',
				cash: '0',
				liabilities: '0'
			} as const;
			expect(yield* Effect.flip(owner.act({ 'report.create': [report] }))).toBeInstanceOf(
				ActRefused
			);
			yield* admin.act({ 'report.create': [report] });
			const twice = yield* Effect.flip(admin.act({ 'report.create': [report] }));
			expect(twice).toMatchObject({ _tag: 'ActRefused', key: 'errors.report_exists' });
		})
	);

	it.effect(
		'a viewer reads dashboard, holdings, reports and base currency cleanly without accessing configuration or full settings',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const owner = yield* t.as(t.member(['portfolio_manage']));
				const viewer = yield* t.as(t.member(['portfolio_read']));

				expect(portfolioReadPolicy.capabilities?.apps).toEqual(['portfolio']);
				expect(portfolioManagePolicy.capabilities?.apps).toEqual(['portfolio', 'configuration']);

				yield* settled(
					yield* owner.act({
						'portfolio_settings.create': [
							{
								base_currency: 'SGD',
								report_focus: 'Highlight cash yield and FX hedges'
							}
						]
					})
				);

				// Narrow currency output succeeds for portfolio_read (used by Holdings page)
				expect(
					yield* viewer.query({
						portfolio_settings: { output: 'currency', fields: ['base_currency'], limit: 1 },
						holding: { fields: ['instrument', 'symbol', 'value_base'], limit: 10 },
						report: { fields: ['for_date', 'headline'], limit: 5 }
					})
				).toMatchObject({
					portfolio_settings: { rows: [{ base_currency: 'SGD' }] }
				});

				// Default output (benchmarks, report_focus, report_channel) stays refused for portfolio_read
				const denied = yield* Effect.flip(
					viewer.query({
						portfolio_settings: { fields: ['base_currency', 'report_focus'], limit: 1 }
					})
				);
				expect(denied).toBeInstanceOf(ReadFailed);
			})
	);

	it.effect(
		'auto-derives cost_value, market_value, value_base and unrealised_pl on holding create and update',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const owner = yield* t.as(t.member(['portfolio_manage']));

				// A line in the base currency (SGD, set above), from its unit figures alone
				const created = yield* owner.act({
					'holding.create': [
						{
							instrument: 'Lion City Bank',
							symbol: 'LCB.SI',
							asset_class: 'equity',
							currency: 'SGD',
							quantity: '200',
							avg_cost: '150',
							unit_price: '185'
						}
					]
				});
				expect(created.kind).toBe('committed');

				expect(
					yield* owner.query({
						holding: { where: { symbol: { eq: 'LCB.SI' } }, limit: 1 }
					})
				).toMatchObject({
					holding: {
						rows: [
							{
								cost_value: decimal(30000),
								market_value: decimal(37000),
								value_base: decimal(37000),
								unrealised_pl: decimal(7000)
							}
						]
					}
				});

				// Foreign HKD equity with statement FX rate
				yield* settled(
					yield* owner.act({
						'holding.create': [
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
						]
					})
				);
				expect(
					yield* owner.query({
						holding: { where: { symbol: { eq: '0700.HK' } }, limit: 1 }
					})
				).toMatchObject({
					holding: {
						rows: [
							{
								cost_value: decimal(30000),
								market_value: decimal(40000),
								value_base: decimal(5120),
								unrealised_pl: decimal(10000)
							}
						]
					}
				});

				// A foreign line's base value is never guessed: it needs the rate, or both values
				const unrated = yield* Effect.flip(
					owner.act({
						'holding.create': [
							{ instrument: 'Keyence Corp', currency: 'JPY', quantity: '10', unit_price: '60000' }
						]
					})
				);
				expect(unrated).toMatchObject({ _tag: 'ActRefused', key: 'errors.holding_rate' });

				// Updating quantity recomputes totals automatically
				const [bank] = yield* t.db.rows(
					Schema.Struct({ id: id_of('holding'), revision: Schema.Int }),
					{
						text: `SELECT id, revision FROM holding WHERE symbol = 'LCB.SI'`,
						params: []
					}
				);
				if (bank === undefined) return yield* Effect.die(new Error('missing line'));
				yield* settled(
					yield* owner.act({
						'holding.update': [{ target: bank, set: { quantity: '250' } }]
					})
				);
				expect(
					yield* owner.query({
						holding: { where: { symbol: { eq: 'LCB.SI' } }, limit: 1 }
					})
				).toMatchObject({
					holding: {
						rows: [
							{
								cost_value: decimal(37500),
								market_value: decimal(46250),
								value_base: decimal(46250),
								unrealised_pl: decimal(8750)
							}
						]
					}
				});

				// Cash and loan creates submitting RecordForm's default market_value: '0' alongside value_base
				// derive market_value from value_base when in the book's base currency (SGD from settings above).
				yield* settled(
					yield* owner.act({
						'holding.create': [
							{
								instrument: 'Operating Cash Account',
								asset_class: 'cash',
								currency: 'SGD',
								market_value: '0',
								value_base: '25000'
							},
							{
								instrument: 'Margin Loan Facility',
								asset_class: 'loan',
								currency: 'SGD',
								market_value: '0',
								value_base: '-7500'
							}
						]
					})
				);
				expect(
					yield* owner.query({
						holding: {
							where: {
								instrument: { in: ['Operating Cash Account', 'Margin Loan Facility'] }
							},
							order_by: { instrument: 'asc' },
							limit: 2
						}
					})
				).toMatchObject({
					holding: {
						rows: [
							{
								instrument: 'Margin Loan Facility',
								market_value: decimal(-7500),
								value_base: decimal(-7500)
							},
							{
								instrument: 'Operating Cash Account',
								market_value: decimal(25000),
								value_base: decimal(25000)
							}
						]
					}
				});
			})
	);

	it.effect(
		'bulk CSV statement import rejects bad rows atomically, upserts existing positions by ticker and derives totals',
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

				// 1. Positive loan row is refused atomically without writing anything
				const badCsv = [
					'instrument,symbol,asset_class,currency,quantity,avg_cost,unit_price,market_value',
					'Bad Facility,,loan,USD,1,,,500'
				].join('\n');
				const badUpload = yield* owner.upload('holding.$import.statement', {
					name: 'bad-statement.csv',
					mime: 'text/csv',
					bytes: new TextEncoder().encode(badCsv)
				});
				if (badUpload.kind !== 'committed')
					return yield* Effect.die(new Error('bad upload failed'));
				const badSync = yield* owner.sync_control('holding', 'statement', {
					mode: 'import',
					file: badUpload.output.id
				});
				if (badSync.kind !== 'committed') return yield* Effect.die(new Error('bad sync failed'));
				yield* t.run_due();
				const [badRun] = yield* t.db.rows(Schema.Struct({ output: FileImportOutput }), {
					text: 'SELECT output FROM sys_run WHERE id = $1',
					params: [badSync.output.id]
				});
				expect(badRun?.output.applied).toBe(false);
				expect(badRun?.output.findings[0]?.field).toBe('market_value');

				// 2. Valid CSV upserts seeded ACME UW (matching by ticker) and creates new MSFT with auto-derived totals
				const goodCsv = [
					'instrument,symbol,asset_class,currency,quantity,avg_cost,unit_price,fx_rate',
					'Acme Robotics,ACME UW,equity,USD,150,100,130,',
					'Microsoft Corp,MSFT,equity,USD,50,380,420,1.3',
					'Global Bond Index Fund,,,USD,600,,,'
				].join('\n');
				const goodUpload = yield* owner.upload('holding.$import.statement', {
					name: 'statement.csv',
					mime: 'text/csv',
					bytes: new TextEncoder().encode(goodCsv)
				});
				if (goodUpload.kind !== 'committed')
					return yield* Effect.die(new Error('good upload failed'));
				const goodSync = yield* owner.sync_control('holding', 'statement', {
					mode: 'import',
					file: goodUpload.output.id
				});
				expect(goodSync.kind).toBe('committed');
				yield* t.run_due();

				const acmeRows = yield* t.db.rows(
					Schema.Struct({
						instrument: Schema.String,
						quantity: Schema.String,
						cost_value: Schema.NullOr(Schema.String),
						market_value: Schema.String,
						value_base: Schema.String,
						unrealised_pl: Schema.NullOr(Schema.String)
					}),
					{
						text: `SELECT instrument, quantity::text, cost_value::text, market_value::text, value_base::text, unrealised_pl::text FROM holding WHERE symbol = 'ACME UW'`,
						params: []
					}
				);
				expect(acmeRows).toHaveLength(1);
				expect(acmeRows[0]).toMatchObject({
					instrument: 'Acme Robotics Inc',
					quantity: decimal(150),
					cost_value: decimal(15000),
					market_value: decimal(19500),
					value_base: decimal(19500),
					unrealised_pl: decimal(4500)
				});

				expect(
					yield* owner.query({
						holding: { where: { symbol: { eq: 'MSFT' } }, limit: 1 }
					})
				).toMatchObject({
					holding: {
						rows: [
							{
								instrument: 'Microsoft Corp',
								cost_value: decimal(19000),
								market_value: decimal(21000),
								value_base: decimal(27300),
								unrealised_pl: decimal(2000)
							}
						]
					}
				});

				// an empty cell leaves what the line holds
				expect(
					yield* owner.query({
						holding: { where: { instrument: { eq: 'Global Bond Index Fund' } }, limit: 1 }
					})
				).toMatchObject({
					holding: {
						rows: [
							{
								asset_class: 'fund',
								quantity: decimal(600),
								market_value: decimal(5100),
								value_base: decimal(5100)
							}
						]
					}
				});

				// 3. Export statement succeeds cleanly
				const exported = yield* owner.sync_control('holding', 'statement', {
					mode: 'export',
					to: 'csv'
				});
				expect(exported.kind).toBe('committed');
				expect((yield* t.run_due()).failed).toEqual([]);
			})
	);
});

it.layer(
	TestWorkspace.layer({
		root,
		now: '2026-11-01T23:00:00.000Z',
		ports,
		fakes: { ai: { cassette: { default: [lines, lead, lines, lead] } } }
	})
)('the daily agent', (it) => {
	it.effect(
		'files the report with every claim cited, drops an uncited call and files the day’s P&L',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const owner = yield* t.as(t.member(['portfolio_manage']));
				t.clock.set('2026-11-02T00:01:00.000Z');
				const { failed } = yield* t.run_due();
				expect(failed).toEqual([]);

				expect(yield* owner.query({ report: { limit: 10 } })).toMatchObject({
					report: {
						rows: [
							{
								for_date: '2026-11-02',
								net_assets: decimal(18100),
								liabilities: decimal(2000),
								headline: `Acme won a large order, per ${ACME_LINK}.`,
								summary: '- Markets: net assets USD 18,100.00\n- ACME UW: Acme wins a large order',
								markets: [],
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
									/** Every position is filed; the bond's uncited call is dropped, its figures stay. */
									{
										instrument: 'Global Bond Index Fund',
										value: decimal(5100),
										pnl: decimal(100)
									}
								],
								sources: expect.arrayContaining([
									expect.objectContaining({ publisher: 'news.example', url: ACME_NEWS })
								])
							}
						]
					}
				});
				expect(
					yield* owner.query({ holding: { where: { symbol: { eq: 'ACME UW' } } } })
				).toMatchObject({
					holding: {
						rows: [
							{
								research_summary: expect.stringContaining(`per ${ACME_LINK}`),
								pnl_history: [{ date: '2026-11-02', pnl: decimal(2000) }]
							}
						]
					}
				});
			})
	);

	it.effect('a second run on the day rewrites that day’s report and P&L entry', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const owner = yield* t.as(t.member(['portfolio_manage']));
			const started = yield* owner.run('portfolio_agent', {}, JobResult);
			expect(started.kind).toBe('committed');
			const { failed } = yield* t.run_due();
			expect(failed).toEqual([]);

			const reports = yield* owner.query({ report: { fields: ['for_date'], limit: 10 } });
			expect(reports).toMatchObject({ report: { rows: [{ for_date: '2026-11-02' }] } });
			expect(
				yield* owner.query({
					holding: { where: { symbol: { eq: 'ACME UW' } }, fields: ['pnl_history'] }
				})
			).toMatchObject({ holding: { rows: [{ pnl_history: [{ date: '2026-11-02' }] }] } });
		})
	);

	it.effect('a viewer downloads a report: the record view its subscribers are sent, printed', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const viewer = yield* t.as(t.member(['portfolio_read']));
			const id = yield* t.db.value(id_of('report'), { text: 'SELECT id FROM report', params: [] });
			const started = yield* viewer.run('report_pdf', { report: [id] }, JobResult);
			if (started.kind !== 'committed') return yield* Effect.die(new Error(started.kind));
			expect((yield* t.run_due()).failed).toEqual([]);
			expect(rendered.at(-1)).toContain(`?record=report/${id}&print`);
			expect(
				yield* t.db.value(Schema.Unknown, {
					text: 'SELECT output FROM sys_run WHERE id = $1',
					params: [started.output.id]
				})
			).toMatchObject({
				files: [{ name: 'portfolio-report-2026-11-02.pdf', mime: 'application/pdf' }]
			});
		})
	);

	it.effect('a viewer may not start the agent', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const viewer = yield* t.as(t.member(['portfolio_read']));
			const refused = yield* Effect.flip(viewer.run('portfolio_agent', {}, JobResult));
			expect(refused).toBeInstanceOf(ActRefused);
		})
	);
});

/** A WhatsApp provider that pairs on `{ key }`, as a real one writes its credential and connected status. */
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

const settled = (answer: { readonly kind: string }) =>
	answer.kind === 'committed' ? Effect.void : Effect.die(new Error(answer.kind));
it.layer(TestWorkspace.layer({ root, now: '2026-11-02T12:00:00.000Z', ports }))(
	'subscribers with no envoy deployed',
	(it) => {
		it.effect('get the report in their app inbox only', () =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const owner = yield* t.as(t.member(['portfolio_manage']));
				const reader = t.member(['portfolio_read'], { phone: '+65 9000 0001' });
				const client = yield* t.as(reader);
				yield* settled(yield* client.act({ 'report_subscription.create': [{}] }));
				yield* owner.run('portfolio_agent', {}, JobResult);
				expect((yield* t.run_due()).failed).toEqual([]);
				expect(
					yield* t.db.rows(Schema.Struct({ member: Schema.String, title: Schema.String }), {
						text: 'SELECT member, title FROM sys_notification WHERE member = $1',
						params: [reader.id]
					})
				).toEqual([{ member: reader.id, title: 'Portfolio report · 2026-11-02' }]);
			})
		);
	}
);

it.layer(
	TestWorkspace.layer({
		root,
		now: '2026-11-02T12:00:00.000Z',
		ports,
		providers: [whatsapp],
		fakes: { ai: { cassette: { default: [lines, lead] } } }
	})
)('the report in another currency, sent on WhatsApp', (it) => {
	it.effect(
		'values the book in SGD and sends its record view as a PDF to each subscriber through the envoy’s account',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const owner = yield* t.as(t.member(['portfolio_manage']));
				const admin = yield* t.as(t.admin);
				const client = yield* t.as(
					t.member(['portfolio_read'], { phone: '+65 9000 0001', external: true })
				);
				yield* settled(yield* client.act({ 'report_subscription.create': [{}] }));
				yield* settled(
					yield* admin.act({
						'sys_envoy.create': [{ name: 'Reports desk', policies: ['portfolio_read'] }]
					})
				);
				const [envoy] = yield* t.db.rows(Schema.Struct({ id: id_of('sys_envoy') }), {
					text: `SELECT id FROM sys_envoy`,
					params: []
				});
				if (envoy === undefined) return yield* Effect.die(new Error('no envoy'));
				yield* settled(
					yield* admin.act({
						'sys_integration.create': [{ integration: 'whatsapp', name: 'Reports' }]
					})
				);
				const [account] = yield* t.db.rows(Schema.Struct({ id: id_of('sys_integration') }), {
					text: `SELECT id FROM sys_integration WHERE name = 'Reports'`,
					params: []
				});
				if (account === undefined) return yield* Effect.die(new Error('no account'));
				yield* settled(
					yield* admin.act({
						'sys_envoy_channel.create': [{ envoy: envoy.id, integration: account.id }]
					})
				);
				yield* t.integrations.pair(account.id, { key: 'k1' });
				yield* settled(
					yield* owner.act({ 'portfolio_settings.create': [{ base_currency: 'SGD' }] })
				);

				yield* owner.run('portfolio_agent', {}, JobResult);
				expect((yield* t.run_due()).failed).toEqual([]);
				expect(yield* owner.query({ report: { limit: 1 } })).toMatchObject({
					report: {
						rows: [
							{
								base_currency: 'SGD',
								summary: expect.stringContaining('net assets SGD')
							}
						]
					}
				});

				const [filed] = yield* t.db.rows(Schema.Struct({ id: Schema.String }), {
					text: `SELECT id FROM report`,
					params: []
				});
				if (filed === undefined) return yield* Effect.die(new Error('no report'));
				expect(rendered).toContainEqual(
					expect.stringContaining(`?record=report/${filed.id}&print`)
				);

				yield* t.syncs.deliver();
				const pdf = [expect.objectContaining({ mime: 'application/pdf' })];
				expect(t.fakes.links.sent).toEqual([
					expect.objectContaining({
						instance: account.id,
						message: expect.objectContaining({
							to: '6590000001@s.whatsapp.net',
							text: expect.stringContaining('Acme won a large order, per news.example.'),
							attachments: pdf
						})
					})
				]);
				yield* t.event(account.id, {
					kind: 'delivery',
					provider_id: `${account.id}:1`,
					report: { kind: 'delivered', at: t.clock.now(), provider: 'fake' }
				});
				expect(
					yield* t.db.rows(Schema.Struct({ status: Schema.NullOr(Schema.String) }), {
						text: 'SELECT status FROM sys_message WHERE integration = $1',
						params: [account.id]
					})
				).toContainEqual({ status: 'delivered' });
			})
	);
});

it.layer(
	TestWorkspace.layer({
		root,
		now: '2026-11-02T12:00:00.000Z',
		ports,
		providers: [whatsapp]
	})
)('delivery channel selection and pairing guards', (it) => {
	it.effect(
		'skips unpaired envoy channels and requires an explicit report_channel when multiple connected channels exist',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const owner = yield* t.as(t.member(['portfolio_manage']));
				const admin = yield* t.as(t.admin);
				const client = yield* t.as(
					t.member(['portfolio_read'], { phone: '+65 9000 0002', external: true })
				);
				yield* settled(yield* client.act({ 'report_subscription.create': [{}] }));
				yield* settled(
					yield* admin.act({
						'sys_envoy.create': [
							{ name: 'Desk A', policies: ['portfolio_read'] },
							{ name: 'Desk B', policies: ['portfolio_read'] }
						]
					})
				);
				const envoys = yield* t.db.rows(
					Schema.Struct({ id: id_of('sys_envoy'), name: Schema.String }),
					{
						text: `SELECT id, name FROM sys_envoy ORDER BY name`,
						params: []
					}
				);
				const [deskA, deskB] = envoys;
				if (deskA === undefined || deskB === undefined)
					return yield* Effect.die(new Error('missing envoys'));
				yield* settled(
					yield* admin.act({
						'sys_integration.create': [
							{ integration: 'whatsapp', name: 'WA A' },
							{ integration: 'whatsapp', name: 'WA B' }
						]
					})
				);
				const accounts = yield* t.db.rows(
					Schema.Struct({ id: id_of('sys_integration'), name: Schema.String }),
					{ text: `SELECT id, name FROM sys_integration ORDER BY name`, params: [] }
				);
				const [waA, waB] = accounts;
				if (waA === undefined || waB === undefined)
					return yield* Effect.die(new Error('missing accounts'));
				yield* settled(
					yield* admin.act({
						'sys_envoy_channel.create': [
							{ envoy: deskA.id, integration: waA.id },
							{ envoy: deskB.id, integration: waB.id }
						]
					})
				);

				// 1. Neither channel is paired yet → inbox only, no queued outbound messages, and structured warnings recorded.
				yield* settled(
					yield* owner.act({
						'portfolio_settings.create': [
							{
								base_currency: 'USD',
								benchmarks: [{ name: 'S&P 500', symbol: '^GSPC' }]
							}
						]
					})
				);
				yield* owner.run('portfolio_agent', {}, JobResult);
				expect((yield* t.run_due()).failed).toEqual([]);
				yield* t.syncs.deliver();
				expect(t.fakes.links.sent).toEqual([]);
				const [firstReport] = yield* t.db.rows(
					Schema.Struct({
						warnings: Schema.NullOr(
							Schema.Array(
								Schema.Struct({
									category: Schema.String,
									subject: Schema.String,
									message: Schema.String
								})
							)
						)
					}),
					{
						text: `SELECT warnings FROM report WHERE for_date = '2026-11-02'`,
						params: []
					}
				);
				const warningCategories = (firstReport?.warnings ?? []).map((w) => w.category);
				expect(warningCategories).toEqual(
					expect.arrayContaining(['fx', 'quote', 'benchmark', 'delivery'])
				);

				// 2. Pair BOTH channels → ambiguous without report_channel → inbox only, no duplicate sends.
				yield* t.integrations.pair(waA.id, { key: 'a1' });
				yield* t.integrations.pair(waB.id, { key: 'b1' });
				t.clock.set('2026-11-03T12:00:00.000Z');
				yield* owner.run('portfolio_agent', {}, JobResult);
				expect((yield* t.run_due()).failed).toEqual([]);
				expect(
					yield* owner.query({
						report: { where: { for_date: { eq: '2026-11-03' } }, fields: ['for_date'], limit: 1 }
					})
				).toMatchObject({ report: { rows: [{ for_date: '2026-11-03' }] } });
				yield* t.syncs.deliver();
				expect(t.fakes.links.sent).toEqual([]);

				// 3. Pick WA B explicitly in portfolio_settings.report_channel → sends ONLY via WA B.
				const [existingSettings] = yield* t.db.rows(
					Schema.Struct({ id: id_of('portfolio_settings'), revision: Schema.Int }),
					{
						text: `SELECT id, revision FROM portfolio_settings LIMIT 1`,
						params: []
					}
				);
				if (existingSettings === undefined) return yield* Effect.die(new Error('missing settings'));
				yield* settled(
					yield* owner.act({
						'portfolio_settings.update': [
							{ target: existingSettings, set: { report_channel: waB.id } }
						]
					})
				);
				t.clock.set('2026-11-04T12:00:00.000Z');
				yield* owner.run('portfolio_agent', {}, JobResult);
				expect((yield* t.run_due()).failed).toEqual([]);
				yield* t.syncs.deliver();
				expect(t.fakes.links.sent).toHaveLength(1);
				expect(t.fakes.links.sent[0]).toMatchObject({
					instance: waB.id,
					message: expect.objectContaining({ to: '6590000002@s.whatsapp.net' })
				});
			})
	);
});

it.layer(TestWorkspace.layer({ root, now: '2026-11-02T12:00:00.000Z', ports }))(
	'a book past the lines a run reads',
	(it) => {
		it.effect('refuses the run rather than leave its smallest lines out of the totals', () =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const owner = yield* t.as(t.member(['portfolio_manage']));
				// the seeded book's four lines and 200 deposits: past the 200 lines a run reads
				yield* settled(
					yield* owner.act({
						'holding.create': Array.from(
							{ length: 200 },
							(_, index) =>
								({
									instrument: `Deposit ${index + 1}`,
									asset_class: 'cash',
									currency: 'USD',
									value_base: '1'
								}) as const
						)
					})
				);
				yield* owner.run('portfolio_agent', {}, JobResult);
				expect((yield* t.run_due()).failed).toMatchObject([{ automation: 'portfolio_agent' }]);
				expect(yield* owner.query({ report: { fields: ['for_date'], limit: 1 } })).toMatchObject({
					report: { rows: [] }
				});
				expect(
					yield* owner.query({
						holding: { where: { symbol: { eq: 'ACME UW' } }, fields: ['research_at'] }
					})
				).toMatchObject({ holding: { rows: [{ research_at: null }] } });
			})
		);
	}
);
