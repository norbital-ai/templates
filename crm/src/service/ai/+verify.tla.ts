// Direct-import formal verification of prompt capping, action normalization, and deterministic transcript formatting.
import {
	bounded,
	cap,
	normalizeActionTitle,
	PROMPT_MAX,
	transcriptMarkdown,
	transcriptPrompt
} from './+service.ts';

type SpeakerMode = 'same_speaker' | 'alternating';
type TimeMode = 'sub_hour' | 'over_hour';

let speakerMode: SpeakerMode = 'same_speaker';
let timeMode: TimeMode = 'sub_hour';

export function setTranscriptCase(sm: SpeakerMode, tm: TimeMode) {
	speakerMode = sm;
	timeMode = tm;
}

/** Prompt helpers obey ceilings, normalize titles idempotently, and merge consecutive speaker turns cleanly. */
export function aiPromptAndTranscriptSound() {
	if (cap('short', 20) !== 'short') return false;
	if (!cap('a'.repeat(30), 20).endsWith('…[cut]')) return false;
	const norm = normalizeActionTitle('  Send   Proposal  ');
	if (norm !== 'send proposal' || normalizeActionTitle(norm) !== norm) return false;

	const sec = bounded([
		{ title: 'Empty', items: [] },
		{ title: 'Notes', items: ['Line one', 'Line two'] }
	]);
	if (sec.includes('Empty') || !sec.includes('## Notes') || sec.length > PROMPT_MAX) return false;

	const start = timeMode === 'over_hour' ? 3665 : 65;
	const segments = [
		{ speaker: 'S1', start, end: start + 5, text: 'Hello' },
		{
			speaker: speakerMode === 'same_speaker' ? 'S1' : 'S2',
			start: start + 5,
			end: start + 10,
			text: 'World'
		}
	];
	const names = { S1: 'Alice', S2: 'Bob' };
	const md = transcriptMarkdown(segments, names);
	const promptText = transcriptPrompt(segments, names);
	const expectedStamp = timeMode === 'over_hour' ? '1:01:05' : '1:05';
	if (!md.includes(`[${expectedStamp}] Alice:`)) return false;
	const promptLines = promptText.split('\n');
	return speakerMode === 'same_speaker'
		? promptLines.length === 1 && promptText.includes('Hello World')
		: promptLines.length === 2;
}
