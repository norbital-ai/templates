<script lang="ts">
	/**
	 * A new payroll run for one pay group of the entity in scope. An on-cycle run names its group and cycle, begun or
	 * not: it is a draft until it is closed. An off-cycle run names people: it pays what their closed months still owe
	 * them, and the open ad hoc entries picked, and no salary.
	 */
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import type { WriteInput, Id } from '@norbital-ai/fuselage';
	import { Button, Combobox, FieldControl, format, Sheet, Tabs, use_act } from '@norbital-ai/ui';
	import { Grid } from '@norbital-ai/ui/layout';
	import { DateTime } from 'effect';
	import { jsonObject } from '../../../service/foundation/+service.js';
	import { cyclesIn } from '../../../data/model/payroll_run/service/pay_cycle.js';
	import { periodLabel } from '../../../lib/ui/format/period_label.js';
	import { pageLaws } from '../../../lib/ui/law.svelte.js';

	let {
		ctx,
		companyId,
		open = $bindable(false)
	}: {
		ctx: PageContext<'entity_hr_controller' | 'hr_controller' | 'hr_manager'>;
		companyId: Id<'entity'>;
		open?: boolean;
	} = $props();

	const today = ctx.clock().today;
	const payGroups = $derived(
		ctx.query.pay_group({
			name: 'row',
			where: { entity_id: { eq: companyId } },
			order_by: { name: 'asc' },
			limit: 100
		})
	);
	const entity = $derived(
		ctx.query.entity({ name: 'self_service', where: { id: { eq: companyId } }, limit: 1 })
	);
	const code = $derived(entity.current?.rows[0]?.settings_code);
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
	const groups = $derived(payGroups.current?.rows ?? []);
	let chosen = $state<Id<'pay_group'> | null>(null);
	const group = $derived(
		groups.find((row) => row.id === chosen) ?? (groups.length === 1 ? groups[0] : undefined)
	);
	const groupOptions = $derived(groups.map((row) => ({ value: row.id, label: row.name })));
	const schedule = $derived(jsonObject(group?.payment_schedule ?? {}));
	// the group's on-cycle runs: a cycle has one, and none is made before the last closed
	const runs = $derived.by(() => {
		if (group === undefined) return null;
		// fuselage-check:allow page-read-waterfall -- the pay group is the company's only one or HR's choice, known once they are read
		return ctx.query.payroll_run({
			name: 'payroll',
			where: { pay_group_id: { eq: group.id }, kind: { eq: 'ON_CYCLE' } },
			order_by: { period: 'desc' },
			// fuselage-check:allow page-read-limit -- one pay group's cycles: the months offered are those none of them is of
			limit: 1000
		});
	});
	const taken = $derived(runs?.current?.rows);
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
	const listed = $derived.by(() => {
		if (!open || group === undefined) return null;
		// fuselage-check:allow page-read-waterfall -- the pay group is the company's only one or HR's choice, known once they are read
		return ctx.query.employment({
			name: 'names',
			where: {
				entity_id: { eq: companyId },
				terms: { some: { pay_group_id: { eq: group.id } } }
			},
			omit: ['entity_id', 'terms'],
			order_by: { employee_number: 'asc' },
			// fuselage-check:allow page-read-limit -- everyone the pay group has paid is a choice, a person once however many stints
			limit: 10000
		});
	});
	const unpaid = $derived.by(() => {
		if (!open || group === undefined) return null;
		// fuselage-check:allow page-read-waterfall -- the codes are those of the company's law, which its own row names
		return ctx.query.adhoc_catalog_entry({
			name: 'open',
			where: {
				employment_id: { is: { entity_id: { eq: companyId } } },
				payroll_run_id: { is_null: true },
				catalog_code: { in: [...offCycleCodes.keys()] }
			},
			omit: ['payroll_run_id'],
			// fuselage-check:allow page-read-limit -- every unpaid entry of the company is a choice
			limit: 10000
		});
	});
	let who = $state<string[]>([]);
	let what = $state<string[]>([]);
	const stints = $derived(listed?.current?.rows ?? []);
	// a person once, however many stints they had here
	const people = $derived(
		[...Map.groupBy(stints, (stint) => stint.employee_id?.id)].flatMap(([id, theirs]) =>
			id === undefined
				? []
				: [
						{
							value: id,
							label: `${theirs[0]?.employee_id?.name ?? ''} (${theirs.map((stint) => stint.employee_number).join(', ')})`
						}
					]
		)
	);
	const named = $derived(people.flatMap(({ value }) => (who.includes(value) ? [value] : [])));
	const entries = $derived(
		(unpaid?.current?.rows ?? []).filter((row) =>
			stints.some(
				(stint) => stint.id === row.employment_id?.id && who.includes(stint.employee_id?.id ?? '')
			)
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
	const create = (row: WriteInput<'payroll_run.create'>[number]) =>
		creation.run(ctx.create.payroll_run([row]), {
			then: (outcome) => {
				if (outcome.kind !== 'committed') return;
				open = false;
				const created = outcome.records.find((r) => r.model === 'payroll_run');
				if (created) ctx.open('payroll_run', created.id);
			}
		});
	const runOnCycle = () => {
		if (cycle !== null && group !== undefined)
			create({ entity_id: companyId, pay_group_id: group.id, period: cycle, kind: 'ON_CYCLE' });
	};
	const runOffCycle = () => {
		if (named.length === 0 || group === undefined) return;
		// the run's period is the server's: the one its people are paid in
		create({
			entity_id: companyId,
			pay_group_id: group.id,
			kind: 'OFF_CYCLE',
			people: named,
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
