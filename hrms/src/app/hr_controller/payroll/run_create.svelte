<script lang="ts">
	/**
	 * A new payroll run for one pay group of the entity in scope. An on-cycle run names its group and cycle, begun or
	 * not: it is a draft until it is closed. An off-cycle run names people: it pays what their closed months still owe
	 * them, and the open ad hoc entries picked, and no salary.
	 */
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import type { ActInput, Id } from '@norbital-ai/fuselage';
	import {
		Button,
		Combobox,
		FieldControl,
		format,
		open_record,
		Sheet,
		Tabs,
		toast,
		use_act
	} from '@norbital-ai/ui';
	import { Grid } from '@norbital-ai/ui/layout';
	import { DateTime } from 'effect';
	import { jsonObject } from '../../../lib/foundation.js';
	import { cycleOn, cyclesIn } from '../../../data/model/payroll_run/service/pay_cycle.js';
	import { periodLabel } from '../../../lib/ui/format/period_label.js';
	import { pageLaws } from '../../../lib/ui/law.svelte.js';

	let {
		ctx,
		companyId,
		open = $bindable(false)
	}: { ctx: PageContext; companyId: Id<'entity'>; open?: boolean } = $props();

	const today = ctx.clock().today;
	const known = $derived(
		ctx.query({
			pay_group: {
				where: { entity_id: { eq: companyId } },
				fields: ['name', 'payment_schedule'],
				order_by: { name: 'asc' },
				limit: 100
			},
			entity: { where: { id: { eq: companyId } }, fields: ['settings_code'], limit: 1 }
		})
	);
	const code = $derived(known?.current?.entity.rows[0]?.settings_code);
	const laws = pageLaws(ctx, () => (code === undefined ? [] : [code]));
	// the ad hoc rows of the company's law today that an off-cycle run may pay, each with its description
	const offCycleCodes = $derived(
		new Map(
			(laws.on(code, String(today))?.rows.adhoc_catalog ?? []).flatMap(
				(row): [string, string | null][] =>
					row.off_cycle_eligible === true
						? [[String(row.code), typeof row.description === 'string' ? row.description : null]]
						: []
			)
		)
	);
	// the run is for one pay group: the company's only one is chosen for HR, several are a choice
	const groups = $derived(known?.current?.pay_group.rows ?? []);
	let chosen = $state<Id<'pay_group'> | null>(null);
	const group = $derived(
		groups.find((row) => row.id === chosen) ?? (groups.length === 1 ? groups[0] : undefined)
	);
	const groupOptions = $derived(groups.map((row) => ({ value: row.id, label: row.name })));
	const schedule = $derived(jsonObject(group?.payment_schedule ?? {}));
	// the group's on-cycle runs: a cycle has one, and none is made before the last closed
	const runs = $derived(
		group === undefined
			? null
			: ctx.query({
					payroll_run: {
						where: { pay_group_id: { eq: group.id }, kind: { eq: 'ON_CYCLE' } },
						fields: ['period', 'state'],
						order_by: { period: 'desc' },
						limit: 1000
					}
				})
	);
	const taken = $derived(runs?.current?.payroll_run.rows);
	const cycles = $derived.by(() => {
		if (taken === undefined) return [];
		const closed = taken.find((run) => run.state === 'CLOSED')?.period ?? '';
		const open = (key: string) => key > closed && taken.every((run) => run.period !== key);
		// next month's, then back through a year
		return Array.from({ length: 14 }, (_, back) =>
			DateTime.formatIsoDateUtc(
				DateTime.subtract(DateTime.startOf(DateTime.makeUnsafe(today), 'month'), {
					months: back - 1
				})
			).slice(0, 7)
		)
			.flatMap((month) => cyclesIn(schedule, month).toReversed())
			.filter(({ key }) => open(key))
			.map((cycle) => ({
				value: cycle.key,
				label: periodLabel(ctx, cycle.key),
				description: format(
					{ kind: 'period', of: 'date' },
					{ from: cycle.from, to: cycle.to },
					{ locale: ctx.locale }
				)
			}));
	});
	let cycle = $state<string | null>(null);

	// everyone the group has paid under its terms, and the open ad hoc entries an off-cycle run may pay
	const listed = $derived(
		open && group !== undefined
			? ctx.query({
					employment: {
						where: {
							entity_id: { eq: companyId },
							terms: { some: { pay_group_id: { eq: group.id } } }
						},
						fields: ['employee_number', 'employee_id', 'effective_range'],
						order_by: { employee_number: 'asc' },
						limit: 10000,
						employee_id: { fields: ['name'] }
					},
					adhoc_catalog_entry: {
						where: {
							entity_id: { eq: companyId },
							payroll_run_id: { is_null: true },
							catalog_code: { in: [...offCycleCodes.keys()] }
						},
						fields: ['catalog_code', 'employment_id', 'revision'],
						limit: 10000
					}
				})
			: null
	);
	let who = $state<string[]>([]);
	let what = $state<string[]>([]);
	const stints = $derived(listed?.current?.employment.rows ?? []);
	const people = $derived(
		stints.map((stint) => ({
			value: String(stint.id),
			label: `${stint.employee_id?.name ?? ''} (${stint.employee_number})`
		}))
	);
	const named = $derived(stints.filter((stint) => who.includes(stint.id)));
	const entries = $derived(
		(listed?.current?.adhoc_catalog_entry.rows ?? []).filter((row) =>
			who.includes(row.employment_id)
		)
	);
	const items = $derived(
		[...new Set(entries.map((row) => row.catalog_code))].toSorted().map((value) => ({
			value,
			label: offCycleCodes.get(value) ?? value,
			description: value
		}))
	);

	const creation = use_act(ctx);
	const saving = $derived(creation.pending);
	const create = (row: ActInput<'payroll_run.create'>[number]) =>
		creation.run(ctx.act({ 'payroll_run.create': [row] }), {
			then: (outcome) => {
				if (outcome.kind !== 'committed') return;
				open = false;
				const created = outcome.records.find((r) => r.model === 'payroll_run');
				if (created) open_record('payroll_run', created.id);
			}
		});
	const runOnCycle = () => {
		if (cycle !== null && group !== undefined)
			create({ entity_id: companyId, pay_group_id: group.id, period: cycle, kind: 'ON_CYCLE' });
	};
	const runOffCycle = () => {
		// a run pays the stints in its period: a leaver is paid on the period of their last day
		const day = [today, ...named.flatMap((stint) => stint.effective_range.to ?? [])]
			.map(String)
			.toSorted()[0];
		if (day === undefined || named.length === 0 || group === undefined) return;
		if (named.some((stint) => String(stint.effective_range.from) > day)) {
			toast.error(ctx.t('app.payroll.separate_runs'));
			return;
		}
		const period = cycleOn(schedule, day)?.key;
		if (period === undefined) {
			toast.error(ctx.t('component.error'));
			return;
		}
		create({
			entity_id: companyId,
			pay_group_id: group.id,
			period,
			kind: 'OFF_CYCLE',
			payslips: named.flatMap((stint) =>
				stint.employee_id == null
					? []
					: [{ employee_id: stint.employee_id.id, employment_id: stint.id, entity_id: companyId }]
			),
			// the run names what it pays, each at the revision read
			adhoc: entries.flatMap(({ id, revision, catalog_code }) =>
				what.includes(catalog_code) ? [{ id, revision }] : []
			)
		});
	};
