// Direct-import formal verification of BIM config bounds, size bands, continuity classes, service aliases, and densities.
import {
	createServiceMatcher,
	defaultContinuityForClass,
	materialDensityOf,
	resolveBimConfig,
	snapSizeBandLabel
} from './+service.ts';

type SizeProbe = 0 | 20 | 75 | 600;
type IfcProbe = 'IFCPIPESEGMENT' | 'IFCWALL' | 'IFCDOOR' | 'IFCREINFORCINGBAR';

let sizeProbe: SizeProbe = 75;
let ifcProbe: IfcProbe = 'IFCPIPESEGMENT';

export function setBimConfigCase(sp: SizeProbe, ip: IfcProbe) {
	sizeProbe = sp;
	ifcProbe = ip;
}

/** BIM config clamps bounds, snaps size bands monotonically, resolves aliases, and maps IFC continuity/densities cleanly. */
export function bimConfigSound() {
	const cfg = resolveBimConfig({
		min_confidence: '5.0',
		size_bands_mm: [100, 20, 50],
		material_densities: { copper: 8960, steel: 7850 }
	});
	if (cfg.min_confidence !== 0.99) return false;
	if (cfg.size_bands_mm[0] !== 20 || cfg.size_bands_mm[2] !== 100) return false;

	const matchService = createServiceMatcher(cfg);
	if (matchService('Chilled Water Pipe') !== 'chilled_water') return false;

	const band = snapSizeBandLabel(sizeProbe === 0 ? null : sizeProbe, [20, 50, 100]);
	if (sizeProbe === 0 && band !== null) return false;
	if (sizeProbe === 20 && band !== '<=20mm') return false;
	if (sizeProbe === 75 && band !== '51-100mm') return false;
	if (sizeProbe === 600 && band !== '>100mm') return false;

	const cont = defaultContinuityForClass(ifcProbe);
	if (ifcProbe === 'IFCPIPESEGMENT' && cont !== 'contiguous_linear') return false;
	if (ifcProbe === 'IFCWALL' && cont !== 'contiguous_planar') return false;
	if (ifcProbe === 'IFCDOOR' && cont !== 'discontiguous') return false;

	const density = materialDensityOf(
		ifcProbe === 'IFCPIPESEGMENT' ? ['Copper Pipe'] : [],
		ifcProbe,
		cfg
	);
	if (ifcProbe === 'IFCREINFORCINGBAR' && density !== 7850) return false;
	if (ifcProbe === 'IFCPIPESEGMENT' && density !== 8960) return false;
	return true;
}
