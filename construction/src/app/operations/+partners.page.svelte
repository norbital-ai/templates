<script lang="ts">
	import type { Where } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { open_record, SegmentedControl, type SegmentedOption, Table } from '@norbital-ai/ui';
	import { AppShell } from '@norbital-ai/ui/layout';

	type RoleLens = 'all' | 'customers' | 'vendors' | 'subcontractors';

	let { ctx }: { ctx: PageContext } = $props();
	const t: PageContext['t'] = (...args) => ctx.t(...args);
	let roleLens = $state<RoleLens>('all');
	const canCreate = $derived(ctx.catalog?.contacts?.create !== undefined);

	const roleOptions = $derived<readonly SegmentedOption<RoleLens>[]>([
		{ value: 'all', label: t('partners.tab_all'), icon: 'lucide:users' },
		{ value: 'customers', label: t('partners.tab_customers'), icon: 'lucide:building-2' },
		{ value: 'vendors', label: t('partners.tab_vendors'), icon: 'lucide:package' },
		{ value: 'subcontractors', label: t('partners.tab_subcontractors'), icon: 'lucide:hard-hat' }
	]);

	const where = $derived.by((): Where<'contacts'> | undefined => {
		if (roleLens === 'customers') return { role: { in: ['client', 'main_contractor'] } };
		if (roleLens === 'vendors') return { role: { eq: 'supplier' } };
		if (roleLens === 'subcontractors') return { role: { eq: 'subcontractor' } };
		return undefined;
	});

	const defaultCreateRole = $derived<'client' | 'supplier' | 'subcontractor'>(
		roleLens === 'customers' ? 'client' : roleLens === 'vendors' ? 'supplier' : 'subcontractor'
	);
</script>

{#snippet roleControls()}
	<SegmentedControl
		options={roleOptions}
		value={roleLens}
		on_change={(next) => (roleLens = next)}
		label={t('partners.filter_role')}
	/>
{/snippet}

<AppShell
	icon="lucide:handshake"
	title={t('partners.title')}
	description={t('partners.description')}
>
	<Table
		{ctx}
		of="contacts"
		landmark="partners"
		key={`partners:${roleLens}`}
		{...where ? { where } : {}}
		order_by={{ company_name: 'asc' }}
		toolbar={{
			title: false,
			controls: roleControls,
			new: canCreate
				? () => open_record('contacts', 'new', { values: { role: defaultCreateRole } })
				: false
		}}
		columns={[
			'company_name',
			'full_name',
			'role',
			'trade_specialty',
			'phone',
			'email',
			'payment_terms_days',
			'status'
		]}
	/>
</AppShell>
