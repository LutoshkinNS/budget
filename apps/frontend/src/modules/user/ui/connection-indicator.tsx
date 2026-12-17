import {
  type ConnectionIndicatorProps,
  INDICATOR_STATE,
  useConnectionIndicator,
} from "../model/use-connection-indicator.ts";

import styles from "./connection-indicator.module.css";

export function ConnectionIndicator(props: ConnectionIndicatorProps) {
  const { state, showNotification } = useConnectionIndicator(props);
  if (state === INDICATOR_STATE.hidden) return null;
  if (state === INDICATOR_STATE.failed) {
    return (
      <button
        type="button"
        className={styles.button}
        aria-label="Проверить соединение"
        onClick={showNotification}
      >
        <span className={styles.failed} aria-hidden="true" />
      </button>
    );
  }
  return (
    <span
      className={styles.indicator}
      role="status"
      aria-label={
        state === INDICATOR_STATE.waiting
          ? "Проверяем соединение"
          : "Соединение восстановлено"
      }
    >
      <span
        className={
          state === INDICATOR_STATE.waiting ? styles.waiting : styles.success
        }
        aria-hidden="true"
      />
    </span>
  );
}
