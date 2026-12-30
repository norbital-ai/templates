import { automation } from '@norbital-ai/fuselage';
import { Effect, Hash, Option } from 'effect';
import { jsonObject, stableJson } from '../service/foundation/+service.js';
import { queryRows } from '../service/reads/io.js';
import { companyOn } from '../data/model/entity/service/company.js';
import { lawsAt } from '../data/model/jurisdiction/service/law.js';
import {
	filingsOf,
	formRules,
	lawFigures,
	supplemented,
	worked,
	yearOf,
	type Side
} from '../data/model/obligation/service/annual.js';
import { taxYear, text } from '../data/model/obligation/service/tax_people.js';
import type { FormRules } from '../data/model/obligation/service/tax_return.js';

const UNPAIRED =
	'The combined filing requires both payroll groups. Check the filing partner of each.';

/**
 * Works out the year of a yearly filing task and stores it on the task (`obligation.tax_figures`): the server alone works
 * it out, from the closed runs' saved payslips, the records as they stand and the details HR gave, and a page only lays
 * it out. The stored year follows the records whatever the task's state; what was filed is each `tax_filing` version's
 * archive, so a year that changes after it was filed is offered as a revision. A change starts one run for each task
 * it reaches: a task raised or given details, itself; a run closed or reopened, every task of its company; anything the forms print
 * of a person, a company or the law, every open task; started by hand with none named, every task. A run works out
 * one employer's year, the two companies that file as one together and each on its own task, and writes only what
 * came out differently. It takes no figure from whoever starts it and answers none.
 */
