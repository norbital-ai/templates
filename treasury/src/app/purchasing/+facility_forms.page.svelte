<script lang="ts">
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	import { Table } from '@norbital-ai/ui';
	import { AppShell } from '@norbital-ai/ui/layout';
	let { ctx }: { ctx: AppPageContext<'purchasing', 'facility_forms'> } = $props();
	const t = ctx.t;
	const packLocale = $derived<'en' | 'zh'>(ctx.locale.startsWith('zh') ? 'zh' : 'en');
</script>

<AppShell
	icon="lucide:file-signature"
	title={t('app.forms.title')}
	description={t('app.forms.description')}
>
	<Table
		{ctx}
		landmark="forms"
		of="facility_form"
		order_by={{ created_at: 'desc' }}
		columns={[
			'po_number',
			'vendor',
			'facility_required',
			'amount',
			'pay_by_date',
			'read_status',
			'purchase_order'
		]}
		toolbar={{
			title: false,
			actions: [
				{
					icon: 'lucide:file-down',
					name: t('app.forms.pack'),
					requires_selection: true,
					disabled: (ids) => (ids.length === 1 ? null : t('errors.one_form')),
					run: (ids) => ctx.run('facility_form_pack', { form: [...ids], locale: packLocale })
				}
			]
		}}
	/>
</AppShell>
