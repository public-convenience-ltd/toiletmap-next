/**
 * Submits a `<form data-autosubmit="search">` shortly after its `search` field stops changing,
 * and clears it from a `[data-clear-search]` button. Used by the user statistics page.
 */
const DELAY_MS = 350;

for (const form of document.querySelectorAll<HTMLFormElement>('form[data-autosubmit="search"]')) {
  const input = form.querySelector<HTMLInputElement>('input[name="search"]');
  if (!input) continue;
  let timer: number | undefined;
  input.addEventListener("input", () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      if (input.value.trim().length === 0 && !form.dataset.allowEmpty) return;
      form.requestSubmit();
    }, DELAY_MS);
  });

  form.querySelector("[data-clear-search]")?.addEventListener("click", (event) => {
    event.preventDefault();
    input.value = "";
    form.querySelector('input[name="page"]')?.setAttribute("value", "1");
    form.requestSubmit();
  });
}

export {};
