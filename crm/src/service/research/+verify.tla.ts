// Direct-import formal verification of research citation deduplication, renumbering, parsing, and use-case splitting.
import { assembleResearch, linkCitations, parseResearch, parseUseCase } from './+service.ts';

type CitationCase = 'duplicate_urls' | 'distinct_urls' | 'empty_raw';

let citationCase: CitationCase = 'duplicate_urls';

export function setCitationCase(next: CitationCase) {
	citationCase = next;
}

/** Assembled research deduplicates URLs, renumbers sequentially, and round-trips through parseResearch and linkCitations. */
export function researchCitationsRoundTripSound() {
	if (citationCase === 'empty_raw') {
		const empty = parseResearch(null);
		return empty.markdown === '' && empty.references.length === 0;
	}
	const sources =
		citationCase === 'duplicate_urls'
			? [
					{ url: 'https://www.example.com/a', title: 'Source A' },
					{ url: 'https://www.example.com/a', title: 'Source A dup' }
				]
			: [
					{ url: 'https://www.example.com/a', title: 'Source A' },
					{ url: 'https://www.example.com/b', title: 'Source B' }
				];
	const assembled = assembleResearch({
		findings: 'Overview. Strong marine presence [1] and fleet [2].',
		use_cases: ['Fleet Ops: Track vessels [2]', 'Dispatch — Sync crews [1]'],
		sources
	});
	const expectedCount = citationCase === 'duplicate_urls' ? 1 : 2;
	if (assembled.sources.length !== expectedCount) return false;

	const parsed = parseResearch(assembled.research);
	if (parsed.references.length !== expectedCount) return false;
	if (!parsed.markdown.includes('[[1]](#hq-ref-1)')) return false;
	if (linkCitations('See [1] and [9]', parsed.byNumber) !== 'See [[1]](#hq-ref-1) and [9]')
		return false;

	const uc1 = parseUseCase(assembled.use_cases[0] ?? '');
	const uc2 = parseUseCase(assembled.use_cases[1] ?? '');
	return uc1.title === 'Fleet Ops' && uc2.title === 'Dispatch';
}
