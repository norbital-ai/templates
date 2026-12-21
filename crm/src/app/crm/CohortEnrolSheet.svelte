<script lang="ts">
	/** Adds the chosen companies' leads to one cohort: who joins, and who cannot and why. Mounted while it is open. */
	import type { Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Alert, Button, FieldControl, Picker, Sheet, Table, use_act } from '@norbital-ai/ui';
	import { Stack } from '@norbital-ai/ui/layout';
	import { planCohortEnrolment } from '../../lib/outreach.js';

	let {
		ctx,
		companies,
		on_close
	}: { ctx: PageContext; companies: readonly Id<'companies'>[]; on_close: () => void } = $props();
	const uid = $props.id();
	const t = ctx.t;
	const act = use_act(ctx);
	let cohort = $state<Id<'cohorts'> | null>(null);

	const read = $derived(
		ctx.query({
			companies: {
				where: { id: { in: companies } },
				fields: ['name'],
				order_by: { name: 'asc' },
				limit: companies.length
			},
			// fuselage-check:allow page-read-limit -- only the chosen companies' contacts, every one weighed to pick each company's lead
			contacts: {
				output: 'crm',
				where: { company_id: { in: companies } },
				fields: ['full_name', 'email', 'company_id', 'is_primary', 'company_signatory']
			},
			cohort_members: {
				where: { company: { in: companies }, active: { eq: true } },
				fields: ['company'],
				limit: companies.length,
				cohort: { fields: ['name'] }
			}
		})
	);
	const plan = $derived(
		read.current === undefined
			? []
			: planCohortEnrolment(
					read.current.companies.rows,
					read.current.contacts.rows,
					read.current.cohort_members.rows
				)
	);
	const joining = $derived(
		plan.flatMap(({ lead }) => (lead.kind === 'joins' ? [lead.contact] : []))
	);
	const rows = $derived(
		plan.map(({ company, lead }) => ({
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
		act.run(
			ctx.act({
				'cohort_members.create': joining.map(({ id }) => ({ cohort: into, contact: id }))
			}),
			{ then: on_close }
		);
	}
</script>

<Sheet open on_open_change={(open) => !open && on_close()} title={t('cohorts.add_to_cohort')}>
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
		{#if read.error}
			<Alert.Root variant="destructive">
				<Alert.Title>{read.error.message}</Alert.Title>
			</Alert.Root>
		{:else if read.current === undefined}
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
			<Button
				variant="brand"
				disabled={cohort === null || joining.length === 0 || act.pending}
				onclick={enrol}
			>
				{t('cohorts.enrol_count', { count: joining.length })}
			</Button>
		{/if}
	</Stack>
</Sheet>
