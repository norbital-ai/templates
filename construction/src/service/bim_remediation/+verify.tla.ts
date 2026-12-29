// Direct-import formal verification of BIM compliance finding resolution classification (`./+service.ts`).
import { classifyFindingResolution } from './+service.ts';
import type { SopMetric } from '../bim_schema/+service.ts';

type MetricCase =
	| 'none'
	| 'proxy_ratio_pct'
	| 'duplicate_count'
	| 'mep_untagged_pct'
	| 'required_service'
	| 'sgpset_coverage_pct'
	| 'required_property'
	| 'min_classified_pct'
	| 'max_unmatched_count'
	| 'min_width_mm'
	| 'schema_version';

type TextHint = 'proxy' | 'unmatched' | 'geometry';

let metricCase: MetricCase = 'none';
let textHint: TextHint = 'geometry';

export function setFindingCase(m: MetricCase, hint: TextHint) {
	metricCase = m;
	textHint = hint;
}

const CLEANUP_SET = new Set<MetricCase>([
	'proxy_ratio_pct',
	'duplicate_count',
	'mep_untagged_pct',
	'required_service',
	'sgpset_coverage_pct',
	'required_property'
]);
const CLASS_SET = new Set<MetricCase>(['min_classified_pct', 'max_unmatched_count']);

/** Every compliance lint maps deterministically to cleanup, classification, or BIM revision, normalizing IFC classes. */
export function remediationClassificationExact() {
	const finding = {
		rule_code: 'R1',
		rule_name:
			textHint === 'proxy'
				? 'Proxy ratio check'
				: textHint === 'unmatched'
					? 'Unmatched items'
					: 'Door clearance width',
		status: 'fail',
		actual: textHint === 'geometry' ? '750mm' : '12%',
		expected: '0%'
	};

	const metric: SopMetric | null = metricCase === 'none' ? null : metricCase;
	const rule =
		metric === null
			? null
			: {
					metric,
					threshold_num: 0,
					ifc_classes: [' ifcWall ', '', 'ifcDoor']
				};

	const res = classifyFindingResolution(finding, rule);

	const expectedKind =
		metricCase !== 'none'
			? CLEANUP_SET.has(metricCase)
				? 'cleanup'
				: CLASS_SET.has(metricCase)
					? 'classification'
					: 'bim_revision'
			: textHint === 'proxy'
				? 'cleanup'
				: textHint === 'unmatched'
					? 'classification'
					: 'bim_revision';

	if (res.kind !== expectedKind) return false;
	if (res.requiresBimRevision !== (expectedKind === 'bim_revision')) return false;
	if (res.metric !== metric) return false;

	if (metric === null) return res.ifcClasses.length === 0;
	return (
		res.ifcClasses.length === 2 &&
		res.ifcClasses[0] === 'IFCWALL' &&
		res.ifcClasses[1] === 'IFCDOOR'
	);
}
