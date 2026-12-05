import clsx from "clsx";

import loaderImg from "./lucik.png";

import s from "./loader.module.css";

type LoaderProps = {
  compact?: boolean;
  label?: string;
};

export function Loader({ compact = false, label }: LoaderProps) {
  return (
    <div
      className={clsx(s.container, compact && s.compact)}
      {...(label
        ? { role: "status", "aria-label": label }
        : { "aria-hidden": true })}
    >
      <img src={loaderImg} className={s.img} alt="" />
    </div>
  );
}
