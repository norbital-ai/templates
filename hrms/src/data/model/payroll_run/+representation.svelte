<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Stack } from '@norbital-ai/ui/layout';
	import { Button, Form, RecordShell, Table, use_act, type RecordView } from '@norbital-ai/ui';
	import { moneyKind } from '../../../lib/ui/format/money_kind.js';
	let { view, ctx }: { view: RecordView<'payroll_run'>; ctx: PageContext } = $props();
	const record = $derived(view.mode === 'create' ? null : view.record);
	const payment = use_act(ctx);
	const markPaid = () => {
		if (record === null) return;
		payment.run(
			ctx.act({
				'payroll_run.update': [
					{ target: { id: record.id, revision: record.revision }, set: { state: 'PAID' } }
				]
			})
		);
	};
	// the run's company pays in its law's currency
	const company = $derived(
		record === null
			? null
			: ctx.query({
					entity: {
						where: { id: { eq: record.entity_id } },
						fields: ['settings_code'],
						limit: 1
					}
				})
	);
	const settingsCode = $derived(company?.current?.entity.rows[0]?.settings_code ?? null);
	const paidIn = $derived(
		settingsCode === null
			? null
			: ctx.query({
					jurisdiction: { where: { code: { eq: settingsCode } }, fields: ['currency'], limit: 1 }
				})
	);
	const MONEY = $derived(moneyKind(paidIn?.current?.jurisdiction.rows[0]?.currency));
</script>

{#snippet actions()}{#if record?.state === 'UNPAID'}<Button
			disabled={payment.pending}
			onclick={markPaid}
		>
			{ctx.t('app.payroll.mark_paid')}
		</Button>{/if}{/snippet}
<RecordShell
	{ctx}
	of="payroll_run"
	mode={view.mode}
	{...record === null ? { values: view.mode === 'create' ? view.values : {} } : { id: record.id }}
	footer_actions={actions}
>
	{#if record === null}
		<Form {ctx} of="payroll_run" mode="create" values={view.mode === 'create' ? view.values : {}} />
	{:else}
		<Stack size="fill" gap="lg">
			<Form {ctx} of="payroll_run" mode="update" id={record.id} {record} size="content" />
			<Table
				{ctx}
				of="payslip"
				key="run-payslips"
				where={{ payroll_run_id: { eq: record.id } }}
				toolbar={{ new: false, delete: false, title: ctx.t('v2.payslips') }}
				columns={[
					'employee_id',
					{ field: 'basic_earnings', kind: MONEY },
					{ field: 'gross_earnings', kind: MONEY },
					{ field: 'net_pay', kind: MONEY },
					{ field: 'total_deductions', kind: MONEY },
					{ field: 'employer_cost', kind: MONEY }
				]}
			/>
		</Stack>
	{/if}
</RecordShell>
