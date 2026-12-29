"use client";

import type { ReactNode } from "react";

export function ConfirmSubmit({
  message,
  className = "link-btn link-btn--danger",
  children,
  title,
}: {
  message: string;
  className?: string;
  children: ReactNode;
  title?: string;
}) {
  return (
    <button
      type="submit"
      className={className}
      title={title}
      onClick={(event) => {
        if (!window.confirm(message)) {
          event.preventDefault();
        }
      }}
    >
      {children}
    </button>
  );
}
