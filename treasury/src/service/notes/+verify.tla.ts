// Direct-import formal verification of Treasury structured bilingual note codec (`./+service.ts`).
import { appendNote, decodeNotes, encodeNote, type NoteKey } from './+service.ts';

type KeyChoice = 'notes.form_filled' | 'notes.advice_rate_differs';

let stored = '';
let count = 0;

export function addEncodedNote(key: KeyChoice, withValues: boolean) {
	if (count >= 3) return;
	const note = withValues ? encodeNote(key, { rate: '5.25' }) : encodeNote(key);
	stored = appendNote(stored, note);
	count += 1;
}

/** Appending notes is idempotent (no duplicate lines) and every encoded note decodes through the translator. */
export function notesCodecSound() {
	const rawLines = stored === '' ? [] : stored.split('\n');
	if (new Set(rawLines).size !== rawLines.length) return false;
	const decoded = decodeNotes(stored, (k: NoteKey | string, vals) =>
		vals === undefined ? k : `${k}:${Object.values(vals).join(',')}`
	);
	return decoded.length === rawLines.length;
}