</script>

{#snippet groupPicker(prefix: string)}
	{#if groups.length !== 1}
		{@const id = `${prefix}-pay-group`}
		<FieldControl {id} label={ctx.t('app.payroll.pay_group')}>
			<Combobox
				{id}
				class="w-full"
				options={groupOptions}
				value={group?.id ?? null}
				placeholder={ctx.t('app.payroll.pay_group')}
				on_change={(next) => {
					chosen = next;
					cycle = null;
				}}
			/>
		</FieldControl>
	{/if}
{/snippet}
{#snippet onCycle()}
	<Grid minimum="compact" gap="sm">
		{@render groupPicker('on-cycle')}
		{#if taken !== undefined && cycles.length === 0}
			<p role="status" class="col-span-full text-sm text-muted-foreground">
				{ctx.t('app.payroll.no_open_cycle')}
			</p>
		{:else}
			<FieldControl id="payroll-run-period" label={ctx.t('app.payroll.period')}>
				<Combobox
					id="payroll-run-period"
					class="w-full"
					options={cycles}
					value={cycle}
					placeholder={ctx.t('app.payroll.period')}
					on_change={(next) => (cycle = next)}
				/>
			</FieldControl>
			<Button
				class="col-span-full"
				disabled={saving || cycle === null || group === undefined}
				onclick={runOnCycle}
			>
				{ctx.t('app.payroll.create_run')}
			</Button>
		{/if}
	</Grid>
{/snippet}
{#snippet offCycleForm()}
	<Grid minimum="compact" gap="sm">
		{@render groupPicker('off-cycle')}
		<FieldControl
			id="payroll-run-people"
			label={ctx.t('app.payroll.adhoc_people')}
			help={ctx.t('app.payroll.off_cycle_pays')}
		>
			<Combobox
				id="payroll-run-people"
				multiple
				class="w-full"
				options={people}
				value={who}
				placeholder={ctx.t('app.payroll.adhoc_people')}
				on_change={(next) => (who = [...next])}
			/>
		</FieldControl>
		{#if items.length > 0}
			<FieldControl id="payroll-run-items" label={ctx.t('app.payroll.adhoc_items')}>
				<Combobox
					id="payroll-run-items"
					multiple
					class="w-full"
					options={items}
					value={what}
					placeholder={ctx.t('app.payroll.adhoc_items')}
					on_change={(next) => (what = [...next])}
				/>
			</FieldControl>
		{/if}
		<Button
			class="col-span-full"
			disabled={saving || named.length === 0 || group === undefined}
			onclick={runOffCycle}
		>
			{ctx.t('app.payroll.create_run')}
		</Button>
	</Grid>
{/snippet}
<Sheet bind:open title={ctx.t('v2.create_run')}>
	<Tabs
		tabs={[
			{ name: 'on_cycle', title: ctx.t('v2.on_cycle'), body: onCycle },
			{ name: 'off_cycle', title: ctx.t('v2.off_cycle'), body: offCycleForm }
		]}
	/>
</Sheet>
