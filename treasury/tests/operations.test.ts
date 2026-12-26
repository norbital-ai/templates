import { Effect, Exit, Schema } from 'effect';
import { PlainDate, id_of } from '@norbital-ai/fuselage';
import { ActRefused } from '@norbital-ai/fuselage/errors';
import { JobResult, TestWorkspace, expect, it, type Kit } from '@norbital-ai/fuselage-cli/test';
import { encodeNote } from '../src/lib/notes.js';

const Run = Schema.Struct({ state: Schema.String, error: Schema.NullOr(Schema.Json) });
const finished = Effect.fnUntraced(function* <E>(t: Kit, start: Effect.Effect<JobResult, E>) {
	const admitted = yield* start;
	if (admitted.kind !== 'committed') throw new Error(JSON.stringify(admitted));
	yield* t.run_due();
	const [run] = yield* t.db.rows(Run, {
		text: 'SELECT state, error FROM sys_run WHERE id = $1',
		params: [admitted.output.id]
	});
	if (run?.state !== 'succeeded')
		return yield* Effect.fail(new ActRefused({ code: 'run', message: JSON.stringify(run) }));
	return run;
});
const Line = Schema.Struct({
	id: Schema.String,
	revision: Schema.Number,
	status: Schema.String,
	discrepancy_note: Schema.NullOr(Schema.String),
	converted_from: Schema.NullOr(Schema.String),
	product: Schema.String,
	settled_by: Schema.NullOr(Schema.String),
	$approval: Schema.optionalKey(Schema.Struct({ request_id: Schema.String }))
});
const rows = <S extends Schema.Top>(row: S) => Schema.Struct({ rows: Schema.Array(row) });
const readLine = Effect.fnUntraced(function* (
	t: Kit,
	id: ReturnType<typeof id_of<'drawdown'>>['Type']
) {
	const admin = yield* t.as(t.admin);
	const page = yield* admin.query.drawdown({ name: 'row', where: { id: { eq: id } }, limit: 1 });
	return Schema.decodeUnknownSync(rows(Line))(page).rows[0];
});
const created = (records: readonly { readonly id: string }[], index = 0) => {
	const row = records[index];
	if (row === undefined) throw new Error('Expected a created row.');
	return row.id;
};

