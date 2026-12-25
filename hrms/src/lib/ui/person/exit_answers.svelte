<script lang="ts" module>
	import { PlainDate } from '@norbital-ai/fuselage';
	import { EXIT_GROUNDS } from '../../../data/model/employee_profile/service/person.js';

	/** What HR answers of an exit, wherever one is recorded or shown. */
	export type ExitAnswers = {
		readonly ground?: (typeof EXIT_GROUNDS)[number] | null | undefined;
		readonly encash_leave?: boolean | null | undefined;
		readonly final_pay_due_on?: PlainDate | null | undefined;
		readonly reason?: string | null | undefined;
	};
	const MISCONDUCT = 'MISCONDUCT_DISMISSAL' satisfies (typeof EXIT_GROUNDS)[number];
	/** Each answer's label and its standing help. */
	const TEXT = {
		ground: ['contract.exit_ground', 'contract.exit_ground_help'],
		encash_leave: ['contract.encash_leave', 'contract.encash_leave_help'],
		final_pay_due_on: ['contract.final_pay_due', 'contract.final_pay_due_help'],
		reason: ['contract.reason', 'contract.reason_help']
	} as const;
</script>

<script lang="ts" generics="T extends ExitAnswers">
	/**
	 * An exit's answers as fields of the form around them: the ground, whether the leave left is paid out, the day final
	 * pay is due and the reason. Terminate asks them, a transfer to a company under another law asks them (it words the
	 * reason itself), and the Contract tab shows them under the last day.
	 */
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Editor, FieldControl, Show, type Kind, type Value } from '@norbital-ai/ui';
	import { Column } from '@norbital-ai/ui/layout';

	let {
		ctx,
		id,
		value,
		on_change,
		disabled = false,
		readonly = false,
		reason = true,
		leave
	}: {
		ctx: PageContext;
		/** What the fields' ids begin with. */
		id: string;
		value: T;
		on_change: (next: T) => void;
		disabled?: boolean;
		readonly?: boolean;
		reason?: boolean;
		/** What becomes of the leave that is left, said under its switch in place of the standing help. */
		leave?: string;
	} = $props();
</script>

<!-- named as the stint's field, so a ground reads in the words of `models.employment.fields.ending.ground.*` -->
{#snippet field(name: keyof typeof TEXT, kind: Kind, shown: Value, set: (next: Value) => T)}
	<FieldControl
		id="{id}-{name}"
		label={ctx.t(TEXT[name][0])}
		help={name === 'encash_leave' && leave !== undefined ? leave : ctx.t(TEXT[name][1])}
		wide={name === 'reason'}
		{readonly}
	>
		{#if readonly}
			<Show {ctx} readonly id="{id}-{name}" name="ending.{name}" {kind} value={shown} />
		{:else}
			<Editor
				{ctx}
				id="{id}-{name}"
				name="ending.{name}"
				{kind}
				value={shown}
				{disabled}
				on_change={(next) => on_change(set(next))}
			/>
		{/if}
	</FieldControl>
{/snippet}

{@render field(
	'ground',
	{ kind: 'enum', values: [...EXIT_GROUNDS] },
	value.ground ?? null,
	(next) => {
		const ground = EXIT_GROUNDS.find((one) => one === next) ?? null;
		// a dismissal for misconduct starts with the pay-out off, any other ground with it on: HR's switch decides
		const usual = ground !== MISCONDUCT;
		return {
			...value,
			ground,
			...(usual === (value.ground !== MISCONDUCT) ? {} : { encash_leave: usual })
		};
	}
)}
{@render field('encash_leave', { kind: 'bool' }, value.encash_leave !== false, (next) => ({
	...value,
	encash_leave: next === true
}))}
{@render field(
	'final_pay_due_on',
	{ kind: 'date', optional: true },
	value.final_pay_due_on ?? null,
	(next) => ({ ...value, final_pay_due_on: next == null ? null : PlainDate.unsafe(String(next)) })
)}
{#if reason}
	<Column span="all">
		{@render field('reason', { kind: 'text', optional: true }, value.reason ?? null, (next) => ({
			...value,
			reason: next == null ? null : String(next)
		}))}
	</Column>
{/if}
