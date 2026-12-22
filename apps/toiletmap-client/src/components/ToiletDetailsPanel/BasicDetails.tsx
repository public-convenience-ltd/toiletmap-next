import { Button, Center, Icon, Notice } from "toiletmap-design-system";
import type { LatLng } from "../LooForm/geometry";
import { TRY_AGAIN_LABEL } from "../LooMap/messages";
import type { BasicToilet } from "../LooMap/selection";
import { directionsUrl, distanceText, maskFeatureGroups, UNNAMED_TOILET } from "./format";
import { DirectionsButton, PanelBody, type PanelFrame } from "./PanelBody";
import { Features } from "./ToiletDetails";
import styles from "./ToiletDetailsPanel.module.css";

export interface BasicDetailsProps {
  frame: PanelFrame;
  toilet: BasicToilet;
  /** Why the details aren't here (the map's live region announces it: this copy is shown). */
  notice?: string;
  /** "Try again": asks for the details again. */
  onRetry?: () => void;
  /** That request is in flight. */
  retrying?: boolean;
  userLocation?: LatLng | null;
}

/**
 * A toilet's basic panel, for when its details couldn't be loaded and none are saved on the
 * device: what the map data knows. The name the panel gives a toilet with no name, why there
 * is nothing more (with "Try again"), the features its filter mask says it has (yes only: an
 * unset bit can't tell "no" from "not known"; the ALL_GENDER bit also says it is for everyone) and Directions to its marker's position. Nothing
 * that would need the details (opening hours, fee, notes, dates, actions) is shown, not even
 * as unknown.
 */
export function BasicDetails({
  frame,
  toilet,
  notice,
  onRetry,
  retrying = false,
  userLocation = null,
}: BasicDetailsProps) {
  const groups = maskFeatureGroups(toilet.filterMask);
  const notices = notice ? (
    <div className={styles.notices}>
      <Notice
        tone="warning"
        size="compact"
        announce="off"
        actions={
          onRetry && (
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                if (!retrying) onRetry();
              }}
              aria-busy={retrying}
            >
              <span>{TRY_AGAIN_LABEL}</span>
              {retrying && <Icon icon="spinner" spin />}
            </Button>
          )
        }
      >
        {notice}
      </Notice>
    </div>
  ) : null;

  return (
    <Center gutter>
      <PanelBody
        frame={frame}
        name={UNNAMED_TOILET}
        distance={distanceText(userLocation, toilet.location)}
        notices={notices}
        actions={<DirectionsButton href={directionsUrl(toilet.location)} />}
        columns={groups.whoFor || groups.features.length > 0 ? <Features groups={groups} /> : null}
      />
    </Center>
  );
}
