// The year's tax figures are the server's: worked out from the closed runs' saved payslips when the year's filing task
// is raised, stored on it, the same for every reader, and following the records from then on, whatever the task's
// state: what was filed is the archive, and a year that changes after it is offered as a revision. The neutral test law
// with one made-up form: this proves the mechanism, no statute.
import assert from 'node:assert/strict';
import { it } from '@effect/vitest';
import { PlainDate } from '@norbital-ai/fuselage';
import { JobResult, TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import { figuresOf, laidOut } from '../../src/data/model/obligation/service/annual.ts';
import { boxTotal } from '../../src/data/model/obligation/service/tax_return.ts';
import type { PayslipBreakdown } from '../../src/data/model/payroll_run/service/payslip_breakdown.ts';
import { idOf } from '../../src/lib/reads.ts';
import { cents, overtimeKeyed, pay, rosteredNeutral, signed, slip } from '../pay_kit.ts';
import {
	ENTITY,
	lawWith,
	query,
	refusal,
	storedQuery,
	uuid,
	withSecond,
	withSister,
	workspace
} from '../kit.ts';

const WAGES = ['employment', 'roster_entry', 'overtime_catalog', 'allowance_catalog'];
const seed = lawWith(rosteredNeutral(['2026-12', '2027-01', '2027-02']), {
	registered_effect: {
		YEAR_FORM: {
			name: 'Year form',
			description: 'A year-end task.',
			source_collection: 'payroll_run',
			events: ['update'],
			target_collection: 'obligation',
			target_action: 'create',
			lookup: {
				form: 'Year form',
				year_of: 'PERIOD',
				boxes: { wages: WAGES, taken: ['statutory_contribution_catalog'] }
			},
			reads: {},
			condition:
				"return ctx.entry.state === 'CLOSED' && ctx.entry.salary_coverage.to.endsWith('-12-31');",
			effects:
				"return [{entity_id:ctx.entry.entity_id,title:ctx.lookup.form,due_on:'2027-01-31',occurrence_key:ctx.lookup.form+':'+ctx.entry.id}];"
		}
	}
});
const NOW = '2027-01-13T01:00:00.000Z';
const UNREGISTERED = 'Check the employer tax registration.';

/** The 2026 filing task as stored, with the year the server worked out on it. */
const taskOf = (t: Kit) =>
	storedQuery(t, {
		obligation: { where: { occurrence_key: { like: 'ANNUAL:2026:%' } }, limit: 10 }
	}).pipe(
		Effect.map(({ obligation }) => {
			const [task] = obligation.rows;
			const figures = figuresOf(task?.tax_figures);
			assert.equal(obligation.rows.length, 1);
			assert.ok(task && figures);
			return { task, figures, wages: boxTotal(figures.tax.people[0]?.items ?? [], 'wages') };
		})
	);
/** What a payslip's lines pay the person in wages: the form's one box of them. */
const wages = (lines: PayslipBreakdown['lines']) =>
	cents(
		lines
			.filter((line) => line.party === 'EMPLOYEE' && WAGES.includes(line.source))
			.reduce((all, line) => all + signed(line), 0)
	);

it.live(
	'the server works a year out when its task is raised, and every reader reads the same',
	() =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* pay(t, '2026-12');
			const { task, figures, wages: paid } = yield* taskOf(t);
			assert.deepEqual(
				[figures.tax.year, figures.filing, figures.tax.closing, figures.tax.slips],
				['2026', { kind: 'own' }, true, 1]
			);
			assert.match(figures.fingerprint, /^[a-f0-9]{64}$/);
			assert.deepEqual(
				figures.tax.people.map((person) => [person.number, person.origin]),
				[['W1', ENTITY]]
			);
			assert.ok(paid > 0);
			assert.equal(paid, wages((yield* slip(t, '2026-12')).breakdown.lines));

			// whoever may read the task reads the one stored year; an employee reads none, and nobody keys it
			const hr = yield* t.as(t.member(['hr_manager'], { id: uuid(99) }));
			const l1 = yield* t.as(t.member(['manager'], { id: uuid(89) }));
			const me = yield* t.as(t.member(['employee'], { id: uuid(3) }));
			const read = {
				obligation: { where: { id: { eq: task.id } }, fields: ['tax_figures'], limit: 1 }
			} as const;
			for (const reader of [hr, l1])
				assert.deepEqual(
					figuresOf((yield* query(t, reader, read)).obligation.rows[0]?.tax_figures),
					figures
				);
			yield* Effect.flip(me.query(read));
			yield* refusal(
				hr.act({
					'obligation.update': [
						{ target: task, set: { tax_figures: { ...figures, problems: [] } } }
					]
				})
			);

			// what HR gives beside payroll is stored on the task, and the year is worked out again on it
			assert.ok(figures.problems.includes(UNREGISTERED));
			yield* hr.act({
				'obligation.update': [{ target: task, set: { tax_inputs: { company: { id: 'E-1' } } } }]
			});
			yield* t.run_due();
			const given = yield* taskOf(t);
			assert.ok(!given.figures.problems.includes(UNREGISTERED));
			assert.notEqual(given.figures.fingerprint, figures.fingerprint);

			// an open task follows what the forms print of a person: their record is corrected, and its line is gone
			assert.equal(given.figures.problems.length, 1);
			const [profile] = (yield* storedQuery(t, { employee_profile: { limit: 1 } })).employee_profile
				.rows;
			assert.ok(profile);
			yield* hr.act({
				'employee_profile.update': [{ target: profile, set: { identity_number: 'T-1' } }]
			});
			yield* t.run_due();
			const corrected = yield* taskOf(t);
			assert.deepEqual(corrected.figures.problems, []);
			assert.equal(corrected.figures.tax.people[0]?.profile.identity_number, 'T-1');

			// asked for again with nothing changed, nothing is written
			yield* hr.run('tax_figures', { task: task.id }, JobResult);
			yield* t.run_due();
			assert.equal((yield* taskOf(t)).task.revision, corrected.task.revision);
		}).pipe(Effect.provide(workspace({ seed, now: NOW })))
);

