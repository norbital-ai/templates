import { automation } from '@norbital-ai/fuselage';
import { Effect, Hash } from 'effect';
import { stableJson } from '../lib/foundation.js';
import { idOf, queryRows } from '../lib/reads.js';

/**
 * Cleans up deferred `pay_amendment` rows and `OPEN` leaver `recovery:` obligations left behind by a deleted unpaid
 * draft `payroll_run`. Re-checks live runs so a re-created run's rows are never touched.
 */
export default automation({
	description: 'automations.payroll_run_cleanup.description',
	input: {
		runs: {
			kind: 'object',
			many: true,
			fields: {
				id: { kind: 'text' },
				entity_id: { kind: 'ref', to: 'entity' },
				pay_group_id: { kind: 'ref', to: 'pay_group' },
				period: { kind: 'text' },
				kind: { kind: 'enum', values: ['ON_CYCLE', 'OFF_CYCLE'] }
			}
		}
	},
	policies: ['payroll_execution'],
	// a row changed since it was read is a conflict: the run reads again and decides on what stands
	retry: { attempts: 3, backoff: '10s' },
	run: function* ({ runs }, ctx) {
		if (runs.length === 0) return;
		const groupIds = [...new Set(runs.map((run) => run.pay_group_id))];
		const entityIds = [...new Set(runs.map((run) => run.entity_id))];
		const periods = [...new Set(runs.map((run) => run.period))];
		const { payroll_run, pay_amendment, obligation } = yield* ctx.query({
			payroll_run: {
				where: {
					pay_group_id: { in: groupIds },
					kind: { eq: 'ON_CYCLE' },
					period: { in: periods }
				},
				fields: ['pay_group_id', 'period'],
				limit: 10000
			},
			pay_amendment: {
				where: {
					pay_group_id: { in: groupIds },
					period: { in: periods },
					payroll_run_id: { is_null: true }
				},
				fields: ['id', 'revision', 'pay_group_id', 'period'],
				limit: 10000
			},
			obligation: {
				where: {
					entity_id: { in: entityIds },
					state: { eq: 'OPEN' },
					occurrence_key: { like: 'recovery:%' }
				},
				fields: ['id', 'revision', 'entity_id', 'employment_id', 'occurrence_key'],
				limit: 10000
			}
		});
		const activeOnCycle = new Set(
			payroll_run.rows.map((row) => `${row.pay_group_id}/${row.period}`)
		);
		const deletedOnCycleKeys = new Set(
			runs
				.filter(
					(run) =>
						run.kind === 'ON_CYCLE' && !activeOnCycle.has(`${run.pay_group_id}/${run.period}`)
				)
				.map((run) => `${run.pay_group_id}/${run.period}`)
		);
		const deletedOnCycleEntityPeriods = new Set(
			runs
				.filter(
					(run) =>
						run.kind === 'ON_CYCLE' && !activeOnCycle.has(`${run.pay_group_id}/${run.period}`)
				)
				.map((run) => `${run.entity_id}/${run.period}`)
		);
		const deletedOffCycleIds = new Set(
			runs.filter((run) => run.kind === 'OFF_CYCLE').map((run) => run.id)
		);
		const orphanAmendments = pay_amendment.rows.filter((row) =>
			deletedOnCycleKeys.has(`${row.pay_group_id}/${row.period}`)
		);
		// For ON_CYCLE recovery tasks (`recovery:<employment>:<period>`), verify the employment's own pay group has no active run
		const candidateObligations = obligation.rows.filter((row) => {
			if (row.occurrence_key.startsWith('recovery:RUN:'))
				return runs.some((run) => row.occurrence_key === 'recovery:RUN:' + run.id);
			const [, , period, sourceRunId] = row.occurrence_key.split(':');
			if (sourceRunId !== undefined) return deletedOffCycleIds.has(sourceRunId);
			return period !== undefined && deletedOnCycleEntityPeriods.has(`${row.entity_id}/${period}`);
		});
		let orphanObligations = candidateObligations;
		const onCycleObligations = candidateObligations.filter(
			(row) => row.occurrence_key.split(':').length === 3
		);
		if (onCycleObligations.length > 0) {
			const empIds = [
				...new Set(
					onCycleObligations.flatMap((row) =>
						row.employment_id == null ? [] : [idOf('employment', row.employment_id)]
					)
				)
			];
			const { payslip } = yield* queryRows(ctx.query, {
				payslip: {
					where: {
						employment_id: { in: empIds },
						period: { in: periods },
						payroll_run_id: { is: { kind: { eq: 'ON_CYCLE' } } }
					},
					fields: ['employment_id', 'period'],
					limit: 10000
				}
			});
			const stillHasOnCycle = new Set(
				payslip.map((slip) => `${String(slip.employment_id)}/${String(slip.period)}`)
			);
			orphanObligations = candidateObligations.filter((row) => {
				const [, employmentId, period, sourceRunId] = row.occurrence_key.split(':');
				if (sourceRunId !== undefined) return true;
				return !stillHasOnCycle.has(`${employmentId}/${period}`);
			});
		}
		if (orphanAmendments.length === 0 && orphanObligations.length === 0) return;
		const acts = {
			...(orphanAmendments.length === 0
				? {}
				: { 'pay_amendment.delete': orphanAmendments.map((target) => ({ target })) }),
			...(orphanObligations.length === 0
				? {}
				: { 'obligation.delete': orphanObligations.map((target) => ({ target })) })
		};
		// a retried run answers a delete it already committed from that commit; one read again after a conflict is new
		yield* ctx
			.act(acts, { key: `${ctx.trigger.id}:${Hash.string(stableJson(acts))}` })
			.pipe(
				Effect.catchTag('ActRefused', (error) =>
					error.code === 'not_found' ? Effect.void : Effect.fail(error)
				)
			);
	}
});
