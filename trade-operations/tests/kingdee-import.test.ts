import { PlainDate } from '@norbital-ai/fuselage';
import { importedOrderKey } from '../src/integration/kingdee/order-identity.js';
import { Effect, Schema } from 'effect';
import { expect, layer } from '@effect/vitest';
import { randomUUID } from 'node:crypto';
import { FacilityFailure } from '@norbital-ai/fuselage/errors';
import { committed } from './kit.js';
import { Ledger, kingdeeDraft, kingdeeSale, ledger } from './kingdee-fixture.js';
import { sameDecimal } from './test-runtime.js';

/** The next read of Kingdee's order window drops, as a connection would mid-discovery. */
let interruptWindow = false;
const interruptible = ledger({
	source: (fixture) => (op) => {
		if (
			interruptWindow &&
			op.op === 'call' &&
			String(op.arguments.stmt).includes('kingdee-order-window')
		) {
			interruptWindow = false;
			return Effect.fail(
				new FacilityFailure({
					kind: 'upstream',
					message: 'Connection interrupted during source discovery'
				})
			);
		}
		return fixture.request(op);
	}
});

/** A different native SO, created in Kingdee with its own UUID, not submitted by a local order. */
const sourceSale = Effect.fnUntraced(function* () {
	const { t, fixture } = yield* Ledger;
	const as = yield* t.as(t.admin);
	const original = yield* kingdeeSale(t, fixture);
	const known = new Set(fixture.submissions.keys());
	yield* t.deliver();
	const submitted = [...fixture.submissions].find(([correlation]) => !known.has(correlation))?.[1];
	const header = fixture.tables.SEOrder?.find((row) => row.fid === submitted?.remote);
	const line = fixture.tables.SEOrderEntry?.find((row) => row.fid === submitted?.remote);
	if (!submitted || !header || !line) throw new Error('Fixture SO required');
	// its own bill number and reference beside every other test's on this ledger
	const uuid = randomUUID(),
		fid = `99${submitted.remote}`,
		reference = `KINGDEE-CREATED-${fid}`;
	fixture.tables.SEOrder?.push({
		...header,
		__key: fid.padStart(20, '0'),
		fid,
		uuid,
		reference,
		employee_id: '701',
		checker: '701',
		checked_on: '2026-10-10'
	});
	for (const entry of ['1', '2'])
		fixture.tables.SEOrderEntry?.push({
			...line,
			__key: `${fid}${entry}`.padStart(20, '0'),
			detail_id: `${fid}${entry}`,
			fid,
			entry_id: entry
		});
	fixture.submissions.set(uuid, { ...submitted, remote: fid, hash: 'native-created' });
	// the first order read brings a Kingdee-created SO in as a draft, the second confirms it, then its lines arrive
	const pull = Effect.gen(function* () {
		yield* t.deliver();
		yield* t.pull('orders');
		yield* t.pull('orders');
		yield* t.pull('order_lines');
	});
	const read = () =>
		as.query({
			orders: { where: { kingdee: { contains: { reference } } }, lines: {} }
		});
	return {
		t,
		as,
		fixture,
		original,
		uuid,
		fid,
		pull,
		read,
		interrupt: () => {
			interruptWindow = true;
		}
	};
});

