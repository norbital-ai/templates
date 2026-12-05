import { custom_field } from '@norbital-ai/fuselage';

export default custom_field({
	description:
		'Co-located 3D BIM IFC element anchor: expressID, element name, GlobalId, 3D point coordinates, and saved camera viewpoint.',
	shape: {
		kind: 'object',
		fields: {
			express_id: { kind: 'int' },
			element_name: { kind: 'text' },
			global_id: { kind: 'text', optional: true },
			x: { kind: 'number', optional: true },
			y: { kind: 'number', optional: true },
			z: { kind: 'number', optional: true },
			camera_x: { kind: 'number', optional: true },
			camera_y: { kind: 'number', optional: true },
			camera_z: { kind: 'number', optional: true }
		}
	},
	validate: (value) => {
		const pointCount = [value.x, value.y, value.z].filter((c) => c != null).length;
		if (pointCount !== 0 && pointCount !== 3) {
			return '3D point coordinates (x, y, z) must be all set or all omitted.';
		}
		const camCount = [value.camera_x, value.camera_y, value.camera_z].filter(
			(c) => c != null
		).length;
		if (camCount !== 0 && camCount !== 3) {
			return '3D camera coordinates (camera_x, camera_y, camera_z) must be all set or all omitted.';
		}
		return undefined;
	}
});
