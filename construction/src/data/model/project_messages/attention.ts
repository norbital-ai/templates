import type { Id, Row, Where } from '@norbital-ai/fuselage';

const UNHEARD: readonly Row<'project_messages'>['transcription'][] = ['failed', 'unavailable'];

/** The messages someone must act on: no project was found, the voice note was not heard, or no updates were extracted. */
export const needsAttention: Where<'project_messages'> = {
	classification: { ne: 'ignored' },
	or: [
		{ classification: { eq: 'review' }, project_id: { is_null: true } },
		{ transcription: { in: UNHEARD } },
		{ extraction_status: { eq: 'failed' } }
	]
};

/**
 * What files a message again: its voice note is heard again if it was not, then its project's updates are extracted, or
 * it is routed afresh while it has none. `null` when there is nothing to run again.
 */
export function refile(
	message: Pick<Row<'project_messages'>, 'transcription' | 'recording'> & {
		readonly project_id: Id<'projects'> | { readonly id: Id<'projects'> } | null;
	}
) {
	const unheard = message.recording != null && UNHEARD.includes(message.transcription);
	if (message.project_id !== null)
		return {
			...(unheard ? { transcription: 'pending' as const } : {}),
			classification: 'useful' as const,
			extraction_status: 'pending' as const
		};
	return unheard ? { transcription: 'pending' as const, classification: 'pending' as const } : null;
}
