import { model } from '@norbital-ai/fuselage';
import { idOf } from '../../../lib/reads.js';
import { RECOVERY, linesOf } from '../payroll_run/service/payslip_breakdown.js';
import { applyRegisteredEffects } from '../jurisdiction/service/registrations.js';

export default model('obligation', {
	description: 'models.obligation.description',
	record_label: 'record.title',
	fields: {
		entity_id: { kind: 'ref', to: 'entity', inverse: 'obligations' },
		employee_id: { kind: 'ref', to: 'employee_profile', optional: true },
		employment_id: { kind: 'ref', to: 'employment', optional: true },
		title: { kind: 'text' },
		// Created once with the duty. No names, bank data or other profile snapshots.
		cases: {
			kind: 'object',
			many: true,
			optional: true,
			fields: {
				occurrence_key: { kind: 'text' },
				employee_id: { kind: 'text', optional: true },
				employment_id: { kind: 'text', optional: true },
				title: { kind: 'text' },
				due_on: { kind: 'date', optional: true },
				amount: { kind: 'number', optional: true, min: 0 }
			}
		},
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
		/**
		 * A yearly filing task's year (`TaxFigures`, `service/annual.ts`), written by `tax_figures` alone and following the
		 * records whatever the task's state. What was filed is each `tax_filing` version's archive, never this.
		 */
		tax_figures: {
			kind: 'json',
			hidden: true,
			optional: true,
			shape: { kind: 'record', of: { kind: 'json' } }
		},
		/** What its forms ask that payroll does not hold, as HR imported it: by `company` or a person's id, then by field. */
		tax_inputs: {
			kind: 'json',
			hidden: true,
			optional: true,
			shape: { kind: 'record', of: { kind: 'record', of: { kind: 'text' } } }
		},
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
		// a completed task keeps its record, but for its year of tax figures and the details HR gives for them; a waived
		// one keeps only its reason and may reopen
		fulfilled_task: {
			locked: { state: { eq: 'FULFILLED' } },
			except: ['tax_figures', 'tax_inputs']
		},
		waived_task: { locked: { state: { eq: 'WAIVED' } }, except: ['waiver_reason', 'state'] }
	},
	outputs: {
		default: {
			fields: 'all',
			employee_id: { fields: ['name'] },
			employment_id: { fields: ['employee_id'] },
			entity_id: { fields: ['name', 'settings_code'] }
		}
	},
	create: {
		fields: [
			'entity_id',
			'employee_id',
			'employment_id',
			'title',
			'due_on',
			'occurrence_key',
			'cases'
		],
		transform: function* (changes, ctx) {
			// The three references must describe the same case, even for a group-wide writer.
			const sets = changes.map(({ set }) => set);
			const subjects = sets.flatMap((r, index) => [
				{
					index,
					entity_id: r.entity_id,
					employee_id: r.employee_id,
					employment_id: r.employment_id
				},
				...(r.cases ?? []).map((c) => ({
					index,
					entity_id: r.entity_id,
					employee_id: c.employee_id ? idOf('employee_profile', c.employee_id) : null,
					employment_id: c.employment_id ? idOf('employment', c.employment_id) : null
				}))
			]);
			const employees = subjects.flatMap((row) =>
				row.employee_id == null ? [] : [row.employee_id]
			);
			const stints = subjects.flatMap((row) =>
				row.employment_id == null ? [] : [row.employment_id]
			);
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
			const invalid = subjects.findIndex(
				(row) =>
					(row.employee_id != null || row.employment_id != null) &&
					!employment.rows.some(
						(job) =>
							job.entity_id === row.entity_id &&
							(row.employment_id == null || job.id === row.employment_id) &&
							(row.employee_id == null || job.employee_id === row.employee_id)
					)
			);
			if (invalid >= 0)
				return yield* ctx.refuse('errors.obligation_company', {
					row: subjects[invalid]?.index ?? 0
				});
			return sets;
		}
	},
	update: {
		fields: [
			'title',
			'due_on',
			'fulfilled_on',
			'evidence',
			'waiver_reason',
			'state',
			'tax_figures',
			'tax_inputs'
		],
		transform: function* (changes, ctx) {
			const annual = changes
				.map((change, row) => ({ change, row }))
				.filter(({ change }) => change.before.occurrence_key.startsWith('ANNUAL:'));
			if (annual.length) {
				const ids = annual.map(({ change }) => change.before.entity_id);
				const { tax_filing } = yield* ctx.query({
					tax_filing: {
						where: { or: [{ entity_id: { in: ids } }, { partner_id: { in: ids } }] },
						fields: ['year', 'entity_id', 'partner_id', 'version', 'filed_on'],
						limit: 10000
					}
				});
				for (const { change, row } of annual) {
					const o = change.before;
					if (
						change.changed('due_on', 'evidence', 'title', 'waiver_reason') ||
						// its year of tax figures is worked out, never keyed
						(change.changed('tax_figures') && !ctx.policies.includes('payroll_execution')) ||
						change.after.state === 'WAIVED' ||
						(change.after.state !== 'FULFILLED' && change.changed('fulfilled_on'))
					)
						return yield* ctx.refuse('errors.tax_scope', { row });
					if (change.before.state !== 'FULFILLED' && change.after.state === 'FULFILLED') {
						const latest = tax_filing.rows
							.filter(
								(f) =>
									(f.entity_id === o.entity_id || f.partner_id === o.entity_id) &&
									f.year === o.occurrence_key.split(':')[1]
							)
							.sort((a, b) => b.version - a.version)[0];
						if (tax_filing.next || !latest?.filed_on || latest.$approval != null)
							return yield* ctx.refuse('errors.tax_receipt', { row });
					}
				}
			}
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
			// a grouped collection closes only if every final payslip it names passes the checks of a single one
			const grouped = fulfilling.filter(({ change }) =>
				change.before.occurrence_key.startsWith('recovery:RUN:')
			);
			const cases = fulfilling.flatMap(({ change, index }) =>
				change.before.employee_id == null
					? []
					: [
							{
								index,
								employeeId: change.before.employee_id,
								key: change.before.occurrence_key
							}
						]
			);
			if (grouped.length) {
				const { payslip } = yield* ctx.query({
					payslip: {
						where: {
							payroll_run_id: {
								in: grouped.map(({ change }) =>
									idOf('payroll_run', change.before.occurrence_key.slice('recovery:RUN:'.length))
								)
							}
						},
						fields: [
							'payroll_run_id',
							'employee_id',
							'entity_id',
							'employment_id',
							'breakdown',
							'period'
						],
						payroll_run_id: { fields: ['kind', 'state'] },
						limit: 10000
					}
				});
				for (const { change, index } of grouped) {
					const source = change.before.occurrence_key.slice('recovery:RUN:'.length);
					const marked = payslip.rows.filter(
						(s) =>
							s.entity_id === change.before.entity_id &&
							s.payroll_run_id?.id === source &&
							change.before.cases?.some(
								(c) =>
									c.employee_id === s.employee_id &&
									c.employment_id === s.employment_id &&
									c.occurrence_key ===
										`recovery:${s.employment_id}:${s.period}${s.payroll_run_id?.kind === 'OFF_CYCLE' ? ':' + source : ''}` &&
									linesOf(s.breakdown).some(
										(line) => line.code === RECOVERY && line.amount === c.amount
									)
							)
					);
					if (payslip.next || marked.length < 2 || marked.length !== change.before.cases?.length)
						return yield* ctx.refuse('errors.obligation_recovery_run_missing', {
							row: index,
							field: 'state',
							values: { period: marked[0]?.period ?? '' }
						});
					for (const s of marked)
						cases.push({
							index,
							employeeId: s.employee_id,
							key: `recovery:${s.employment_id}:${s.period}${s.payroll_run_id?.kind === 'OFF_CYCLE' ? ':' + source : ''}`
						});
				}
			}
			const employeeIds = [...new Set(cases.map((c) => c.employeeId))];
			if (employeeIds.length === 0) return sets;
			const { payslip } = yield* ctx.query({
				payslip: {
					where: {
						employee_id: { in: employeeIds },
						payroll_run_id: { is: { state: { eq: 'CLOSED' } } }
					},
					fields: ['employee_id', 'employment_id', 'breakdown'],
					payroll_run_id: { fields: ['kind', 'period'] },
					limit: 10000,
					// a run whose closing waits for approval has paid nothing yet
					as_of: 'approved'
				}
			});
			if (payslip.next) return yield* ctx.refuse('errors.obligation_company', { row: 0 });
			for (const { employeeId, key, index } of cases) {
				const [, employmentId, period = '', sourceRunId] = key.split(':');
				const slips = payslip.rows.filter((slip) => slip.employee_id === employeeId);
				// the closed run that raised this task
				const raised = slips.some(({ payroll_run_id: run, employment_id }) =>
					sourceRunId !== undefined
						? run?.id === sourceRunId
						: run?.kind === 'ON_CYCLE' && run.period === period && employment_id === employmentId
				);
				if (!raised)
					return yield* ctx.refuse('errors.obligation_recovery_run_missing', {
						row: index,
						field: 'state',
						values: { period }
					});
				// a later run took it back from the person's pay: it is not recovered outside payroll as well
				if (
					slips.some((slip) =>
						linesOf(slip.breakdown).some((line) => line.code === RECOVERY && line.period === period)
					)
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
			yield* applyRegisteredEffects(ctx, 'update', 'obligation', edited);
		}
	},
	delete: {
		transform: function* (changes, ctx) {
			const i = changes.findIndex(({ before }) => before.occurrence_key.startsWith('ANNUAL:'));
			if (i >= 0) return yield* ctx.refuse('errors.tax_scope', { row: i });
		}
	}
});
