import type { LibraryStatus, TitleKind } from "./types";

export const KIND_LABEL: Record<TitleKind, string> = {
  movie: "Film",
  tv: "Series",
  anime: "Anime",
};

export const STATUS_LABEL: Record<LibraryStatus, string> = {
  wishlist: "Wishlist",
  watching: "Watching",
  watched: "Watched",
  dropped: "Dropped",
};

export const STATUS_ORDER: LibraryStatus[] = ["wishlist", "watching", "watched", "dropped"];

export const STATUS_HINT: Record<LibraryStatus, string> = {
  wishlist: "Saved for later",
  watching: "In progress",
  watched: "Finished",
  dropped: "Stopped watching",
};

export function aspectLabel(value: string): string {
  const spaced = value.replace(/-/g, " ");
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

export function todayLocal(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export function formatDate(value?: string | null): string {
  if (!value) return "";
  const [year, month, day] = value.split("-");
  if (!year || !month || !day) return value;
  return `${day}/${month}/${year}`;
}
