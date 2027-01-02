<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { format, MoneyInput, type Value } from '@norbital-ai/ui';
	import { watch_pre } from '@norbital-ai/ui/behaviors';
	import {
		displayUnit,
		isKgUnit,
		priceToDisplay,
		priceToStorage
	} from '../../service/quantities/+service.js';

	type CommonProps = {
		ctx: PageContext;
		value: Value;
		unit: string | null | undefined;
		currency?: string;
		id?: string;
		dense?: boolean;
	};
	type Props =
		| (CommonProps & {
				readonly: true;
				on_change?: never;
				disabled?: never;
				invalid?: never;
		  })
		| (CommonProps & {
				readonly?: false;
				on_change: (next: Value) => void;
				disabled?: boolean;
				invalid?: boolean;
		  });

	let props: Props = $props();

	const kg = $derived(isKgUnit(props.unit));
	const shownUnit = $derived(displayUnit(props.unit, props.ctx.locale));
	const asText = (v: Value) => (v === null || v === undefined ? null : String(v));

	let displayValue = $state<Value>(null);
	let lastStorage: string | null | undefined;
	let lastUnit: string | null | undefined;

	watch_pre(
		() => [asText(props.value), props.unit] as const,
		([stored, currentUnit]) => {
			if (stored !== lastStorage || currentUnit !== lastUnit) {
				displayValue = priceToDisplay(stored, currentUnit);
				lastStorage = stored;
				lastUnit = currentUnit;
			}
		}
	);

	function handleChange(next: Value) {
		if (props.readonly === true) return;
		displayValue = next;
		const stored = next === null ? null : priceToStorage(String(next), props.unit);
		lastStorage = stored;
		lastUnit = props.unit;
		props.on_change(stored);
	}

	const formattedReadonly = $derived.by(() => {
		const shown = priceToDisplay(asText(props.value), props.unit);
		if (shown === null) return '—';
		const money = format({ kind: 'money' }, shown, {
			locale: props.ctx.locale,
			...(props.currency === undefined ? {} : { currency: props.currency })
		});
		return !props.dense && shownUnit ? `${money} / ${shownUnit}` : money;
	});
</script>

{#if props.readonly === true}
	<span id={props.id} class="tabular-nums">{formattedReadonly}</span>
{:else}
	<div class="flex items-center gap-1.5">
		<div class="min-w-0 flex-1">
			<MoneyInput
				ctx={props.ctx}
				{...props.id ? { id: props.id } : {}}
				value={displayValue}
				on_change={handleChange}
				{...props.currency ? { currency: props.currency } : {}}
				scale={kg ? 1 : 4}
				min={0}
				disabled={props.disabled ?? false}
				invalid={props.invalid ?? false}
			/>
		</div>
		{#if !props.dense && shownUnit}
			<span class="shrink-0 text-xs font-medium text-muted-foreground">/ {shownUnit}</span>
		{/if}
	</div>
{/if}
