/**
 * Associate a table's scroll hint with its focusable scroll region only while
 * the table actually overflows horizontally. The hint is shown/hidden by a
 * container query in app.css; this keeps the ARIA description in sync with
 * real overflow so hidden hints never leak into the accessibility tree.
 */
export function scrollAffordance(node: HTMLElement) {
	const describedBy = 'aria-describedby';
	const hint = node.querySelector<HTMLElement>(':scope > .table-scroll-hint');
	const wrap = node.querySelector<HTMLElement>(':scope > .table-wrap');
	const hintId = hint?.id;
	if (!wrap || !hintId) return;

	const sync = () => {
		if (wrap.scrollWidth > wrap.clientWidth) {
			wrap.setAttribute(describedBy, hintId);
		} else {
			wrap.removeAttribute(describedBy);
		}
	};

	sync();

	const resizeObserver = new ResizeObserver(sync);
	resizeObserver.observe(wrap);
	const table = wrap.querySelector('table');
	if (table) resizeObserver.observe(table);

	const mutationObserver = new MutationObserver(sync);
	mutationObserver.observe(wrap, { childList: true, subtree: true, characterData: true });

	return {
		destroy() {
			resizeObserver.disconnect();
			mutationObserver.disconnect();
			wrap.removeAttribute(describedBy);
		}
	};
}
