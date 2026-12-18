import { formatChange, formatCount, formatShare, splitShares } from "@toiletmap/viz";
import type { ComponentChildren } from "preact";
import {
  ChartFigure,
  ChartLegend,
  ProportionBar,
  ProportionList,
  ProportionRow,
  Sparkline,
  StatTile,
} from "toiletmap-design-system";
import styles from "./KitchenSink.module.css";

/**
 * The chart kit on the kitchen-sink page (/dev/components), with figures shaped like the real
 * dataset's. The wording here is only an example: each page words its own charts.
 */

const ACTIVE = 16176;
const VERIFIED = 1467;

/** One feature's answers among the toilets on the map. */
const FEATURES = [
  { name: "Gender neutral", yes: 1896, no: 2268 },
  { name: "Accessible", yes: 6754, no: 3102 },
  { name: "Free to use", yes: 9930, no: 1211 },
  { name: "RADAR key", yes: 2911, no: 3305 },
];

/** 30 days of toilets on the map, with two days not recorded. */
const TREND = Array.from({ length: 30 }, (_, day) =>
  day === 11 || day === 12 ? null : ACTIVE - 120 + day * 4 + (day % 5),
);

const LEGEND = [
  { role: "yes", label: "Yes" },
  { role: "no", label: "No" },
  { role: "empty", label: "No answer yet" },
] as const;

const FeatureRow = ({ name, yes, no }: (typeof FEATURES)[number]) => {
  const answered = yes + no;
  const [yesShare, noShare] = splitShares([yes, no]);
  return (
    <ProportionRow
      name={name}
      figure={formatShare(yes, answered)}
      segments={[
        { role: "yes", value: yes },
        { role: "no", value: no },
      ]}
    >
      <p>
        {formatCount(yes)} yes ({yesShare}%), {formatCount(no)} no ({noShare}%)
      </p>
      <p>
        Answer recorded for {formatShare(answered, ACTIVE)} of toilets ({formatCount(answered)} of{" "}
        {formatCount(ACTIVE)})
      </p>
      <ProportionBar segments={[{ role: "part", value: answered }]} total={ACTIVE} />
    </ProportionRow>
  );
};

/** Each example's label and body, for the page's own `Example` frame. */
export const chartExamples = (): Array<{ label: string; body: ComponentChildren }> => [
  {
    label: "ChartFigure with a legend, a ProportionList of yes/no bars and coverage meters",
    body: (
      <>
        <ChartFigure
          title="Features"
          summary={`Among the toilets with an answer, ${formatShare(1896, 1896 + 2268)} are gender neutral.`}
          howToRead={
            <p>
              Each bar splits the toilets with an answer into yes (navy) and no (grey). The bar
              under it shows how many toilets have an answer at all: the empty part is the toilets
              we don't know about yet.
            </p>
          }
          table={
            <table>
              <thead>
                <tr>
                  <th scope="col">Feature</th>
                  <th scope="col">Yes</th>
                  <th scope="col">No</th>
                  <th scope="col">No answer</th>
                </tr>
              </thead>
              <tbody>
                {FEATURES.map(({ name, yes, no }) => (
                  <tr key={name}>
                    <th scope="row">{name}</th>
                    <td>{formatCount(yes)}</td>
                    <td>{formatCount(no)}</td>
                    <td>{formatCount(ACTIVE - yes - no)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          }
          source="Toilets on the map."
          figuresFrom="2026-12-18T00:17:00.000Z"
        >
          <ChartLegend items={LEGEND} />
          <ProportionList aria-label="Toilets with each feature, among those with an answer">
            {FEATURES.map((feature) => (
              <FeatureRow key={feature.name} {...feature} />
            ))}
          </ProportionList>
        </ChartFigure>
      </>
    ),
  },

  {
    label: "ProportionRow as a meter (one part, the rest an empty track)",
    body: (
      <>
        <ProportionList aria-label="Verification">
          <ProportionRow
            name="Verified in the last year"
            figure={formatShare(VERIFIED, ACTIVE)}
            segments={[{ role: "part", value: VERIFIED }]}
            total={ACTIVE}
          >
            <p>
              {formatCount(VERIFIED)} of {formatCount(ACTIVE)}
            </p>
          </ProportionRow>
          <ProportionRow
            name="A tiny share stays visible"
            figure={formatShare(1, ACTIVE)}
            segments={[{ role: "part", value: 1 }]}
            total={ACTIVE}
          >
            <p>1 of {formatCount(ACTIVE)}</p>
          </ProportionRow>
          <ProportionRow
            name="Nearly all"
            figure={formatShare(ACTIVE - 1, ACTIVE)}
            segments={[{ role: "part", value: ACTIVE - 1 }]}
            total={ACTIVE}
          />
          <ProportionRow
            name="None"
            figure={formatShare(0, ACTIVE)}
            segments={[{ role: "part", value: 0 }]}
            total={ACTIVE}
          />
        </ProportionList>
      </>
    ),
  },

  {
    label: "ProportionBar on its own: yes and no on the track of all toilets",
    body: (
      <>
        <ProportionBar
          segments={[
            { role: "yes", value: 1896 },
            { role: "no", value: 2268 },
          ]}
          total={ACTIVE}
          label={`Gender neutral: ${formatCount(1896)} yes, ${formatCount(2268)} no, ${formatCount(ACTIVE - 1896 - 2268)} no answer`}
        />
      </>
    ),
  },

  {
    label: "StatTile, with a meter and with a Sparkline (a gap for two days not recorded)",
    body: (
      <>
        <div class={styles.tiles}>
          <StatTile
            label="On the map"
            value={formatCount(ACTIVE)}
            meta={`${formatChange(TREND[0], TREND[TREND.length - 1])} in 30 days`}
          >
            <Sparkline values={TREND} />
          </StatTile>
          <StatTile
            label="Verified in the last year"
            value={formatShare(VERIFIED, ACTIVE)}
            meta={`${formatCount(VERIFIED)} of ${formatCount(ACTIVE)}`}
          >
            <ProportionBar segments={[{ role: "part", value: VERIFIED }]} total={ACTIVE} />
          </StatTile>
          <StatTile label="Removed" value={formatCount(3402)} />
        </div>
      </>
    ),
  },
];
