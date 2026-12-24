import { Effect } from 'effect';

/** The files a person chooses, none when they cancel. The chooser goes with its fiber. */
export const chooseFiles = (accept: string, multiple = false) =>
	Effect.callback<File[]>((resume) => {
		const input = document.createElement('input');
		input.type = 'file';
		input.accept = accept;
		input.hidden = true;
		input.multiple = multiple;
		const done = () => {
			const files = Array.from(input.files ?? []);
			input.remove();
			resume(Effect.succeed(files));
		};
		input.addEventListener('change', done, { once: true });
		input.addEventListener('cancel', done, { once: true });
		document.body.append(input);
		input.click();
		return Effect.sync(() => input.remove());
	});
