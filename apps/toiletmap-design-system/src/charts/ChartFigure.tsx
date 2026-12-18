import type { ComponentChildren } from "preact";

interface ChartFigureProps {
  /** The chart's title, as a heading. */
  title: ComponentChildren;
  /** The heading's level. Default 3. */
  headingLevel?: 2 | 3 | 4;
  /** One sentence that says what the chart shows, for everyone who doesn't read the drawing. */
  summary?: ComponentChildren;
  /** The chart: rows, a legend, a line. */
  children: ComponentChildren;
  /** The same figures as a table, in a closed "Show as a table" disclosure. */
  table?: ComponentChildren;
  tableLabel?: ComponentChildren;
  /** How the chart is drawn (what the colours and the empty track mean), in a closed disclosure. */
  howToRead?: ComponentChildren;
  howToReadLabel?: ComponentChildren;
  /** Where the figures come from, before the date. */
  source?: ComponentChildren;
  /** When the figures were made: "Figures from 18 Dec 2026". */
  figuresFrom?: Date | string;
  class?: string;
}

const dateFormat = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "Europe/London",
});

/** A date as "18 Dec 2026" (UK time) with its machine-readable form, or null when unreadable. */
const figuresDate = (value: Date | string) => {
  const time = typeof value === "string" ? Date.parse(value) : value.getTime();
  if (Number.isNaN(time)) return null;
  return { iso: new Date(time).toISOString(), text: dateFormat.format(time) };
};

/**
 * A chart with everything that makes it readable without the drawing: a title, a one-sentence
 * summary, optional "How to read this chart" and "Show as a table" disclosures (`<details>`,
 * so no script), and the source and date of the figures. Server-rendered.
 */
const ChartFigure = ({
  title,
  headingLevel = 3,
  summary,
  children,
  table,
  tableLabel = "Show as a table",
  howToRead,
  howToReadLabel = "How to read this chart",
  source,
  figuresFrom,
  class: className,
}: ChartFigureProps) => {
  const Heading = `h${headingLevel}` as "h2" | "h3" | "h4";
  const date = figuresFrom == null ? null : figuresDate(figuresFrom);
  return (
    <figure class={`chart-figure${className ? ` ${className}` : ""}`}>
      <figcaption class="chart-figure__caption">
        <Heading class="chart-figure__title">{title}</Heading>
        {summary != null && <p class="chart-figure__summary">{summary}</p>}
      </figcaption>
      <div class="chart-figure__body">{children}</div>
      {howToRead != null && (
        <details class="chart-figure__details">
          <summary>{howToReadLabel}</summary>
          <div class="chart-figure__details-body">{howToRead}</div>
        </details>
      )}
      {table != null && (
        <details class="chart-figure__details">
          <summary>{tableLabel}</summary>
          <div class="chart-figure__details-body chart-figure__table">{table}</div>
        </details>
      )}
      {(source != null || date) && (
        <p class="chart-figure__source">
          {source}
          {source != null && date && " "}
          {date && (
            <>
              Figures from <time dateTime={date.iso}>{date.text}</time>.
            </>
          )}
        </p>
      )}
    </figure>
  );
};

export default ChartFigure;
