import { model } from '@norbital-ai/fuselage';
import { tap } from '../jurisdiction/service/registrations.js';

export default model('obligation', {
	description: 'models.obligation.description',
	record_label: 'record.title',
	fields: {
		entity_id: { kind: 'ref', to: 'entity', inverse: 'obligations' },
		employee_id: { kind: 'ref', to: 'employee_profile', optional: true },
		employment_id: { kind: 'ref', to: 'employment', optional: true },
		title: { kind: 'text' },
		due_on: { kind: 'date', optional: true },
		fulfilled_on: { kind: 'date', optional: true },
		occurrence_key: { kind: 'text' },
		evidence: {
			kind: 'file',
			accept: ['application/pdf', 'image/*'],
			max: '20MiB',
			optional: true
		},
		waiver_reason: { kind: 'text', optional: true },
		state: {
			kind: 'state',
			initial: 'OPEN',
			states: {
				OPEN: { to: ['FULFILLED', 'WAIVED'] },
				FULFILLED: { to: [] },
				// a waiver is taken back by reopening: the fact it answered stands again, or it was waived by mistake
				WAIVED: { to: ['OPEN'] }
			}
		}
	},
	constraints: {
		// a task is raised once: an effect that raises one already on file keeps it (`obligation.import`)
		one_occurrence: { unique: ['occurrence_key'], import_key: true },
		// a completed task keeps its record; a waived one keeps only its reason and may reopen
		fulfilled_task: { locked: { state: { eq: 'FULFILLED' } } },
		waived_task: { locked: { state: { eq: 'WAIVED' } }, except: ['waiver_reason', 'state'] }
	},
	outputs: {
		default: {
			fields: 'all',
			employee_id: { fields: ['name'] },
			employment_id: { fields: ['employee_id'] },
			entity_id: { fields: ['name'] }
		}
	},
	create: {
		fields: ['entity_id', 'employee_id', 'employment_id', 'title', 'due_on', 'occurrence_key'],
		transform: function* (changes, ctx) {
			// The three references must describe the same case, even for a group-wide writer.
			const sets = changes.map(({ set }) => set);
			const employees = sets.flatMap((row) => (row.employee_id == null ? [] : [row.employee_id]));
			const stints = sets.flatMap((row) => (row.employment_id == null ? [] : [row.employment_id]));
			if (!employees.length && !stints.length) return sets;
			const { employment } = yield* ctx.query({
				employment: {
					where: {
						entity_id: { in: [...new Set(sets.map((row) => row.entity_id))] },
						or: [{ id: { in: stints } }, { employee_id: { in: employees } }]
					},
					fields: ['entity_id', 'employee_id'],
					limit: 10000
				}
			});
			const invalid = sets.findIndex(
				(row) =>
					(row.employee_id != null || row.employment_id != null) &&
					!employment.rows.some(
						(job) =>
							job.entity_id === row.entity_id &&
							(row.employment_id == null || job.id === row.employment_id) &&
							(row.employee_id == null || job.employee_id === row.employee_id)
					)
			);
			if (invalid >= 0) return yield* ctx.refuse('errors.obligation_company', { row: invalid });
			return sets;
		}
	},
	update: {
		fields: ['title', 'due_on', 'fulfilled_on', 'evidence', 'waiver_reason', 'state'],
		transform: function* (changes, ctx) {
			// a task done with no day given was done today
			const sets = changes.map(({ set, before, after }) =>
				before.state !== 'FULFILLED' && after.state === 'FULFILLED' && after.fulfilled_on == null
					? { ...set, fulfilled_on: ctx.today }
					: set
			);
			const fulfilling = changes
				.map((change, index) => ({ change, index }))
				.filter(
					({ change }) =>
						change.before.state !== 'FULFILLED' &&
						change.after.state === 'FULFILLED' &&
						change.before.occurrence_key.startsWith('recovery:')
				);
			if (fulfilling.length === 0) return sets;
			const employeeIds = [
				...new Set(
					fulfilling.flatMap(({ change }) =>
						change.before.employee_id == null ? [] : [change.before.employee_id]
					)
				)
			];
			if (employeeIds.length === 0) return sets;
			const { payroll_run, pay_amendment } = yield* ctx.query({
				payroll_run: {
					where: { payslips: { some: { employee_id: { in: employeeIds } } } },
					fields: ['id', 'kind', 'period', 'state'],
					payslips: {
						where: { employee_id: { in: employeeIds } },
						fields: ['employee_id', 'employment_id']
					},
					limit: 10000
				},
				pay_amendment: {
					where: {
						employee_id: { in: employeeIds },
						payroll_run_id: { is_null: false }
					},
					fields: ['employee_id', 'period', 'payroll_run_id'],
					limit: 10000
				}
			});
			const isFinalPaid = (run: { readonly state: string; readonly $approval?: unknown }) =>
				run.state === 'PAID' && run.$approval == null;
			for (const { change, index } of fulfilling) {
				const employeeId = change.before.employee_id;
				if (employeeId == null) continue;
				const [, employmentId, period, sourceRunId] = change.before.occurrence_key.split(':');
				const empRuns = payroll_run.rows.filter((run) =>
					run.payslips.some((slip) => slip.employee_id === employeeId)
				);
				// no unpaid (or pending-approval) run may hold this person while marking outside-payroll recovery settled
				const unpaid = empRuns.find((run) => !isFinalPaid(run));
				if (unpaid !== undefined)
					return yield* ctx.refuse('errors.obligation_recovery_unpaid_run', {
						row: index,
						field: 'state',
						values: { period: unpaid.period }
					});
				// the originating run that raised this recovery task must still exist and be finalised PAID
				const origin = empRuns.find((run) =>
					sourceRunId !== undefined
						? run.id === sourceRunId
						: run.kind === 'ON_CYCLE' &&
							run.period === period &&
							run.payslips.some((slip) => slip.employment_id === employmentId)
				);
				if (origin === undefined)
					return yield* ctx.refuse('errors.obligation_recovery_run_missing', {
						row: index,
						field: 'state',
						values: { period: period ?? '' }
					});
				// once a later run has carried this period, recovery settles through payroll rather than outside it
				if (
					sourceRunId === undefined &&
					period !== undefined &&
					pay_amendment.rows.some((row) => row.employee_id === employeeId && row.period === period)
				)
					return yield* ctx.refuse('errors.obligation_recovery_already_carried', {
						row: index,
						field: 'state',
						values: { period }
					});
			}
			return sets;
		},
		effect: function* (changes, ctx) {
			const edited = changes.filter((change) => change.changed('state', 'fulfilled_on'));
			if (edited.length === 0) return;
			yield* tap(ctx, 'update', 'obligation', edited);
		}
	},
	delete: {}
});