export default automation({
	description: 'automations.tax_figures.description',
	input: { task: { kind: 'ref', to: 'obligation', optional: true } },
	on: [
		{ model: 'obligation', verbs: ['create'], where: { kind: { eq: 'ANNUAL_FILING' } } },
		{ model: 'obligation', verbs: ['update'], changed: ['tax_inputs'] },
		{
			model: 'payroll_run',
			verbs: ['update'],
			changed: ['state'],
			where: { state: { eq: 'CLOSED' } }
		},
		{ model: 'payroll_run', verbs: ['update'], where: { state: { ne: 'CLOSED' } }, enters: true },
		{ model: 'employee_profile', verbs: ['update'] },
		{ model: 'employment' },
		{ model: 'contract_terms' },
		{ model: 'statutory_parameters' },
		{ model: 'dependant' },
		{ model: 'entity', verbs: ['update'] },
		{ model: 'entity_change' },
		{ model: 'jurisdiction_change' }
	],
	policies: ['payroll_execution'],
	starters: ['entity_hr_controller', 'hr_controller', 'hr_manager'],
	concurrency: { max: 1 },
	// a task HR edited while its year was read is worked out again
	retry: { attempts: 3, backoff: '10s' },
	run: function* ({ task }, ctx) {
		const { trigger } = ctx;
		const ANNUAL = { kind: { eq: 'ANNUAL_FILING' }, state: { ne: 'WAIVED' } } as const;
		if (task == null) {
			const write = trigger.kind === 'system' && trigger.cause === 'write' ? trigger : undefined;
			const changes = write?.changes ?? [];
			const tasks = new Set<string>(
				changes.flatMap(({ model, id }) => (model === 'obligation' ? [id] : []))
			);
			// a person, a contract, a company or a law moves every open task
			const every =
				write?.overflow ||
				changes.some(({ model }) => model !== 'obligation' && model !== 'payroll_run');
			const runs = changes.flatMap((change) => (change.model === 'payroll_run' ? [change.id] : []));
			const { obligation, payroll_run } = yield* Effect.all(
				{
					obligation: ctx.query.obligation({
						name: 'row',
						where: ANNUAL,
						omit: ['tax_figures', 'tax_inputs']
					}),
					payroll_run: ctx.query.payroll_run({ name: 'row', where: { id: { in: runs } } })
				},
				{ concurrency: 'unbounded' }
			);
			const paid = new Set(payroll_run.rows.map((run) => run.entity_id));
			for (const one of obligation.rows)
				if (
					write === undefined ||
					tasks.has(one.id) ||
					paid.has(one.entity_id) ||
					(every && one.state === 'OPEN')
				)
					yield* ctx.schedule('tax_figures', { task: one.id }, { key: `tax_figures:${one.id}` });
			return;
		}
		const { obligation, entity, entity_change } = yield* queryRows({
			obligation: ctx.query.obligation({
				name: 'row',
				where: { ...ANNUAL, id: { eq: task } },
				limit: 1
			}),
			entity: ctx.query.entity({ name: 'row', limit: 10000 }),
			entity_change: ctx.query.entity_change({ name: 'row', limit: 10000 })
		});
		type Company = (typeof entity)[number];
		const home = entity.find((company) => company.id === obligation[0]?.entity_id);
		const year = obligation[0] && yearOf(obligation[0]);
		const law =
			home && (yield* lawsAt(ctx.query, [home.settings_code]))(home.settings_code, `${year}-12-31`);
		if (home === undefined || year === undefined || law === undefined) return;
		// a form that names no box places nothing: every pay item is then among those to map in Settings
		const rules = Option.getOrElse(formRules(law), (): FormRules => ({
			year_of: 'PERIOD',
			boxes: {}
		}));
		const partnerOf = (company: Company) =>
			text(
				jsonObject(
					companyOn(
						entity_change.filter((change) => change.entity_id === company.id),
						`${year}-12-31`
					).statutory_parameters
				).annual_filing_partner
			);
		// the company it files its year with: each names the other, and one of the two keeps its pay to itself
		const named = partnerOf(home);
		const peer = entity.find(
			(company) =>
				named !== '' &&
				company.code === named &&
				company.settings_code === home.settings_code &&
				company.confidential !== home.confidential &&
				partnerOf(company) === home.code
		);
		const tasks = yield* ctx.query.obligation({
			name: 'row',
			where: {
				...ANNUAL,
				...filingsOf(year),
				entity_id: { in: peer === undefined ? [home.id] : [home.id, peer.id] }
			},
			order_by: { occurrence_key: 'asc' },
			limit: 10000
		});
		const own = { company: home, ...(yield* taxYear(ctx.query, home, rules, year)) };
		const years =
			peer === undefined
				? [own]
				: [own, { company: peer, ...(yield* taxYear(ctx.query, peer, rules, year)) }];
		const tasksOf = (company: Company) => tasks.rows.filter((one) => one.entity_id === company.id);
		// a company's side on a task's details: its partner's, on those of the partner's first task
		const side = (
			{ company, tax, unplaced }: (typeof years)[number],
			one = tasksOf(company)[0]
		): Side => {
			const details = one?.tax_inputs ?? {};
			const lookup = lawFigures(law);
			const review = supplemented({ country: company.settings_code, lookup, tax }, details);
			return { company: company.id, review, details, unplaced };
		};
		const flaws = named !== '' && peer === undefined ? [UNPAIRED] : [];
		// only what came out differently is written: the fingerprint names the year, the details and the partner's year
		const changed = years.flatMap((mine) => {
			const theirs = years.find((other) => other !== mine);
			return tasksOf(mine.company).flatMap((one) => {
				const figures = worked(
					side(mine, one),
					theirs === undefined ? null : side(theirs),
					!mine.company.confidential,
					flaws
				);
				return one.tax_figures?.fingerprint === figures.fingerprint &&
					stableJson(one.tax_figures.problems) === stableJson(figures.problems)
					? []
					: [{ target: { id: one.id, revision: one.revision }, set: { tax_figures: figures } }];
			});
		});
		if (changed.length === 0) return;
		// a retried run answers a write it already made from that commit
		yield* ctx.update.obligation(changed, {
			key: `${trigger.id}:${Hash.string(changed.map(({ target, set }) => target.id + set.tax_figures.fingerprint).join())}`
		});
	}
});
