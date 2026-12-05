import type { ReactNode } from "react";
import clsx from "clsx";

import { Loader } from "../loader/loader.tsx";

import styles from "./pending-region.module.css";

type PendingRegionProps = {
  children: ReactNode;
  label: string;
  pending: boolean;
  compact?: boolean;
  className?: string | undefined;
};

export function PendingRegion({
  children,
  label,
  pending,
  compact = false,
  className,
}: PendingRegionProps) {
  return (
    <div
      className={clsx(styles.region, compact && styles.compact, className)}
      aria-busy={pending}
    >
      <div className={styles.content} inert={pending}>
        {children}
      </div>
      {pending && (
        <div className={styles.pending}>
          <Loader compact={compact} label={label} />
        </div>
      )}
    </div>
  );
}
