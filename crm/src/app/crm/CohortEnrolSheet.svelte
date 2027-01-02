<script lang="ts">
	/** Adds the chosen companies' leads to one cohort: who joins, and who cannot and why. Mounted while it is open. */
	import type { Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Alert, Button, FieldControl, Picker, Sheet, Table, use_act } from '@norbital-ai/ui';
	import { Bound, Inline, Stack } from '@norbital-ai/ui/layout';
	import { planCohortEnrolment } from '../../service/outreach/+service.js';

	let {
		ctx,
		companies,
		on_close
	}: { ctx: PageContext<'sales'>; companies: readonly Id<'companies'>[]; on_close: () => void } =
		$props();
	const uid = $props.id();
	const t = ctx.t;
	const act = use_act(ctx);
	let cohort = $state<Id<'cohorts'> | null>(null);

	const chosen = $derived(
		ctx.query.companies({
			name: 'card',
			where: { id: { in: companies } },
			order_by: { name: 'asc' },
			limit: companies.length
		})
	);
	const contacts = $derived(
		// fuselage-check:allow page-read-limit -- only the chosen companies' contacts, every one weighed to pick each company's lead
		ctx.query.contacts({
			name: 'card',
			where: { company_id: { in: companies } },
			omit: ['job_title', 'phone']
		})
	);
	const memberships = $derived(
		ctx.query.cohort_members({
			name: 'membership',
			where: { company: { in: companies }, active: { eq: true } },
			limit: companies.length
		})
	);
	const error = $derived(chosen.error ?? contacts.error ?? memberships.error);
	const plan = $derived(
		chosen.current === undefined ||
			contacts.current === undefined ||
			memberships.current === undefined
			? undefined
			: planCohortEnrolment(chosen.current.rows, contacts.current.rows, memberships.current.rows)
	);
	const joining = $derived(
		(plan ?? []).flatMap(({ lead }) => (lead.kind === 'joins' ? [lead.contact] : []))
	);
	const rows = $derived(
		(plan ?? []).map(({ company, lead }) => ({
			id: company.id,
			company: company.name,
			contact: lead.kind === 'joins' ? lead.contact.full_name : '—',
			outcome:
				lead.kind === 'joins'
					? t('cohorts.lead_joins')
					: lead.kind === 'in_cohort'
						? t('cohorts.lead_in_cohort', { cohort: lead.cohort })
						: t('cohorts.lead_no_contact')
		}))
	);

	function enrol() {
		if (cohort === null) return;
		const into = cohort;
		act.run(ctx.create.cohort_members(joining.map(({ id }) => ({ cohort: into, contact: id }))), {
			then: on_close
		});
	}
</script>

<Sheet open on_open_change={(open) => !open && on_close()} title={t('cohorts.add_to_cohort')}>
	<Bound inset>
		<Stack gap="md">
			<FieldControl id={`${uid}-cohort`} label={t('models.cohorts.singular')} required>
				<Picker
					{ctx}
					of="cohorts"
					id={`${uid}-cohort`}
					where={{ status: { ne: 'done' } }}
					value={cohort}
					on_change={(next) => (cohort = next)}
				/>
			</FieldControl>
			{#if error}
				<Alert.Root variant="destructive">
					<Alert.Title>{error.message}</Alert.Title>
				</Alert.Root>
			{:else if plan === undefined}
				<p role="status" class="text-meta">{t('timeline.loading')}</p>
			{:else}
				<Table
					{ctx}
					of={rows}
					key="cohort-enrolment"
					controlled
					embedded
					toolbar={false}
					columns={[
						{ field: 'company', label: t('models.companies.singular'), kind: { kind: 'text' } },
						{
							field: 'contact',
							label: t('models.cohort_members.fields.contact'),
							kind: { kind: 'text' }
						},
						{ field: 'outcome', label: t('cohorts.lead_outcome'), kind: { kind: 'text' } }
					]}
				/>
			{/if}
		</Stack>
	</Bound>
	{#snippet footer()}
		<Inline justify="end" class="w-full">
			<Button
				variant="brand"
				disabled={cohort === null || plan === undefined || joining.length === 0 || act.pending}
				onclick={enrol}
			>
				{t('cohorts.enrol_count', { count: joining.length })}
			</Button>
		</Inline>
	{/snippet}
</Sheet>
