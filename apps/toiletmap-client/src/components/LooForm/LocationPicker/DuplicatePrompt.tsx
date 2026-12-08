import { Button, Notice } from "toiletmap-design-system";
import { formatDistance, PICKER_DISTANCE } from "../geometry";
import { LOCATION_ERROR_ID } from "./ids";
import styles from "./LocationPicker.module.css";
import type { NearbyMatch } from "./nearby";

export interface DuplicatePromptProps {
  match: NearbyMatch;
  /** Save was blocked by it: it is the location's inline error. */
  blocked: boolean;
  /** The id of the question's text, which names the group. */
  labelId: string;
  /** "Edit that toilet". Without it, a link to its edit page is shown. */
  onEditExisting?: (id: string) => void;
  /** "Restore it". Without it, a link to its page is shown. */
  onRestoreExisting?: (id: string) => void;
  /** "No, this is a different toilet". */
  onNotTheSame: () => void;
}

/**
 * The duplicate question: is the toilet near the pin the same one? A group (fieldset) named by
 * its question; the picker focuses it (`data-focus="prompt"`) when it appears.
 */
export default function DuplicatePrompt({
  match,
  blocked: promptBlocked,
  labelId,
  onEditExisting,
  onRestoreExisting,
  onNotTheSame: notTheSame,
}: DuplicatePromptProps) {
  const distance = formatDistance(match.distance, PICKER_DISTANCE);
  const name = match.loo.name ?? "an unnamed toilet";
  return (
    // A group (fieldset) named by its question, focused when it appears.
    <fieldset
      class={styles.prompt}
      // Save was blocked by it: it is the location's inline error.
      id={promptBlocked ? LOCATION_ERROR_ID : undefined}
      aria-labelledby={labelId}
      tabIndex={-1}
      data-focus="prompt"
    >
      <Notice
        tone={promptBlocked ? "error" : "info"}
        size="compact"
        announce="off"
        title={
          <span id={labelId}>
            {match.kind === "active" ? (
              <>
                There's already a toilet {distance} away: <strong>{name}</strong>. Is it the same
                one?
              </>
            ) : (
              <>
                A removed toilet was recorded {distance} away. Is this the same toilet, back again?
              </>
            )}
          </span>
        }
        actions={
          <>
            {match.kind === "active" ? (
              onEditExisting ? (
                <Button
                  htmlElement="button"
                  type="button"
                  variant="primary"
                  onClick={() => onEditExisting(match.loo.id)}
                >
                  Edit that toilet
                </Button>
              ) : (
                <Button
                  htmlElement="a"
                  variant="primary"
                  href={`/loos/${encodeURIComponent(match.loo.id)}/edit`}
                >
                  Edit that toilet
                </Button>
              )
            ) : onRestoreExisting ? (
              <Button
                htmlElement="button"
                type="button"
                variant="primary"
                onClick={() => onRestoreExisting(match.loo.id)}
              >
                Restore it
              </Button>
            ) : (
              <Button
                htmlElement="a"
                variant="primary"
                href={`/loos/${encodeURIComponent(match.loo.id)}`}
              >
                Restore it
              </Button>
            )}
            <Button htmlElement="button" type="button" variant="secondary" onClick={notTheSame}>
              No, this is a different toilet
            </Button>
          </>
        }
      />
    </fieldset>
  );
}