it.live(
	'a run closed later reaches its year, open or fulfilled, and a changed year is filed as a revision',
	() =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* pay(t, '2026-12');
			const first = yield* taskOf(t);

			// overtime found after December is closed, keyed on its own day: January's run pays it, tagged December
			yield* overtimeKeyed(t, '2026-12-10');
			yield* pay(t, '2027-01');
			const carried = (period: string) =>
				slip(t, period).pipe(
					Effect.map(({ breakdown }) =>
						wages(breakdown.lines.filter((line) => line.period === '2026-12'))
					)
				);
			const more = yield* carried('2027-01');
			assert.ok(more > 0);
			const open = yield* taskOf(t);
			assert.equal(open.wages, cents(first.wages + more));
			assert.notEqual(open.figures.fingerprint, first.figures.fingerprint);
			// the year still holds one payslip of its own: January's is a later year's, and only its December lines count
			assert.equal(open.figures.tax.slips, 1);

			// HR files the year as it stands, records the receipt and completes the task
			const hr = yield* t.as(t.member(['hr_manager'], { id: uuid(99) }));
			const archive = yield* hr.upload('tax_filing.archive', {
				name: 'sample.zip',
				mime: 'application/zip',
				bytes: new Uint8Array([80, 75, 3, 4])
			});
			assert.ok(archive.kind === 'committed');
			const version = (number: number, fingerprint: string) =>
				hr.act({
					'tax_filing.create': [
						{
							entity_id: ENTITY,
							obligation_id: open.task.id,
							year: '2026',
							version: number,
							fingerprint,
							archive: archive.output
						}
					]
				});
			// an archive names the year its task stores, and no other
			yield* refusal(version(1, first.figures.fingerprint));
			yield* version(1, open.figures.fingerprint);
			const [filing] = (yield* storedQuery(t, { tax_filing: { limit: 1 } })).tax_filing.rows;
			assert.ok(filing);
			const proof = yield* hr.upload('tax_filing.receipt', {
				name: 'receipt.pdf',
				mime: 'application/pdf',
				bytes: new TextEncoder().encode('%PDF-1.7')
			});
			assert.ok(proof.kind === 'committed');
			yield* hr.act({
				'tax_filing.update': [
					{
						target: filing,
						set: {
							receipt: proof.output,
							reference: 'R-1',
							filed_on: PlainDate.unsafe('2027-01-11')
						}
					}
				]
			});
			yield* hr.act({
				'obligation.update': [{ target: open.task, set: { state: 'FULFILLED' } }]
			});

			// December corrected once more and paid by February's run: the fulfilled task's year follows it. It no longer
			// matches what was filed, which is what the page reads to offer a revision, and the revision is archived
			yield* overtimeKeyed(t, '2026-12-11');
			yield* pay(t, '2027-02');
			const again = yield* carried('2027-02');
			assert.ok(again > 0);
			const filed = yield* taskOf(t);
			assert.deepEqual([filed.task.state, filed.wages], ['FULFILLED', cents(open.wages + again)]);
			assert.notEqual(filed.figures.fingerprint, filing.fingerprint);
			yield* version(2, filed.figures.fingerprint);
			// nothing else of a fulfilled task changes
			yield* refusal(
				hr.act({ 'obligation.update': [{ target: filed.task, set: { due_on: null } }] })
			);
		}).pipe(Effect.provide(workspace({ seed, now: NOW })))
);

