/**
 * Waits one turn of the event loop, with no real delay: promise chains already under way (a
 * stubbed `fetch` and its `.json()`) and 0 ms timers queued before this call run first. Call it
 * inside `act()` when the check reads what was rendered: outside it, Preact renders on a later
 * task. With fake timers on, use `vi.advanceTimersByTimeAsync` instead.
 */
export const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
