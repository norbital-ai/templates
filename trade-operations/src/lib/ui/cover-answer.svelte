<script lang="ts">
	// What the projection says of one delivery: reserved, OK and what it leans on, short and until when, or unknown.
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Badge } from '@norbital-ai/ui';
	import { answerText, answerTone } from '../cover.js';
	import type { Answer } from '../../service/projection/+service.js';

	let {
		ctx,
		answer,
		unit
	}: {
		ctx: PageContext;
		answer: Answer;
		/** The stock's unit, in which a shortage is counted. */
		unit: string | null;
	} = $props();
</script>

<Badge inline variant={answerTone(answer)}>{answerText(ctx, answer, unit)}</Badge>
