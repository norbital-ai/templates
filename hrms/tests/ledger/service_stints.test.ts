// Service runs from the current unbroken employment, or from every stint at the employer, rehires included, where the
// contract's `cumulative_service` says so. A stint continues another only where that one records a transfer to it: no
// date decides it, so a rehire the day after an exit starts a new employment.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import {
	entitlementOf,
	type LeavePerson,
	type LeaveRow
} from '../../src/data/model/employee_profile/employee_balance/service/entitlement.ts';
import { idOf, objectValue } from '../../src/lib/reads.ts';
import { startsOf } from '../../src/data/model/employee_profile/service/person.ts';
import {
	RESIGNED,
	accountsIn,
	lawAt,
	pack,
	ruleFixture,
	storedQuery,
	syncAll,
	uuid,
	workspace
} from '../kit.ts';

const annual = (code: string): LeaveRow => {
	// the law as its last seeded change leaves it
	const row = lawAt(
		code,
		String(ruleFixture(code).jurisdiction_change.at(-1)?.effective_from)
	).rows.leave_catalog.find((item) => item.code === 'ANNUAL_LEAVE');
	assert.ok(row !== undefined);
	return { code: 'ANNUAL_LEAVE', lookup: objectValue(row.lookup) };
};
const joiner = (started: string): LeavePerson => ({
	started,
	partTime: false,
	gender: null,
	maritalStatus: null,
	terms: { statutory_work_category: 'GENERAL' },
	employment: {
		engagement: 'EMPLOYEE',
		service_started_on: started,
		effective_range: { from: started, to: null },
		terms: { statutory_work_category: 'GENERAL' }
	}
});

