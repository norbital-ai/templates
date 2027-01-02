<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { format, Input, type Value } from '@norbital-ai/ui';
	import { watch_pre } from '@norbital-ai/ui/behaviors';
	import {
		displayUnit,
		isKgUnit,
		qtyToDisplay,
		qtyToStorage
	} from '../../service/quantities/+service.js';

	type CommonProps = {
		ctx: PageContext;
		value: Value;
		unit: string | null | undefined;
		id?: string;
		dense?: boolean;
	};
	type Props =
		| (CommonProps & {
				readonly: true;
				on_change?: never;
				disabled?: never;
				invalid?: never;
				aria_label?: never;
		  })
		| (CommonProps & {
				readonly?: false;
				on_change: (next: Value) => void;
				disabled?: boolean;
				invalid?: boolean;
				aria_label?: string;
		  });

	let props: Props = $props();

	const kg = $derived(isKgUnit(props.unit));
	const shownUnit = $derived(displayUnit(props.unit, props.ctx.locale));
	const maxDecimals = $derived(kg ? 6 : 3);
	const asText = (v: Value) => (v === null || v === undefined ? null : String(v));

	let text = $state('');
	let lastStorage: string | null | undefined;
	let lastUnit: string | null | undefined;

	watch_pre(
		() => [asText(props.value), props.unit] as const,
		([stored, currentUnit]) => {
			if (stored !== lastStorage || currentUnit !== lastUnit) {
				text = qtyToDisplay(stored, currentUnit) ?? '';
				lastStorage = stored;
				lastUnit = currentUnit;
			}
		}
	);

	function handleInput(raw: string) {
		if (props.readonly === true) return;
		const clean = raw.replace(/[^\d.]/g, '').replace(/(\..*)\./g, '$1');
		const [whole, fraction] = clean.split('.');
		text = fraction === undefined ? clean : `${whole ?? ''}.${fraction.slice(0, maxDecimals)}`;
		if (text === '') {
			lastStorage = null;
			lastUnit = props.unit;
			props.on_change(null);
			return;
		}
		if (/^\d+(\.\d+)?$/.test(text)) {
			const stored = qtyToStorage(text, props.unit);
			if (stored !== null) {
				lastStorage = stored;
				lastUnit = props.unit;
				props.on_change(stored);
			}
		}
	}

	const formattedReadonly = $derived.by(() => {
		const shown = qtyToDisplay(asText(props.value), props.unit);
		if (shown === null) return '—';
		const frac = shown.includes('.') ? Math.min(6, shown.split('.')[1]?.length ?? 0) : 0;
		const num = format({ kind: 'decimal', scale: frac }, shown, { locale: props.ctx.locale });
		return !props.dense && shownUnit ? `${num} ${shownUnit}` : num;
	});
</script>

{#if props.readonly === true}
	<span id={props.id} class="tabular-nums">{formattedReadonly}</span>
{:else}
	<div class="flex items-center gap-1.5">
		<Input
			id={props.id}
			type="text"
			inputmode="decimal"
			enterkeyhint="next"
			autocomplete="off"
			aria-label={props.aria_label}
			aria-invalid={props.invalid ? 'true' : undefined}
			class="min-w-0 flex-1 text-right tabular-nums"
			value={text}
			disabled={props.disabled ?? false}
			oninput={(event) => handleInput(event.currentTarget.value)}
		/>
		{#if !props.dense && shownUnit}
			<span class="shrink-0 text-xs font-medium text-muted-foreground">{shownUnit}</span>
		{/if}
	</div>
{/if}
