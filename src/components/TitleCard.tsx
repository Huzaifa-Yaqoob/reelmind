import { Link } from "react-router-dom";

import type { Title, TitleKind } from "../types";
import { Poster } from "./Poster";

const KIND_LABEL: Record<TitleKind, string> = {
  movie: "Film",
  tv: "Series",
  anime: "Anime",
};

export function TitleCard({ title }: { title: Title }) {
  const episodeNote =
    title.kind !== "movie" && title.episodeCount ? `${title.episodeCount} eps` : null;

  return (
    <Link
      to={`/title/${encodeURIComponent(title.id)}`}
      className="card"
      aria-label={`${title.title}${title.year ? ` (${title.year})` : ""}`}
    >
      <div className="card-poster">
        <Poster url={title.posterUrl} title={title.title} />
        <span className={`badge badge-${title.kind}`}>{KIND_LABEL[title.kind]}</span>
      </div>
      <div className="card-body">
        <h3 className="card-title">{title.title}</h3>
        <p className="card-meta">
          <span>{title.year ?? "Year unknown"}</span>
          {episodeNote ? <span className="dot" aria-hidden="true" /> : null}
          {episodeNote ? <span>{episodeNote}</span> : null}
        </p>
      </div>
    </Link>
  );
}