it.live('the form of a year’s wages holds no month the person was paid a fee', () => {
	const months = rosteredNeutral(['2026-11', '2026-12']);
	/** On one engagement until December, and on the other from it. */
	const turned = (before: string, after: string) => ({
		...lawWith(months, seed.jurisdiction_change?.[0]?.law ?? {}),
		contract_terms: (months.contract_terms ?? []).flatMap((row) => [
			{ ...row, engagement: before },
			{
				id: uuid(7100),
				employment_id: row.employment_id,
				effective_from: '2026-12-01',
				engagement: after
			}
		])
	});
	const formOf = (before: string, after: string) =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* pay(t, '2026-11');
			yield* pay(t, '2026-12');
			const { figures, wages: paid } = yield* taskOf(t);
			const month = (period: string) =>
				slip(t, period).pipe(Effect.map(({ breakdown }) => wages(breakdown.lines)));
			return {
				paid,
				engaged: figures.tax.people[0]?.employment.engagement,
				fee: yield* month(before === 'CONSULTANT' ? '2026-11' : '2026-12'),
				wage: yield* month(before === 'CONSULTANT' ? '2026-12' : '2026-11')
			};
		}).pipe(Effect.provide(workspace({ seed: turned(before, after), now: NOW })));
	return Effect.gen(function* () {
		for (const [before, after] of [
			['CONSULTANT', 'EMPLOYEE'],
			['EMPLOYEE', 'CONSULTANT']
		] as const) {
			const { paid, engaged, fee, wage } = yield* formOf(before, after);
			assert.ok(fee > 0 && wage > 0);
			assert.deepEqual([paid, engaged], [wage, 'EMPLOYEE']);
		}
	});
});

const SISTER = idOf('entity', uuid(900));
/** The pack's company and a sister that keeps its pay to itself, one person each, each naming the other to file with. */
const paired = (() => {
	const two = withSecond(withSister(seed), true);
	const second = uuid(906);
	return {
		...two,
		entity: (two.entity ?? []).map((row) =>
			row.id === SISTER ? { ...row, confidential: true } : row
		),
		entity_change: (two.entity_change ?? []).map((row) => ({
			...row,
			statutory_parameters: { annual_filing_partner: row.entity_id === SISTER ? 'E1' : 'E2' }
		})),
		employment: (two.employment ?? []).map((row) =>
			row.id === second ? { ...row, entity_id: SISTER } : row
		),
		contract_terms: (two.contract_terms ?? []).map((row) =>
			row.employment_id === second ? { ...row, pay_group_id: uuid(908) } : row
		),
		shift_definition: (two.shift_definition ?? []).flatMap((row, index) => [
			row,
			{ ...row, id: uuid(7000 + index), entity_id: SISTER }
		]),
		roster_entry: (two.roster_entry ?? []).map((row) =>
			row.employment_id === second ? { ...row, shift_definition_id: uuid(7000) } : row
		)
	};
})();

it.live(
	'two companies that file as one employer each keep their own people on their own task',
	() =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* pay(t, '2026-12');
			yield* pay(t, '2026-12', uuid(908), SISTER);
			const read = {
				obligation: {
					where: { occurrence_key: { like: 'ANNUAL:2026:%' } },
					fields: ['entity_id', 'revision', 'tax_figures', 'tax_inputs'],
					limit: 10
				}
			} as const;
			const manager = yield* t.as(t.member(['hr_manager'], { id: uuid(99) }));
			const yearsOf = (reader: typeof manager) =>
				query(t, reader, read).pipe(
					Effect.map(({ obligation }) => {
						const year = (entity: string) => {
							const task = obligation.rows.find((row) => row.entity_id === entity);
							const figures = figuresOf(task?.tax_figures);
							return task === undefined || figures === null ? null : { task, figures };
						};
						return { main: year(ENTITY), sister: year(SISTER) };
					})
				);
			const { main, sister } = yield* yearsOf(manager);
			assert.ok(main && sister);
			assert.deepEqual(
				[main.figures.filing, main.figures.tax.people.map((person) => person.number)],
				[{ kind: 'main', partner: SISTER }, ['W1']]
			);
			assert.deepEqual(
				[sister.figures.filing, sister.figures.tax.people.map((person) => person.number)],
				[{ kind: 'secondary' }, ['W2']]
			);

			// who may read both lays the two stored years side by side; who may not read the sister reads the main
			// company's own people, and no package can be made of them
			assert.deepEqual(
				laidOut(main.figures, {}, sister.task).review.tax.people.map((person) => person.number),
				['W1', 'W2']
			);
			const outside = yield* yearsOf(yield* t.as(t.member(['hr_controller'], { id: uuid(98) })));
			assert.equal(outside.sister, null);
			assert.deepEqual(outside.main?.figures, main.figures);
			assert.equal(laidOut(main.figures, {}, null).by, 'unread');

			// the main company's fingerprint names the sister's year too: what changes there is reviewed again here
			yield* manager.act({
				'obligation.update': [
					{
						target: sister.task,
						set: { tax_inputs: { [uuid(904)]: { 'Tax registration': 'T-2' } } }
					}
				]
			});
			yield* t.run_due();
			const after = yield* yearsOf(manager);
			assert.ok(after.main && after.sister);
			assert.notEqual(after.sister.figures.fingerprint, sister.figures.fingerprint);
			assert.notEqual(after.main.figures.fingerprint, main.figures.fingerprint);
			assert.deepEqual(after.main.figures.tax.people, main.figures.tax.people);
		}).pipe(Effect.provide(workspace({ seed: paired, now: NOW })))
);
