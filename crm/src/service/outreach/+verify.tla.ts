// Direct-import formal verification of outreach step ordering/rendering, Apollo mapping, progress, and cohort enrolment.
import {
	apolloSteps,
	bullets,
	findApolloContactField,
	findApolloSequenceByName,
	leadValues,
	planCohortEnrolment,
	progress,
	renderSteps,
	type Step
} from './+service.ts';

type EnrolMode = 'primary_joins' | 'already_in_cohort' | 'no_contact';
type StopMode = 'none' | 'bounced' | 'unsubscribed';

let enrolMode: EnrolMode = 'primary_joins';
let stopMode: StopMode = 'none';

export function setOutreachCase(em: EnrolMode, sm: StopMode) {
	enrolMode = em;
	stopMode = sm;
}

/** Outreach rendering sorts steps, computes non-negative wait deltas, tracks stop states, and respects cohort exclusivity. */
export function outreachRenderingAndEnrolmentSound() {
	const bulletText = bullets([
		{ summary: 'Second', rank: 2, status: 'kept' },
		{ summary: 'Dropped', rank: 1, status: 'discarded' },
		{ summary: 'First', rank: 1, status: 'kept' }
	]);
	if (bulletText !== '- First\n- Second') return false;

	const vals = leadValues({
		full_name: 'Alice Tan',
		company: 'Harbour',
		projects: bulletText,
		sender_name: 'Ben'
	});
	const steps: readonly Step[] = [
		{ day_offset: 3, channel: 'call', body: 'Call {{first_name}}' },
		{
			day_offset: 0,
			channel: 'email',
			subject: 'Hi {{first_name}}',
			body: '{{potential_projects}}'
		}
	];
	const rendered = renderSteps(steps, vals);
	if (rendered[0]?.channel !== 'email' || rendered[1]?.channel !== 'call') return false;
	if (rendered[1]?.body !== 'Call Alice') return false;

	const apollo = apolloSteps(steps, { sender_name: 'Ben', projects_variable: '{{custom}}' });
	if (apollo[0]?.wait_time !== 0 || apollo[1]?.wait_time !== 3) return false;

	if (
		findApolloContactField(
			[
				{ id: 'f_acc', label: 'potential_projects', modality: 'account' },
				{ id: 'f_con', label: 'potential_projects', modality: 'contact' }
			],
			'potential_projects'
		) !== 'f_con'
	)
		return false;
	if (findApolloSequenceByName([{ id: 's1', name: 'Q2' }], 'Q2') !== 's1') return false;

	const prog = progress(
		[
			{
				contact_id: 'c1',
				completed_at: '2026-06-01T00:00:00Z',
				campaign_position: 2,
				replied: false,
				bounce: stopMode === 'bounced'
			}
		],
		stopMode === 'unsubscribed' ? new Set(['c1']) : new Set()
	);
	const state = prog.get('c1');
	if (state === undefined || state.step !== 2) return false;
	if (stopMode === 'none' && state.stopped !== null) return false;
	if (stopMode === 'bounced' && state.stopped !== 'bounced') return false;
	if (stopMode === 'unsubscribed' && state.stopped !== 'unsubscribed') return false;

	const plans = planCohortEnrolment(
		[{ id: 'co1' }],
		enrolMode === 'no_contact'
			? []
			: [
					{
						id: 'ct1',
						full_name: 'Signatory',
						email: 'sig@x.com',
						company_id: 'co1',
						is_primary: false,
						company_signatory: true
					},
					{
						id: 'ct2',
						full_name: 'Primary',
						email: 'pri@x.com',
						company_id: 'co1',
						is_primary: true,
						company_signatory: false
					}
				],
		enrolMode === 'already_in_cohort' ? [{ company: 'co1', cohort: { name: 'Wave 1' } }] : []
	);
	const plan = plans[0];
	if (plan === undefined) return false;
	if (enrolMode === 'already_in_cohort') return plan.lead.kind === 'in_cohort';
	if (enrolMode === 'no_contact') return plan.lead.kind === 'no_contact';
	return plan.lead.kind === 'joins' && plan.lead.contact.id === 'ct2';
}