// One workspace and one scripted Kingdee: each test imports its own Kingdee-created SO. The test that reads the
// workspace's import health runs first; the one that leaves a commission rule and the one whose SO vanishes run last.
layer(interruptible, { excludeTestServices: true })('a Kingdee-created SO', (it) => {
	it.effect('a Kingdee-created SO missing its settlement waits instead of failing the read', () =>
		Effect.gen(function* () {
			const { t } = yield* Ledger;
			const as = yield* t.as(t.admin);
			const orders = (yield* as.query({ orders: {} })).orders.rows.length;
			const s = yield* sourceSale();
			s.fixture.tables.SEOrder = (s.fixture.tables.SEOrder ?? []).map((row) =>
				row.fid === s.fid ? { ...row, settlement: null } : row
			);
			yield* s.t.deliver();
			yield* s.t.pull('orders');
			expect((yield* s.read()).orders.rows).toHaveLength(0);
			const [sync] = yield* s.t.db.rows(Schema.Struct({ health: Schema.String }), {
				text: "SELECT health::text AS health FROM sys_sync WHERE sync='orders.sync.kingdee'",
				params: []
			});
			expect(sync?.health).toContain(
				`Kingdee settlement is incomplete; import waits: 1 order (${s.uuid}).`
			);
			// the SO this ledger wrote reads on regardless
			yield* s.pull;
			expect((yield* s.read()).orders.rows).toHaveLength(0);
			expect((yield* s.as.query({ orders: {} })).orders.rows).toHaveLength(orders + 1);
		})
	);

	it.effect(
		'imports a native multi-line SO once, then both directions retain its original UUID',
		() =>
			Effect.gen(function* () {
				const s = yield* sourceSale();
				yield* s.pull;
				let orders = (yield* s.read()).orders.rows;
				expect(orders).toHaveLength(1);
				const order = orders[0];
				if (!order) throw new Error('Imported SO required');
				expect(order).toMatchObject({ linked: true, kingdee: { fid: s.fid, status: 'issued' } });
				expect(order.lines.map((line) => line.source_entry_id).sort()).toEqual(['1', '2']);
				yield* s.pull;
				expect((yield* s.read()).orders.rows[0]?.id).toBe(order.id);
				expect((yield* s.t.deliver()).delivered).toBe(0);
				const line = order.lines[0];
				if (!line) throw new Error('Imported line required');
				committed(
					'order_lines',
					yield* s.as.act({
						'order_lines.update': [
							{ target: yield* s.t.at('order_lines', line.id), set: { quantity: '12' } }
						]
					})
				);
				yield* s.t.deliver();
				expect(s.fixture.tables.SEOrder?.filter((row) => row.uuid === s.uuid)).toHaveLength(1);
				expect(s.fixture.tables.SEOrder?.find((row) => row.uuid === s.uuid)?.version).toBe('001');
				yield* s.pull;
				expect(
					sameDecimal(
						(yield* s.read()).orders.rows[0]?.lines.find((row) => row.id === line.id)?.quantity,
						'12'
					)
				).toBe(true);
				s.fixture.tables.SEOrderEntry = (s.fixture.tables.SEOrderEntry ?? []).map((row) =>
					row.fid === s.fid && row.entry_id === line.source_entry_id
						? {
								...row,
								quantity: '14',
								net_amount: '28',
								tax_amount: '3.64',
								gross_amount: '31.64'
							}
						: row
				);
				yield* s.pull;
				expect(
					sameDecimal(
						(yield* s.read()).orders.rows[0]?.lines.find((row) => row.id === line.id)?.quantity,
						'14'
					)
				).toBe(true);
				expect((yield* s.t.deliver()).delivered).toBe(0);
			})
	);

	it.effect(
		'an SO whose salesperson has no profile here waits, then goes to the default one once set',
		() =>
			Effect.gen(function* () {
				const s = yield* sourceSale();
				s.fixture.tables.SEOrder = (s.fixture.tables.SEOrder ?? []).map((row) =>
					row.fid === s.fid ? { ...row, employee_id: '799' } : row
				);
				yield* s.pull;
				expect((yield* s.read()).orders.rows).toHaveLength(0);
				const [connection] = (yield* s.as.query({ sys_integration: { limit: 1 } })).sys_integration
					.rows;
				if (!connection) throw new Error('Kingdee connection required');
				// the next test's sale sets the ledger's configuration back
				yield* s.as.act({
					'sys_integration.update': [
						{
							target: { id: connection.id },
							set: { configuration: { ...s.fixture.configuration(), defaultEmployeeId: '701' } }
						}
					]
				});
				yield* s.pull;
				const [own] = (yield* s.as.query({ orders: { where: { id: { eq: s.original.order } } } }))
					.orders.rows;
				expect((yield* s.read()).orders.rows).toMatchObject([{ linked: true, owner: own?.owner }]);
			})
	);

	it.effect(
		'an imported SO line waits for its item to be synchronized, then arrives without duplicates',
		() =>
			Effect.gen(function* () {
				const s = yield* sourceSale();
				s.fixture.tables.SEOrderEntry = (s.fixture.tables.SEOrderEntry ?? []).map((row) =>
					row.fid === s.fid && row.entry_id === '2' ? { ...row, item_id: '999999' } : row
				);
				yield* s.pull;
				expect(
					(yield* s.read()).orders.rows.map((row) => row.lines.map((line) => line.source_entry_id))
				).toEqual([['1']]);
				s.fixture.tables.SEOrderEntry = (s.fixture.tables.SEOrderEntry ?? []).map((row) =>
					row.fid === s.fid ? { ...row, item_id: '301' } : row
				);
				yield* s.pull;
				yield* s.pull;
				expect((yield* s.read()).orders.rows.map((row) => row.lines.length)).toEqual([2]);
			})
	);

	it.effect(
		'resumes a staged draft after interruption before confirmation, adding the missing native line once',
		() =>
			Effect.gen(function* () {
				const s = yield* sourceSale();
				const staged = yield* kingdeeDraft(s.t, s.fixture);
				const cfg = s.fixture.configuration();
				yield* s.t.db.write({
					text: 'UPDATE orders SET source_order_key = $2, write_target = $3::jsonb WHERE id = $1',
					params: [
						staged.order,
						importedOrderKey(cfg.writeAccount, '0', s.uuid),
						JSON.stringify({ account: cfg.writeAccount, branch: '0' })
					]
				});
				yield* s.t.db.write({
					text: "UPDATE order_lines SET source_entry_id = '1', line_key = 'kingdee:1' WHERE id = $1",
					params: [staged.line]
				});
				yield* s.pull;
				yield* s.pull;
				expect((yield* s.read()).orders.rows).toMatchObject([{ id: staged.order, linked: true }]);
				expect(
					(yield* s.read()).orders.rows[0]?.lines.map((line) => line.source_entry_id).sort()
				).toEqual(['1', '2']);
			})
	);

	it.effect('an imported Kingdee SO keeps the commission rule in force on its order date', () =>
		Effect.gen(function* () {
			const s = yield* sourceSale();
			const rule = committed(
				'commission_rules',
				yield* s.as.act({
					'commission_rules.create': [
						{
							currency: 'CNY',
							effective_on: PlainDate.make('2026-01-01'),
							basis_unit: 't',
							fixed_rate: '10',
							spread_pct: '20'
						}
					]
				})
			);
			yield* s.pull;
			expect((yield* s.read()).orders.rows[0]).toMatchObject({
				linked: true,
				commission: { rule_id: rule, currency: 'CNY', fixed_rate: '10' }
			});
		})
	);

	it.effect(
		'a source interruption commits no import and recovery imports one complete family',
		() =>
			Effect.gen(function* () {
				const s = yield* sourceSale();
				s.interrupt();
				yield* Effect.exit(s.t.pull('orders'));
				expect((yield* s.read()).orders.rows).toHaveLength(0);
				yield* s.pull;
				expect((yield* s.read()).orders.rows.map((row) => row.lines.length)).toEqual([2]);
				const order = (yield* s.read()).orders.rows[0];
				const line = order?.lines[0];
				if (!order || !line) throw new Error('Imported order required');
				// A disappearing imported SO must never be re-created by the outbound writer.
				s.fixture.tables.SEOrder = (s.fixture.tables.SEOrder ?? []).filter(
					(row) => row.fid !== s.fid
				);
				committed(
					'order_lines',
					yield* s.as.act({
						'order_lines.update': [
							{ target: yield* s.t.at('order_lines', line.id), set: { quantity: '15' } }
						]
					})
				);
				yield* s.t.deliver();
				expect(s.fixture.tables.SEOrder?.some((row) => row.uuid === s.uuid)).toBe(false);
			})
	);
});
