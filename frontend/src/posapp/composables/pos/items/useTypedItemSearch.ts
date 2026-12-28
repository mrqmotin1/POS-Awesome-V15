import { watch, type Ref } from "vue";

const TYPED_SEARCH_DELAY_MS = 250;
const TYPED_SEARCH_MIN_LENGTH = 2;

type TypedItemSearchArgs = {
	searchText: Ref<unknown>;
	isEnabled: () => boolean;
	searchItems: (
		_term: string,
		_options?: { serverFallbackDelayMs?: number },
	) => Promise<unknown> | unknown;
	delayMs?: number;
};

/**
 * Runs the catalog search for the text typed in the item box, so items that are
 * not loaded in the browser are found too. Clearing the box shows the normal
 * list again.
 */
export function useTypedItemSearch({
	searchText,
	isEnabled,
	searchItems,
	delayMs = TYPED_SEARCH_DELAY_MS,
}: TypedItemSearchArgs) {
	let timer: ReturnType<typeof setTimeout> | null = null;
	let searchActive = false;

	const cancel = () => {
		if (timer) {
			clearTimeout(timer);
			timer = null;
		}
	};

	const run = async (
		term: string,
		options?: { serverFallbackDelayMs?: number },
	) => {
		try {
			await searchItems(term, options);
		} catch (error) {
			console.error("Item search failed:", error);
		}
	};

	const stop = watch(searchText, (value) => {
		if (!isEnabled()) return;
		cancel();

		const term = String(value ?? "").trim();
		if (term.length < TYPED_SEARCH_MIN_LENGTH) {
			if (searchActive) {
				searchActive = false;
				void run("");
			}
			return;
		}

		timer = setTimeout(() => {
			timer = null;
			searchActive = true;
			// The typing delay is already over: ask the server at once.
			void run(term, { serverFallbackDelayMs: 0 });
		}, delayMs);
	});

	return {
		cleanup: () => {
			cancel();
			stop();
		},
	};
}
