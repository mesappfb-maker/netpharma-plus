import { Fragment } from "react";

export interface BrandLockupProps {
  pharmacyName: string;
  baseline?: string;
  variant?: "dark" | "light";
  className?: string;
}

function BrandName({ name }: { name: string }) {
  const parts = name.split("&");
  if (parts.length < 2) return <>{name}</>;
  return (
    <>
      {parts.map((part, index) => (
        <Fragment key={index}>
          {index > 0 ? <em className="brand-lockup__amp">&amp;</em> : null}
          {index > 0 ? part.trimStart() : part.trimEnd()}
        </Fragment>
      ))}
    </>
  );
}

export function BrandLockup({
  pharmacyName,
  baseline,
  variant = "dark",
  className,
}: BrandLockupProps) {
  const classes = [
    "brand-lockup",
    variant === "light" ? "brand-lockup--light" : "",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <span className={classes}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={variant === "light" ? "/brand/embleme-clair.svg" : "/brand/embleme.svg"}
        alt=""
        width={46}
        height={46}
        className="brand-lockup__emblem"
      />
      <span className="brand-lockup__text">
        <span className="brand-lockup__name">
          <BrandName name={pharmacyName} />
        </span>
        {baseline ? <span className="brand-lockup__base">{baseline}</span> : null}
      </span>
    </span>
  );
}
