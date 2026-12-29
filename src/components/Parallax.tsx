"use client";

import { useEffect, useRef } from "react";
import type { ReactNode } from "react";

export interface ParallaxProps {
  children: ReactNode;
  className?: string;
  speed?: number;
  clamp?: number;
}

export function Parallax({ children, className, speed = 0.1, clamp = 80 }: ParallaxProps) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;

    let frame = 0;
    let visible = false;

    const update = () => {
      frame = 0;
      const rect = node.getBoundingClientRect();
      const viewport = window.innerHeight || 1;
      const center = rect.top + rect.height / 2 - viewport / 2;
      const offset = Math.max(-clamp, Math.min(clamp, -center * speed));
      node.style.setProperty("--parallax-y", `${offset.toFixed(1)}px`);
    };
    const request = () => {
      if (!visible || frame) return;
      frame = window.requestAnimationFrame(update);
    };
    let observer: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== "undefined") {
      observer = new IntersectionObserver(
        (entries) => {
          visible = entries[0]?.isIntersecting ?? false;
          if (visible) request();
        },
        { rootMargin: "140px 0px" }
      );
      observer.observe(node);
    } else {
      visible = true;
    }
    window.addEventListener("scroll", request, { passive: true });
    window.addEventListener("resize", request);
    update();

    return () => {
      observer?.disconnect();
      window.removeEventListener("scroll", request);
      window.removeEventListener("resize", request);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [speed, clamp]);

  return (
    <div ref={ref} className={`parallax${className ? ` ${className}` : ""}`}>
      {children}
    </div>
  );
}
