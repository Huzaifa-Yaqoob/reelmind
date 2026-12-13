import { useState } from "react";

interface PosterProps {
  url?: string | null;
  title: string;
  className?: string;
}

function initials(title: string): string {
  return title
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0])
    .join("")
    .toUpperCase();
}

export function Poster({ url, title, className = "" }: PosterProps) {
  const [failed, setFailed] = useState(false);

  if (!url || failed) {
    return (
      <div className={`poster poster-fallback ${className}`} aria-hidden="true">
        <span>{initials(title)}</span>
      </div>
    );
  }

  return (
    <img
      className={`poster ${className}`}
      src={url}
      alt=""
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
    />
  );
}