it.layer(
	TestWorkspace.layer({
		root: new URL('..', import.meta.url).pathname,
		seed: 'none',
		now: '2026-03-10T02:00:00.000Z'
	})
)('operations', (it) => {
	it.effect(
		'earmarks, allocates, refuses settling applied lines, and appends structured discrepancy notes through approval',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const treasury = yield* t.as(t.member(['treasury'], { teams: ['treasury'] }));
				const finance = yield* t.as(t.member(['finance']));
				const bank = created(
					(yield* treasury.create.bank([{ code: 'AAA', name: 'Bank A' }])).records
				);
				const facility = Schema.decodeUnknownSync(id_of('facility'))(
					created(
						(yield* treasury.create.facility([
							{
								bank: Schema.decodeUnknownSync(id_of('bank'))(bank),
								name: 'Bank A line',
								limit: '5000000.00',
								max_tenor_days: 150,
								interest_rounding: 'down_to_cent'
							}
						])).records
					)
				);
				const refused = yield* Effect.exit(
					finance.create.drawdown([{ status: 'active', amount: '1000.00' }])
				);
				expect(Exit.isFailure(refused)).toBe(true);
				const earmark = Schema.decodeUnknownSync(id_of('drawdown'))(
					created(
						(yield* finance.create.drawdown([
							{
								status: 'earmarked',
								amount: '100000.00',
								expected_draw_date: PlainDate.make('2026-03-12')
							}
						])).records
					)
				);
				yield* treasury.run(
					'drawdown_allocate',
					{ earmark: [earmark], facility, interest_rate_pct: '5' },
					Schema.Unknown
				);

				const settleApplied = yield* Effect.exit(
					finished(
						t,
						treasury.run(
							'drawdown_settle',
							{
								line: [earmark],
								settlement_date: PlainDate.make('2026-03-13'),
								principal: '100000.00',
								interest: '13.88'
							},
							JobResult
						)
					)
				);
				expect(Exit.isFailure(settleApplied)).toBe(true);

				yield* finished(
					t,
					treasury.run(
						'drawdown_record_advice',
						{
							line: [earmark],
							bank_reference: 'A-IF-0001',
							start_date: PlainDate.make('2026-03-12'),
							due_date: PlainDate.make('2026-03-13'),
							interest_rate_pct: '5.5',
							charges: [{ charge_type: 'commission', amount: '125.00' }]
						},
						JobResult
					)
				);
				const drawn = yield* readLine(t, earmark);
				if (drawn?.$approval === undefined)
					throw new Error('Expected Treasury approval for the drawdown advice.');
				yield* treasury.approvals.decide(drawn.$approval.request_id, { decision: 'approve' });
				expect(drawn).toMatchObject({ status: 'active' });

				yield* finished(
					t,
					treasury.run(
						'drawdown_settle',
						{
							line: [earmark],
							settlement_date: PlainDate.make('2026-03-13'),
							principal: '100000.00',
							interest: '16.00'
						},
						JobResult
					)
				);
				const settled = yield* readLine(t, earmark);
				expect(settled).toMatchObject({
					status: 'settled',
					discrepancy_note: [
						encodeNote('notes.advice_rate_differs', { advice: '5.5', agreed: '5' }),
						encodeNote('notes.advice_interest_differs', { charged: '16.00', expected: '15.27' })
					].join('\n')
				});
				if (settled?.$approval === undefined)
					throw new Error('Expected Treasury approval for the settlement.');
				yield* treasury.approvals.decide(settled.$approval.request_id, { decision: 'approve' });
				const sealed = yield* Effect.exit(
					treasury.update.drawdown([
						{
							target: { id: earmark, revision: settled.revision },
							set: { amount: '1.00' }
						}
					])
				);
				expect(Exit.isFailure(sealed)).toBe(true);
			})
	);

	it.effect('cancels an earmark and refuses cancelling an active line', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const finance = yield* t.as(t.member(['finance']));
			const treasury = yield* t.as(t.member(['treasury']));
			const earmark = Schema.decodeUnknownSync(id_of('drawdown'))(
				created(
					(yield* finance.create.drawdown([{ status: 'earmarked', amount: '5000.00' }])).records
				)
			);
			yield* finance.run('drawdown_cancel', { earmark: [earmark] }, Schema.Unknown);
			expect((yield* readLine(t, earmark))?.status).toBe('cancelled');

			const active = Schema.decodeUnknownSync(id_of('drawdown'))(
				created(
					(yield* treasury.create.drawdown([
						{ status: 'active', amount: '5000.00', bank_reference: 'ACT-CAN' }
					])).records
				)
			);
			expect(
				yield* Effect.flip(treasury.run('drawdown_cancel', { earmark: [active] }, Schema.Unknown))
			).toBeInstanceOf(ActRefused);
		})
	);

	it.effect(
		'earmarks POs in full or partial slices, honours lc_requested, and enforces payment days',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const treasury = yield* t.as(t.member(['treasury']));
				const purchasing = yield* t.as(t.member(['purchasing']));
				const finance = yield* t.as(t.member(['finance']));
				const supplier = Schema.decodeUnknownSync(id_of('business_partner'))(
					created((yield* treasury.create.business_partner([{ name: 'Supplier Pay' }])).records)
				);
				const order = (payment_date: PlainDate, lc_requested = false) => ({
					po_number: `PO-PAY-${payment_date}-${lc_requested ? 'LC' : 'IF'}`,
					po_date: PlainDate.make('2026-11-16'),
					supplier,
					payment_date,
					lc_requested,
					lines: [{ item: 'Grade A natural', quantity: '1000.000', amount: '1500.00' }]
				});
				expect(
					Exit.isFailure(
						yield* Effect.exit(
							purchasing.create.purchase_order([order(PlainDate.make('2026-11-25'))])
						)
					)
				).toBe(true);
				const po = Schema.decodeUnknownSync(id_of('purchase_order'))(
					created(
						(yield* purchasing.create.purchase_order([order(PlainDate.make('2026-11-24'), true)]))
							.records
					)
				);
				yield* finance.run('drawdown_earmark_po', { po, amount: '600.00' }, Schema.Unknown);
				yield* finance.run('drawdown_earmark_po', { po }, Schema.Unknown);
				const linked = yield* finance.query.po_financing({
					name: 'default',
					where: { purchase_order: { eq: po } },
					omit: ['purchase_order']
				});
				expect(linked).toMatchObject({
					rows: expect.arrayContaining([
						expect.objectContaining({
							drawdown: expect.objectContaining({
								status: 'earmarked',
								product: 'lc',
								amount: '600',
								currency: 'USD'
							})
						}),
						expect.objectContaining({
							drawdown: expect.objectContaining({
								status: 'earmarked',
								product: 'lc',
								amount: '900',
								currency: 'USD'
							})
						})
					])
				});
				expect(
					yield* Effect.flip(finance.run('drawdown_earmark_po', { po }, Schema.Unknown))
				).toBeInstanceOf(ActRefused);
				expect(
					Exit.isFailure(
						yield* Effect.exit(purchasing.run('drawdown_earmark_po', { po }, Schema.Unknown))
					)
				).toBe(true);
			})
	);

	it.effect(
		'closes bills by conversion or cash, refuses invalid products and non-Treasury callers',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const treasury = yield* t.as(t.member(['treasury']));
				const finance = yield* t.as(t.member(['finance']));
				const purchasing = yield* t.as(t.member(['purchasing']));
				const viewer = yield* t.as(t.member(['viewer']));
				const supplier = Schema.decodeUnknownSync(id_of('business_partner'))(
					created((yield* treasury.create.business_partner([{ name: 'Supplier One' }])).records)
				);
				const po = Schema.decodeUnknownSync(id_of('purchase_order'))(
					created(
						(yield* purchasing.create.purchase_order([
							{
								po_number: 'PO-1',
								po_date: PlainDate.make('2026-03-01'),
								supplier,
								lc_requested: true,
								lines: [{ item: 'Grade A', quantity: '1000', amount: '50000' }]
							}
						])).records
					)
				);
				const lc = Schema.decodeUnknownSync(id_of('drawdown'))(
					created(
						(yield* treasury.create.drawdown([
							{
								product: 'lc',
								status: 'active',
								bank_reference: 'LC-9',
								amount: '50000.00',
								supplier,
								due_date: PlainDate.make('2026-03-20')
							}
						])).records
					)
				);
				yield* treasury.create.po_financing([{ purchase_order: po, drawdown: lc }]);

				for (const caller of [finance, purchasing, viewer]) {
					expect(
						yield* Effect.flip(
							caller.run(
								'drawdown_close_bill',
								{ bill: [lc], date: PlainDate.make('2026-03-20'), settlement: { how: 'cash' } },
								Schema.Unknown
							)
						)
					).toBeInstanceOf(ActRefused);
				}

				expect(
					yield* Effect.flip(
						treasury.run(
							'drawdown_close_bill',
							{
								bill: [lc],
								date: PlainDate.make('2026-03-20'),
								settlement: {
									how: 'convert',
									new_product: 'card',
									due_date: PlainDate.make('2026-07-18')
								}
							},
							Schema.Unknown
						)
					)
				).toBeInstanceOf(ActRefused);

				yield* treasury.run(
					'drawdown_close_bill',
					{
						bill: [lc],
						date: PlainDate.make('2026-03-20'),
						settlement: {
							how: 'convert',
							new_product: 'if',
							new_reference: 'IF-77',
							due_date: PlainDate.make('2026-07-18'),
							interest_rate_pct: '5.5'
						}
					},
					Schema.Unknown
				);
				expect((yield* readLine(t, lc))?.status).toBe('settled');
				const converted = yield* treasury.query.drawdown({
					name: 'row',
					where: { converted_from: { eq: lc } }
				});
				expect(converted).toMatchObject({ rows: [{ status: 'active', product: 'if' }] });
				const links = yield* treasury.query.po_financing({
					name: 'row',
					where: { purchase_order: { eq: po } }
				});
				expect(links.rows.map((link) => link.drawdown).sort()).toEqual(
					[lc, ...converted.rows.map((line) => line.id)].sort()
				);

				const da = Schema.decodeUnknownSync(id_of('drawdown'))(
					created(
						(yield* treasury.create.drawdown([
							{
								product: 'da',
								status: 'active',
								bank_reference: 'DA-CASH',
								amount: '12000.00',
								due_date: PlainDate.make('2026-03-22')
							}
						])).records
					)
				);
				yield* treasury.run(
					'drawdown_close_bill',
					{ bill: [da], date: PlainDate.make('2026-03-22'), settlement: { how: 'cash' } },
					Schema.Unknown
				);
				expect(yield* readLine(t, da)).toMatchObject({ status: 'settled', settled_by: 'cash' });
			})
	);

	it.effect(
		'an imported historical report cannot be overwritten, reopened, or exported as lines',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				const treasury = yield* t.as(t.member(['treasury']));
				const saved = (yield* admin.create.month_end([
					{
						month: PlainDate.make('2026-01-01'),
						source: 'excel',
						is_locked: true,
						bank_borrowings: '100'
					}
				])).records[0];
				if (saved === undefined) throw new Error('Expected historical report.');
				expect(
					Exit.isFailure(
						yield* Effect.exit(
							admin.update.month_end([
								{
									target: {
										id: Schema.decodeUnknownSync(id_of('month_end'))(saved.id),
										revision: saved.revision
									},
									set: { is_locked: false }
								}
							])
						)
					)
				).toBe(true);
				expect(
					Exit.isFailure(
						yield* Effect.exit(
							treasury.run(
								'month_end_lock',
								{ month: PlainDate.make('2026-01-01') },
								Schema.Unknown
							)
						)
					)
				).toBe(true);
				expect(
					Exit.isFailure(
						yield* Effect.exit(
							treasury.run(
								'month_end_unlock',
								{ report: [Schema.decodeUnknownSync(id_of('month_end'))(saved.id)] },
								Schema.Unknown
							)
						)
					)
				).toBe(true);

				const started = yield* treasury.sync_control('month_end_line', 'sheet', {
					mode: 'export',
					to: 'csv',
					context: { month: PlainDate.make('2026-01-01') }
				});
				if (started.kind !== 'committed') throw new Error('Expected sync start.');
				const failed = yield* Effect.flip(t.run_due());
				expect(failed.runs.some((r) => r.id === started.output.id)).toBe(true);
			})
	);

	it.effect(
		'freezes limits, FX, fees and principal on lock, exports frozen CSV, and recalculates on reopen',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const treasury = yield* t.as(t.member(['treasury']));
				const admin = yield* t.as(t.admin);
				const bank = (yield* treasury.create.bank([{ code: 'LEDGER', name: 'Ledger bank' }]))
					.records[0];
				if (bank === undefined) throw new Error('Expected bank.');
				const facility = (yield* treasury.create.facility([
					{
						bank: Schema.decodeUnknownSync(id_of('bank'))(bank.id),
						name: 'Ledger facility',
						limit: '1000000'
					}
				])).records[0];
				if (facility === undefined) throw new Error('Expected facility.');
				const rate = (yield* treasury.create.fx_rate([
					{ currency: 'EUR', rate_date: PlainDate.make('2026-02-28'), usd_per_unit: '0.5' }
				])).records[0];
				if (rate === undefined) throw new Error('Expected FX rate.');
				const source = (yield* treasury.create.drawdown([
					{
						facility: Schema.decodeUnknownSync(id_of('facility'))(facility.id),
						bank_reference: 'LEDGER-1',
						currency: 'EUR',
						amount: '360000',
						fx_rate_to_usd: '0.5',
						start_date: PlainDate.make('2026-02-01'),
						due_date: PlainDate.make('2026-04-02'),
						interest_rate_pct: '10',
						rate_source: 'manual',
						charges: [{ charge_type: 'cable', stage: 'drawdown', amount: '20' }]
					}
				])).records[0];
				if (source === undefined) throw new Error('Expected financing.');
				expect(
					Exit.isFailure(
						yield* Effect.exit(
							admin.create.month_end([
								{
									month: PlainDate.make('2026-02-15'),
									is_locked: true,
									credit_line: '1',
									bank_borrowings: '1',
									lines: [{ bank_code: 'INVENTED', amount: '1' }]
								}
							])
						)
					)
				).toBe(true);

				yield* treasury.run(
					'month_end_lock',
					{ month: PlainDate.make('2026-02-01') },
					Schema.Unknown
				);
				const snapshot = () =>
					treasury.query.month_end({
						name: 'default',
						where: { month: { eq: '2026-02-01' } }
					});
				const frozen = yield* snapshot();
				expect(frozen).toMatchObject({
					rows: [
						{
							// this ledger's facility beside the desk's own of 5,000,000
							credit_line: '6000000',
							bank_borrowings: '180000',
							accrued_interest: '1400',
							lines: [{ amount: '360000', fx_rate_to_usd: '0.5', charges: '20' }]
						}
					]
				});
				const report = Schema.decodeUnknownSync(
					rows(
						Schema.Struct({
							id: id_of('month_end'),
							revision: Schema.Number,
							lines: Schema.Array(
								Schema.Struct({ id: id_of('month_end_line'), revision: Schema.Number })
							)
						})
					)
				)(frozen).rows[0];
				if (report === undefined || report.lines[0] === undefined)
					throw new Error('Expected ledger detail.');
				expect(
					Exit.isFailure(
						yield* Effect.exit(
							admin.update.month_end([{ target: report, set: { bank_borrowings: '1' } }])
						)
					)
				).toBe(true);
				expect(
					Exit.isFailure(
						yield* Effect.exit(
							admin.update.month_end([
								{
									target: report,
									set: { lines: { update: [{ target: report.lines[0], set: { amount: '1' } }] } }
								}
							])
						)
					)
				).toBe(true);

				yield* treasury.transaction([
					treasury.update.facility([
						{
							target: {
								id: Schema.decodeUnknownSync(id_of('facility'))(facility.id),
								revision: facility.revision
							},
							set: { limit: '2000000' }
						}
					]),
					treasury.update.fx_rate([
						{
							target: {
								id: Schema.decodeUnknownSync(id_of('fx_rate'))(rate.id),
								revision: rate.revision
							},
							set: { usd_per_unit: '0.75' }
						}
					]),
					treasury.update.drawdown([
						{
							target: {
								id: Schema.decodeUnknownSync(id_of('drawdown'))(source.id),
								revision: source.revision
							},
							set: {
								amount: '720000',
								charges: {
									create: [{ charge_type: 'processing', stage: 'drawdown', amount: '80' }]
								}
							}
						}
					])
				]);
				expect(yield* snapshot()).toEqual(frozen);

				const exported = Effect.fnUntraced(function* () {
					const started = yield* treasury.sync_control('month_end_line', 'sheet', {
						mode: 'export',
						to: 'csv',
						context: { month: PlainDate.make('2026-02-01') }
					});
					if (started.kind !== 'committed') throw new Error('Expected the CSV export.');
					yield* t.run_due();
					const { file } = yield* t.db.value(
						Schema.Struct({ file: Schema.Struct({ id: Schema.String }) }),
						{ text: 'SELECT output FROM sys_run WHERE id = $1', params: [started.output.id] }
					);
					const key = yield* t.db.value(Schema.String, {
						text: 'SELECT key FROM sys_file WHERE id = $1',
						params: [file.id]
					});
					const bytes = t.fakes.files.blobs.get(key);
					if (bytes === undefined) throw new Error('Expected the exported bytes.');
					const [header, ...csvRows] = new TextDecoder()
						.decode(bytes)
						.trim()
						.split(/\r?\n/)
						.map((line) => line.split(','));
					const row = csvRows.find(
						(line) => line[header?.indexOf('reference') ?? -1] === 'LEDGER-1'
					);
					if (header === undefined || row === undefined)
						throw new Error('Expected the report row.');
					return Object.fromEntries(header.map((name, i) => [name, row[i]]));
				});

				const frozenCsv = yield* exported();
				expect(Number(frozenCsv['amount'])).toBe(360000);
				expect(frozenCsv).toMatchObject({
					accrued_interest_usd: '1400',
					// the amount, 60 days at 10% and the charge of USD 20 in the drawdown's own currency
					total_payable: '366040',
					day_count_basis: 'actual_360'
				});

				yield* treasury.run('month_end_unlock', { report: [report.id] }, Schema.Unknown);
				const liveCsv = yield* exported();
				expect(Number(liveCsv['amount'])).toBe(720000);
				expect(liveCsv).toMatchObject({
					accrued_interest_usd: '4200',
					total_payable: '732133.33'
				});

				yield* treasury.run(
					'month_end_lock',
					{ month: PlainDate.make('2026-02-01') },
					Schema.Unknown
				);
				expect(yield* snapshot()).toMatchObject({
					rows: [
						{
							bank_borrowings: '540000',
							accrued_interest: '4200',
							lines: [{ amount: '720000', fx_rate_to_usd: '0.75', charges: '100' }]
						}
					]
				});
				expect(yield* exported()).toEqual(liveCsv);
			})
	);

	it.effect(
		'closing paginates past 500 source lines and replaces all snapshot pages on reclose',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const treasury = yield* t.as(t.member(['treasury']));
				const bank = (yield* treasury.create.bank([{ code: 'PAGES', name: 'Pagination bank' }]))
					.records[0];
				if (bank === undefined) throw new Error('Expected bank.');
				const facility = (yield* treasury.create.facility([
					{
						bank: Schema.decodeUnknownSync(id_of('bank'))(bank.id),
						name: 'Pagination facility',
						limit: '1000'
					}
				])).records[0];
				if (facility === undefined) throw new Error('Expected facility.');
				yield* treasury.create.drawdown(
					Array.from({ length: 501 }, () => ({
						facility: Schema.decodeUnknownSync(id_of('facility'))(facility.id),
						amount: '1',
						start_date: PlainDate.make('2026-06-01'),
						due_date: PlainDate.make('2026-08-02')
					}))
				);
				const report = () =>
					Effect.all(
						{
							month_end: treasury.query.month_end({
								name: 'row',
								where: { month: { eq: '2026-06-01' } }
							}),
							month_end_line: treasury.query.month_end_line({
								name: 'default',
								where: { month_end: { is: { month: { eq: '2026-06-01' } } } },
								aggregate: { count: true }
							})
						},
						{ concurrency: 'unbounded' }
					);
				yield* treasury.run(
					'month_end_lock',
					{ month: PlainDate.make('2026-06-01') },
					Schema.Unknown
				);
				const frozen = yield* report();
				const target = Schema.decodeUnknownSync(
					Schema.Struct({
						month_end: rows(
							Schema.Struct({ id: id_of('month_end'), bank_borrowings: Schema.String })
						),
						month_end_line: Schema.Struct({ count: Schema.Number })
					})
				)(frozen);
				expect(target.month_end_line.count).toBeGreaterThanOrEqual(501);
				const row = target.month_end.rows[0];
				if (row === undefined) throw new Error('Expected closed month.');
				const initialCount = target.month_end_line.count;
				const initialBorrowings = row.bank_borrowings;
				yield* treasury.run('month_end_unlock', { report: [row.id] }, Schema.Unknown);
				yield* treasury.run(
					'month_end_lock',
					{ month: PlainDate.make('2026-06-01') },
					Schema.Unknown
				);
				expect(yield* report()).toMatchObject({
					month_end: { rows: [{ bank_borrowings: initialBorrowings }] },
					month_end_line: { count: initialCount }
				});
			})
	);
});
