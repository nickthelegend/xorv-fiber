import { useId } from "react";
import { PRODUCT_NAME } from "../config";

/** The beam X: two patch beams crossing, one passing over the other, in the violet→cyan beam gradient. */
export function MarkIcon({ size = 28, knockout = "var(--mark-knockout)" }: { size?: number; knockout?: string }) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={`mx-${id}`} x1="4" y1="4" x2="28" y2="28" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#8f72ff" />
          <stop offset="1" stopColor="#3ddcff" />
        </linearGradient>
      </defs>
      <path d="M7 25 L25 7" stroke={`url(#mx-${id})`} strokeWidth="5" strokeLinecap="round" fill="none" />
      <path d="M7 7 L25 25" stroke={knockout} strokeWidth="9" strokeLinecap="round" fill="none" />
      <path d="M7 7 L25 25" stroke={`url(#mx-${id})`} strokeWidth="5" strokeLinecap="round" fill="none" />
    </svg>
  );
}

export function Wordmark({ size = 26 }: { size?: number }) {
  return (
    <span className="wordmark">
      <MarkIcon size={size} />
      <span className="wordmark-text">{PRODUCT_NAME}</span>
    </span>
  );
}
