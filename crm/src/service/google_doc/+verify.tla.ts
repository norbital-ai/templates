// Direct-import formal verification of Google Docs URL canonicalization and write validation.
import { editorOf, wrongLink } from './+service.ts';

type LinkProbe = 'valid_view' | 'short_id' | 'other_host' | 'null_value';

let linkProbe: LinkProbe = 'valid_view';

export function setLinkProbe(next: LinkProbe) {
	linkProbe = next;
}

/** Only canonical Google Docs document links produce `/edit` URLs, and invalid non-null writes are caught. */
export function googleDocLinkValidationSound() {
	const raw =
		linkProbe === 'valid_view'
			? 'https://docs.google.com/document/d/1234567890abcdefghij123/view?usp=sharing'
			: linkProbe === 'short_id'
				? 'https://docs.google.com/document/d/short/edit'
				: linkProbe === 'other_host'
					? 'https://evil.example/document/d/1234567890abcdefghij123'
					: null;
	const idx = wrongLink([{ set: { google_doc: null } }, { set: { google_doc: raw } }]);
	if (raw === null) return idx === -1;
	const editor = editorOf(raw);
	if (linkProbe === 'valid_view') {
		return (
			editor === 'https://docs.google.com/document/d/1234567890abcdefghij123/edit' && idx === -1
		);
	}
	return editor === null && idx === 1;
}
