/** @jsxImportSource hono/jsx/dom */

/**
 * Loading, error, and empty state views for the Loos table
 */

import { Button, Icon, Notice } from "../../../../components/ds";

type LoosTableStatesProps = {
  state: "loading" | "error" | "empty" | "data";
  onRetry?: () => void;
};

export function LoosTableStates({ state, onRetry }: LoosTableStatesProps) {
  if (state === "loading") {
    return (
      <output class="admin-loading" data-loos-table-loading aria-live="polite">
        <Icon icon="spinner" spin size="medium" />
        <span>Loading toilets…</span>
      </output>
    );
  }

  if (state === "error") {
    return (
      <Notice
        tone="error"
        title="We couldn’t load the toilets right now"
        data-loos-table-error=""
        actions={
          onRetry && (
            <Button variant="secondary" data-loos-retry="" onClick={onRetry}>
              Try again
            </Button>
          )
        }
      >
        <p>Check your filters or try again.</p>
      </Notice>
    );
  }

  if (state === "empty") {
    return (
      <output class="admin-empty" data-loos-table-empty aria-live="polite">
        <Icon icon="magnifying-glass" size="large" />
        <strong class="admin-empty__title">No toilets match these filters</strong>
        <span>Try a different search, or reset the filters.</span>
      </output>
    );
  }

  return null;
}
