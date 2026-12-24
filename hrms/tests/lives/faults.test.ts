import assert from 'node:assert/strict';
import { it } from 'vitest';
import { ALWAYS } from '../../src/lib/dated.ts';
import type { JsonObject } from '../../src/lib/foundation.ts';
import { RECOVERY } from '../../src/data/model/payroll_run/service/payslip_breakdown.ts';
import type { CalculatedPayslip } from '../../src/data/model/payroll_run/service/run_loader.ts';
import { live } from './life.ts';
import { hasLeft, real, type Payroll } from './world.ts';

// Each payroll here is the real one with one thing wrong. The random lives must notice every one of them: a fault they
// miss is a fault that could be in the real one.

/** What the company's runs, or the people's records, look like to it. */
const reading =
	(
		change: (run: JsonObject, name: string, rows: readonly JsonObject[]) => readonly JsonObject[]
	): Payroll =>
	(companies, records, run) => {
		const seen = (held: Readonly<Record<string, readonly JsonObject[]>>) =>
			Object.fromEntries(
				Object.entries(held).map(([name, rows]) => [name, [...change(run, name, rows)]])
			);
		return real({ ...companies, data: seen(companies.data) }, seen(records), run);
	};
type Line = CalculatedPayslip['breakdown']['lines'][number];
/** A payslip without some of its lines, and its pay without them. */
const leavingOut =
	(out: (line: Line, slip: CalculatedPayslip) => boolean): Payroll =>
	(companies, records, run) =>
		real(companies, records, run).map((slip) => {
			const lines = slip.breakdown.lines.filter((line) => !out(line, slip));
			const net = lines
				.filter((line) => line.party === 'EMPLOYEE' && line.code !== RECOVERY)
				.reduce((sum, line) => sum + (line.direction === 'DEDUCT' ? -1 : 1) * line.amount, 0);
			const recovery = slip.breakdown.lines.filter((line) => line.code === RECOVERY);
			return recovery.length > 0
				? slip
				: {
						...slip,
						net_pay: Math.max(0, Math.round(net * 100) / 100),
						breakdown: { ...slip.breakdown, lines }
					};
		});
const monthsBefore = (period: string, months: number) => {
	const at = new Date(`${period}-01T00:00:00Z`);
	at.setUTCMonth(at.getUTCMonth() - months);
	return at.toISOString().slice(0, 7);
};
const latest = (rows: readonly JsonObject[]) =>
	rows
		.filter((row) => row.state === 'CLOSED')
		.toSorted((a, b) => Number(b.run_number) - Number(a.run_number))[0];

const FAULTS: Readonly<Record<string, Payroll>> = {
	'a closed month is never looked at again': leavingOut(
		(line, slip) => line.period !== undefined && line.period !== slip.period
	),
	'only the last month is corrected': leavingOut(
		(line, slip) => line.period !== undefined && line.period < monthsBefore(slip.period, 1)
	),
	'pay is corrected, the contributions on it are not': leavingOut(
		(line) => line.period !== undefined && line.source === 'statutory_contribution_catalog'
	),
	'the charge on what was handed over is never corrected': leavingOut(
		(line) => line.period !== undefined && line.code.startsWith('HANDED_OVER')
	),
	'someone who left is never put right': (companies, records, run) =>
		real(companies, records, run).filter(
			(slip) => !hasLeft({ rows: records }, run, slip.employee_id)
		),
	'what a correction paid is forgotten': reading((_run, name, rows) =>
		name === 'payslip'
			? rows.map((row) => {
					const breakdown = row.breakdown;
					if (typeof breakdown !== 'object' || breakdown === null || !('lines' in breakdown))
						return row;
					const { lines } = breakdown;
					return Array.isArray(lines)
						? {
								...row,
								breakdown: {
									...breakdown,
									lines: lines.filter((line) => !JSON.stringify(line).includes('"period"'))
								}
							}
						: row;
				})
			: rows
	),
	'what cannot be taken back is dropped': (companies, records, run) =>
		real(companies, records, run).map((slip) => ({
			...slip,
			breakdown: {
				...slip.breakdown,
				lines: slip.breakdown.lines.filter(
					(line) => line.code !== RECOVERY || line.period !== undefined
				)
			}
		})),
	'two runs close without knowing of each other': (companies, records, run) => {
		const last = latest(companies.data.payroll_run ?? []);
		return real(
			companies,
			{
				...records,
				payslip: (records.payslip ?? []).filter((row) => row.payroll_run_id !== last?.id)
			},
			run
		);
	},
	'a draft already counts as paid': reading((run, name, rows) =>
		name === 'payroll_run'
			? rows.map((row) => (row.id === run.id ? row : { ...row, state: 'CLOSED', run_number: 9999 }))
			: rows
	),
	'months older than a year are forgotten': reading((run, name, rows) =>
		name === 'payroll_run'
			? rows.filter((row) => String(row.period) >= monthsBefore(String(run.period), 12))
			: rows
	),
	'what a run paid is never priced again': reading((run, name, rows) =>
		name === 'adhoc_catalog_entry'
			? rows.filter((row) => row.payroll_run_id === null || row.payroll_run_id === run.id)
			: rows
	),
	'other pay groups are forgotten': reading((run, name, rows) =>
		name === 'payroll_run' ? rows.filter((row) => row.pay_group_id === run.pay_group_id) : rows
	),
	'every pay group is taken to attend the days of the run’s own': reading((run, name, rows) => {
		if (name !== 'pay_group') return rows;
		const own = rows.find((row) => row.id === run.pay_group_id);
		return rows.map((row) => ({ ...row, payment_schedule: own?.payment_schedule ?? null }));
	}),
	'someone who left is put right by the group that paid them last, or by nobody': (
		companies,
		records,
		run
	) => {
		const runs = new Map((companies.data.payroll_run ?? []).map((row) => [row.id ?? null, row]));
		const groupOf = new Map(
			(records.payslip ?? [])
				.flatMap((slip) => {
					const by = runs.get(slip.payroll_run_id ?? null);
					return by?.state === 'CLOSED' && by.entity_id === run.entity_id ? [{ slip, by }] : [];
				})
				.toSorted((a, b) => Number(a.by.run_number) - Number(b.by.run_number))
				.map(({ slip, by }) => [slip.employee_id, by.pay_group_id] as const)
		);
		return real(companies, records, run).filter(
			(slip) =>
				run.kind === 'OFF_CYCLE' ||
				slip.breakdown.checkpoints.length > 0 ||
				groupOf.get(slip.employee_id) === run.pay_group_id
		);
	},
	'the family is read with no date': reading((_run, name, rows) =>
		name === 'dependant'
			? rows.map((row) => ({ ...row, effective_range: { from: ALWAYS, to: null } }))
			: rows
	),
	'a clock is read in another zone than the company’s': reading((_run, name, rows) =>
		name === 'entity' ? rows.map((row) => ({ ...row, time_zone: 'UTC' })) : rows
	),
	'the day terms were signed is not read': reading((_run, name, rows) =>
		name === 'contract_terms' ? rows.map((row) => ({ ...row, signed_on: null })) : rows
	)
};

const first = Number(process.env.HR_SEED ?? Math.floor(Math.random() * 1e9));
it.each(Object.entries(FAULTS))('notices when %s', (name, payroll) => {
	for (let n = 0; n < 200; n++)
		if (live(first + n, payroll, n % 4 !== 3).fault !== undefined) return;
	assert.fail(`HR_SEED=${first}: 200 lives did not notice that ${name}`);
});