describe('service runs from the current stint, or every stint', () => {
	const stint = (
		id: string,
		entity: string,
		from: string,
		to: string | null,
		ending: object | null = null
	) => ({
		id,
		employee_id: 'person',
		entity_id: entity,
		effective_range: { from, to },
		ending
	});
	const lineage = new Map([
		['my-1', 'MY'],
		['my-2', 'MY'],
		['sg-1', 'SG']
	]);
	const first = stint('a', 'my-1', '2017-08-03', '2025-06-29', RESIGNED);
	const rehired = stint('b', 'my-1', '2025-07-04', '2026-01-31', { kind: 'transfer', to: 'c' });
	const promoted = stint('c', 'my-2', '2026-02-01', null);
	const chain = [first, rehired, promoted];
	/** The starts of a stint whose terms count every stint, or only the unbroken ones. */
	const starts = (
		held: Parameters<typeof startsOf>[0],
		stints: Parameters<typeof startsOf>[1],
		cumulative_service: boolean
	) => startsOf({ ...held, terms: { cumulative_service } }, stints, lineage);
	const served = (
		held: Parameters<typeof startsOf>[0],
		stints: Parameters<typeof startsOf>[1] = chain,
		cumulative = true
	) => starts(held, stints, cumulative).service_started_on;

	it('a rehire takes back the service before the gap only where every stint counts', () => {
		assert.equal(served(promoted), '2017-08-07');
		assert.equal(served(rehired), '2017-08-07');
		assert.equal(served(first), '2017-08-03');
		// off, the statutory continuous service: the rehire starts it again
		assert.equal(served(promoted, chain, false), '2025-07-04');
		assert.equal(served(rehired, chain, false), '2025-07-04');
		assert.equal(served(first, chain, false), '2017-08-03');
	});

	it('another jurisdiction, a stint that is gone and a later credit do not move it; an earlier credit does', () => {
		const abroad = { ...first, entity_id: 'sg-1' };
		assert.equal(served(promoted, [abroad, rehired, promoted]), '2025-07-04');
		assert.equal(served(promoted, [rehired, promoted]), '2025-07-04');
		assert.equal(served({ ...promoted, service_started_on: '2025-07-04' }), '2017-08-07');
		assert.equal(served({ ...promoted, service_started_on: '2015-01-01' }), '2015-01-01');
		assert.equal(
			served({ ...promoted, service_started_on: '2015-01-01' }, chain, false),
			'2015-01-01'
		);
	});

	it('the employment start is the current unbroken stint, whatever the flag or a credit', () => {
		assert.deepEqual(starts(promoted, chain, true), {
			service_started_on: '2017-08-07',
			employment_started_on: '2025-07-04',
			previous: { ended_on: '2025-06-29', paid_out: true }
		});
		assert.deepEqual(starts({ ...promoted, service_started_on: '2015-01-01' }, chain, false), {
			service_started_on: '2015-01-01',
			employment_started_on: '2025-07-04',
			previous: { ended_on: '2025-06-29', paid_out: true }
		});
		assert.equal(starts(first, chain, true).employment_started_on, '2017-08-03');
	});

	it('a stint from the day after another continues it only where that one was transferred to it', () => {
		// the same days, the earlier stint ended in an exit: hired again the next day is a new employment
		const left = [first, { ...rehired, ending: RESIGNED }, promoted];
		assert.deepEqual(starts(promoted, left, false), {
			service_started_on: '2026-02-01',
			employment_started_on: '2026-02-01',
			previous: { ended_on: '2026-01-31', paid_out: true }
		});
		// where every stint counts, the days served before it still do
		assert.deepEqual(starts(promoted, left, true), {
			service_started_on: '2017-08-07',
			employment_started_on: '2026-02-01',
			previous: { ended_on: '2026-01-31', paid_out: true }
		});
		// a transfer to another stint, or of another person, continues nothing here
		for (const other of [
			{ ...rehired, ending: { kind: 'transfer', to: 'z' } },
			{ ...rehired, employee_id: 'another' }
		])
			assert.equal(
				starts(promoted, [first, other, promoted], false).employment_started_on,
				'2026-02-01'
			);
	});

	/** What the fixture's own row grants a service year that opens on `opens`, for service counted from `started`. */
	const owed = (started: string, opens: string) =>
		entitlementOf(annual('MY').lookup, joiner(started), opens);
	const EVERY = owed('2017-08-07', '2026-08-07');
	const REHIRE = owed('2025-07-04', '2026-07-04');
	it('the fixture row grants the two service lengths different days', () => {
		assert.ok(EVERY !== null && REHIRE !== null && EVERY > REHIRE && REHIRE > 0);
	});

	/** The person on two stints: the first to `last`, ended as `ending` says, the second from 2025-07-04. */
	const rehire = (
		cumulative: boolean,
		last = '2025-06-29',
		ending: Readonly<Record<string, string | boolean>> = RESIGNED
	) => {
		const base = pack(
			'MY',
			'Asia/Kuala_Lumpur',
			{ rate: { amount: 3120, unit: 'MONTHLY' }, statutory_work_category: 'GENERAL' },
			{},
			[],
			[]
		);
		// each stint records its own start, and holds the rows of its own first day: no credit reaches back past the gap
		const employment = (base.employment ?? []).flatMap((held) => [
			{
				...held,
				id: uuid(60),
				service_started_on: '2017-08-03',
				effective_range: { from: '2017-08-03', to: last },
				ending
			},
			{
				...held,
				service_started_on: '2025-07-04',
				effective_range: { from: '2025-07-04', to: null }
			}
		]);
		const dated = (model: 'contract_terms' | 'statutory_parameters', id: string) =>
			(base[model] ?? []).flatMap((row) => [
				{ ...row, id, employment_id: uuid(60), effective_from: '2017-08-03' },
				{ ...row, effective_from: '2025-07-04' }
			]);
		return workspace({
			seed: {
				...base,
				employment,
				contract_terms: dated('contract_terms', uuid(61)).map((row) => ({
					...row,
					cumulative_service: cumulative
				})),
				statutory_parameters: dated('statutory_parameters', uuid(62))
			},
			now: '2026-11-06T02:00:00.000Z'
		});
	};

	it.live('sync anchors and bands the leave on every stint where the contract counts them', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* syncAll(t);
			const leave = (yield* accountsIn(t)).leave?.['ANNUAL_LEAVE'];
			assert.equal(leave?.['MY.S.2026-08-07']?.entitled, EVERY);
		}).pipe(Effect.provide(rehire(true)))
	);

	it.live('turning it off syncs the person again: the rehire opens its own service year', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* syncAll(t);
			const { contract_terms } = yield* storedQuery(t, {
				contract_terms: { where: { employment_id: { eq: idOf('employment', uuid(6)) } }, limit: 1 }
			});
			const [terms] = contract_terms.rows;
			assert.ok(terms !== undefined);
			const hr = yield* t.as(t.member(['hr_controller']));
			yield* hr.act({
				'contract_terms.update': [{ target: terms, set: { cumulative_service: false } }]
			});
			yield* t.run_due();
			const leave = (yield* accountsIn(t)).leave?.['ANNUAL_LEAVE'];
			assert.equal(leave?.['MY.S.2026-07-04']?.entitled, REHIRE);
		}).pipe(Effect.provide(rehire(true)))
	);

	it.live('without it, only the rehire counts', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* syncAll(t);
			const leave = (yield* accountsIn(t)).leave?.['ANNUAL_LEAVE'];
			assert.equal(leave?.['MY.S.2026-08-07'], undefined);
			assert.equal(leave?.['MY.S.2026-07-04']?.entitled, REHIRE);
		}).pipe(Effect.provide(rehire(false)))
	);

	// no day between the two stints: what the first records decides, never the dates
	it.live('a transfer to the next stint keeps the service unbroken', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* syncAll(t);
			const leave = (yield* accountsIn(t)).leave?.['ANNUAL_LEAVE'];
			assert.equal(leave?.['MY.S.2026-07-04'], undefined);
			assert.equal(leave?.['MY.S.2026-08-03']?.entitled, owed('2017-08-03', '2026-08-03'));
		}).pipe(Effect.provide(rehire(false, '2025-07-03', { kind: 'transfer', to: uuid(6) })))
	);

	it.live('an exit, and the person hired again the next day: service starts anew', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* syncAll(t);
			const leave = (yield* accountsIn(t)).leave?.['ANNUAL_LEAVE'];
			assert.equal(leave?.['MY.S.2026-08-03'], undefined);
			assert.equal(leave?.['MY.S.2026-07-04']?.entitled, REHIRE);
		}).pipe(Effect.provide(rehire(false, '2025-07-03')))
	);
});
