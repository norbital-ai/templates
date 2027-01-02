<script lang="ts">
	/**
	 * HR's manual adjustment of a person's balance: signed days on a leave row's entitlement (hours on a row that counts
	 * in hours), or money on a claim row's limit, of the law in force on the date. One immutable ledger row; the ledger
	 * works out its window.
	 */
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { PlainDate, type Id } from '@norbital-ai/fuselage';
	import {
		Button,
		Combobox,
		Editor,
		FieldControl,
		Input,
		SegmentedControl,
		Sheet,
		Textarea,
		use_act
	} from '@norbital-ai/ui';
	import { Cluster, Column, Grid, Stack } from '@norbital-ai/ui/layout';
	import { isJsonObject, type JsonObject } from '../../../service/foundation/+service.js';
	import { pageLaws } from '../../../lib/ui/law.svelte.js';

	let {
		ctx,
		employeeId,
		balanceId,
		onclose
	}: {
		ctx: PageContext<'entity_hr_controller' | 'hr_controller'>;
		employeeId: Id<'employee_profile'>;
		balanceId: Id<'employee_balance'>;
		onclose: () => void;
	} = $props();
	const t = ctx.t;
	const clock = ctx.clock('day');
	let date = $state<PlainDate>(clock.today);
	const PLAIN = new Intl.NumberFormat('en', { useGrouping: false, maximumFractionDigits: 20 });
	let chosen = $state<string | null>(null);
	let operation = $state<'ADD' | 'DEDUCT'>('ADD');
	let amountText = $state('');
	let note = $state('');
	const adjustment = use_act(ctx);
	const saving = $derived(adjustment.pending);
	const stints = ctx.query.employment({
		name: 'chain',
		where: { employee_id: { eq: employeeId } },
		omit: ['employee_id'],
		// fuselage-check:allow page-read-limit -- one person's stints, few in a working life
		limit: 1000
	});
	// fuselage-check:allow page-read-waterfall -- the laws are those of the companies the person's stints name
	const laws = pageLaws(ctx, () => [
		...new Set((stints.current?.rows ?? []).flatMap((row) => row.entity_id?.settings_code ?? []))
	]);
	/** The law of the stint covering the date: its rows are the ones a balance can be adjusted on. */
	const law = $derived.by(() => {
		const day = String(date);
		const stint = (stints.current?.rows ?? []).find(
			(row) =>
				String(row.effective_range.from) <= day &&
				(row.effective_range.to == null || day <= String(row.effective_range.to))
		);
		return laws.on(stint?.entity_id?.settings_code, day);
	});
	const optionsOf = (family: 'leave' | 'claim', group: string) =>
		(law?.rows[`${family}_catalog`] ?? [])
			.map((row) => ({
				value: `${family}:${String(row.code)}`,
				label: String(row.code),
				...(typeof row.description === 'string' ? { description: row.description } : {}),
				group
			}))
			.toSorted((one, other) => one.label.localeCompare(other.label));
	const options = $derived([
		...optionsOf('leave', t('balance.leave')),
		...optionsOf('claim', t('balance.claim'))
	]);
	const unitOf = (row: JsonObject | undefined) => {
		const lookup = row?.lookup;
		return isJsonObject(lookup) ? lookup.unit : undefined;
	};
	const account = $derived(chosen?.startsWith('claim:') ? 'claim' : 'leave');
	/** A leave row counts in days, or in hours where its lookup says so. */
	const unit = $derived(
		account === 'claim'
			? 'MONEY'
			: unitOf(law?.rows.leave_catalog.find((row) => `leave:${String(row.code)}` === chosen)) ===
				  'HOUR'
				? 'HOUR'
				: 'DAY'
	);
	const amount = $derived.by(() => {
		const normalized = amountText.trim().replace(',', '.');
		if (normalized === '') return null;
		const parsed = Number(normalized);
		return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
	});
	const valid = $derived(
		chosen !== null &&
			options.some((option) => option.value === chosen) &&
			amount !== null &&
			amount > 0 &&
			(unit !== 'DAY' || Number.isInteger(amount * 2)) &&
			note.trim() !== ''
	);
	function save() {
		if (!valid || chosen === null || amount === null) return;
		adjustment.run(
			ctx.create.ledger_entry([
				{
					balance_id: balanceId,
					operation,
					account,
					code: chosen.slice(chosen.indexOf(':') + 1),
					measure: account === 'claim' ? 'limit' : 'entitled',
					amount: PLAIN.format(amount),
					unit,
					effective_on: date,
					note: note.trim()
				}
			]),
			{
				saved: t('balance.adjusted'),
				then: (outcome) => {
					if (outcome.kind === 'committed') onclose();
				}
			}
		);
	}
</script>

<Sheet open title={t('balance.adjust')} on_open_change={(open) => !open && onclose()}>
	<Stack gap="md">
		<p class="text-muted-foreground text-sm">{t('balance.adjust_help')}</p>
		<Grid minimum="compact">
			<FieldControl id="balance-adjust-date" label={t('balance.date')}>
				<Editor
					{ctx}
					id="balance-adjust-date"
					name="effective_on"
					kind={{ kind: 'date' }}
					value={date}
					disabled={saving}
					on_change={(next) => next != null && (date = PlainDate.unsafe(String(next)))}
				/>
			</FieldControl>
			<FieldControl id="balance-adjust-row" label={t('balance.row')}>
				<Combobox
					id="balance-adjust-row"
					{options}
					value={chosen}
					disabled={saving}
					status={stints.loading || laws.loading ? 'loading' : 'idle'}
					on_change={(next) => (chosen = next)}
				/>
			</FieldControl>
			<FieldControl id="balance-adjust-operation" label={t('balance.operation')}>
				<SegmentedControl
					id="balance-adjust-operation"
					label={t('balance.operation')}
					options={[
						{ value: 'ADD', label: t('balance.operation_add') },
						{ value: 'DEDUCT', label: t('balance.operation_deduct') }
					]}
					value={operation}
					disabled={saving}
					on_change={(next) => (operation = next)}
				/>
			</FieldControl>
			<FieldControl
				id="balance-adjust-amount"
				label={unit === 'MONEY'
					? t('balance.money')
					: unit === 'HOUR'
						? t('balance.hours')
						: t('balance.days')}
			>
				<Input
					id="balance-adjust-amount"
					type="text"
					inputmode="decimal"
					enterkeyhint="done"
					autocomplete="off"
					value={amountText}
					disabled={saving}
					placeholder={unit === 'DAY' ? '0.5' : '0'}
					oninput={(event) => {
						const raw = event.currentTarget.value.replace(/-/g, '');
						amountText = raw;
					}}
				/>
			</FieldControl>
			<Column span="all">
				<FieldControl id="balance-adjust-note" label={t('balance.note')} wide>
					<Textarea id="balance-adjust-note" bind:value={note} disabled={saving} />
				</FieldControl>
			</Column>
		</Grid>
	</Stack>
	{#snippet footer()}
		<Cluster gap="sm" justify="end" class="w-full">
			<Button variant="outline" disabled={saving} onclick={onclose}>{t('component.cancel')}</Button>
			<Button disabled={saving || !valid} onclick={save}>{t('balance.adjust')}</Button>
		</Cluster>
	{/snippet}
</Sheet>
