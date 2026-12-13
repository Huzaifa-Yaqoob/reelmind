import { useCallback, useEffect, useMemo, useState } from "react";

import { getLibraryEntry, removeLibraryEntry, saveLibraryEntry } from "../api";
import { STATUS_HINT, STATUS_LABEL, STATUS_ORDER, aspectLabel, todayLocal } from "../labels";
import type { LibraryEntry, LibraryEntryInput, LibraryStatus } from "../types";
import { useTasteVocabulary } from "../useTaste";

interface Draft {
  status: LibraryStatus;
  rating: number | null;
  recommend: boolean;
  rewatchCount: number;
  lastWatchedAt: string;
  note: string;
  likedAspects: string[];
  dislikedAspects: string[];
  vibeTags: string[];
}

const EMPTY: Draft = {
  status: "wishlist",
  rating: null,
  recommend: false,
  rewatchCount: 0,
  lastWatchedAt: "",
  note: "",
  likedAspects: [],
  dislikedAspects: [],
  vibeTags: [],
};

function fromEntry(entry: LibraryEntry): Draft {
  return {
    status: entry.status,
    rating: entry.rating ?? null,
    recommend: entry.recommend,
    rewatchCount: entry.rewatchCount,
    lastWatchedAt: entry.lastWatchedAt ?? "",
    note: entry.note ?? "",
    likedAspects: entry.likedAspects,
    dislikedAspects: entry.dislikedAspects,
    vibeTags: entry.vibeTags,
  };
}

function serialise(draft: Draft): string {
  return JSON.stringify(draft);
}

interface Props {
  titleId: string;
  titleName: string;
  onSaved?: () => void;
  onRemoved?: () => void;
  heading?: string;
}

export function LibraryEditor({ titleId, titleName, onSaved, onRemoved, heading }: Props) {
  const vocabulary = useTasteVocabulary();
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [baseline, setBaseline] = useState<string>(serialise(EMPTY));
  const [exists, setExists] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedNote, setSavedNote] = useState<string | null>(null);
  const [side, setSide] = useState<"liked" | "disliked">("liked");
  const [tagInput, setTagInput] = useState("");
  const [tagError, setTagError] = useState<string | null>(null);

  const load = useCallback(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    getLibraryEntry(titleId)
      .then((item) => {
        if (cancelled) return;
        const next = item ? fromEntry(item.entry) : EMPTY;
        setDraft(next);
        setBaseline(serialise(next));
        setExists(Boolean(item));
        setLoading(false);
      })
      .catch((reason: unknown) => {
        if (cancelled) return;
        setError(String(reason));
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [titleId]);

  useEffect(load, [load]);

  const dirty = useMemo(() => serialise(draft) !== baseline, [draft, baseline]);

  const ratingNeedsReason =
    draft.rating !== null &&
    draft.likedAspects.length === 0 &&
    draft.dislikedAspects.length === 0;
  const wishlistRated = draft.status === "wishlist" && draft.rating !== null;
  const blocked = ratingNeedsReason || wishlistRated;

  function update(patch: Partial<Draft>) {
    setSavedNote(null);
    setDraft((previous) => ({ ...previous, ...patch }));
  }

  function chooseStatus(status: LibraryStatus) {
    const patch: Partial<Draft> = { status };
    if (status === "wishlist") {
      patch.rating = null;
    }
    if ((status === "watched" || status === "watching") && !draft.lastWatchedAt) {
      patch.lastWatchedAt = todayLocal();
    }
    update(patch);
  }

  function toggleAspect(word: string) {
    if (side === "liked") {
      update({
        likedAspects: draft.likedAspects.includes(word)
          ? draft.likedAspects.filter((value) => value !== word)
          : [...draft.likedAspects, word],
        dislikedAspects: draft.dislikedAspects.filter((value) => value !== word),
      });
    } else {
      update({
        dislikedAspects: draft.dislikedAspects.includes(word)
          ? draft.dislikedAspects.filter((value) => value !== word)
          : [...draft.dislikedAspects, word],
        likedAspects: draft.likedAspects.filter((value) => value !== word),
      });
    }
  }

  function addTag(raw: string) {
    const limit = vocabulary?.maxVibeTags ?? 8;
    const pieces = raw
      .split(",")
      .map((piece) => piece.trim().toLowerCase())
      .filter(Boolean);
    if (pieces.length === 0) return;

    let next = [...draft.vibeTags];
    for (const piece of pieces) {
      if (piece.length > 32) {
        setTagError("A vibe tag can be at most 32 characters.");
        return;
      }
      if (!next.includes(piece)) next.push(piece);
    }
    if (next.length > limit) {
      setTagError(`Keep at most ${limit} vibe tags.`);
      return;
    }
    setTagError(null);
    setTagInput("");
    update({ vibeTags: next });
  }

  function logRewatch() {
    update({
      rewatchCount: Math.min(1000, draft.rewatchCount + 1),
      lastWatchedAt: todayLocal(),
    });
  }

  async function save() {
    if (blocked) return;
    setSaving(true);
    setError(null);
    setSavedNote(null);

    const input: LibraryEntryInput = {
      titleId,
      status: draft.status,
      rating: draft.rating,
      recommend: draft.recommend,
      rewatchCount: draft.rewatchCount,
      lastWatchedAt: draft.lastWatchedAt || null,
      note: draft.note.trim() || null,
      likedAspects: draft.likedAspects,
      dislikedAspects: draft.dislikedAspects,
      vibeTags: draft.vibeTags,
    };

    try {
      const entry = await saveLibraryEntry(input);
      const next = fromEntry(entry);
      setDraft(next);
      setBaseline(serialise(next));
      setExists(true);
      setSavedNote("Saved on this machine.");
      onSaved?.();
    } catch (reason) {
      setError(String(reason));
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (!window.confirm(`Remove ${titleName} from your library? Your notes for it are deleted.`)) {
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await removeLibraryEntry(titleId);
      setDraft(EMPTY);
      setBaseline(serialise(EMPTY));
      setExists(false);
      setSavedNote("Removed from your library.");
      onRemoved?.();
    } catch (reason) {
      setError(String(reason));
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return (
      <section className="panel shelf-editor" aria-busy="true">
        <div className="skeleton skeleton-line wide" />
        <div className="skeleton skeleton-line" />
        <div className="skeleton skeleton-line short" />
      </section>
    );
  }

  const aspects = vocabulary?.aspects ?? [];

  return (
    <section className="panel shelf-editor">
      <div className="panel-head">
        <div>
          <p className="eyebrow">{heading ?? "Your shelf record"}</p>
          <h2>{exists ? "Your take" : "Add to your library"}</h2>
          <p>
            {exists
              ? "Change how this sits on your shelf, what worked, and what did not."
              : `Keep ${titleName} locally with your own status, rating and reasons.`}
          </p>
        </div>
        <span className={`shelf-status shelf-status-${draft.status}`}>
          {STATUS_LABEL[draft.status]}
        </span>
      </div>

      <div className="editor-block">
        <span className="field-label">Where it stands</span>
        <div className="segmented" role="group" aria-label="Library status">
          {STATUS_ORDER.map((status) => (
            <button
              key={status}
              type="button"
              className={draft.status === status ? "segmented-item is-active" : "segmented-item"}
              onClick={() => chooseStatus(status)}
              aria-pressed={draft.status === status}
              title={STATUS_HINT[status]}
            >
              {STATUS_LABEL[status]}
            </button>
          ))}
        </div>
      </div>

      <div className="editor-block">
        <div className="editor-label-row">
          <span className="field-label">Rating · half steps</span>
          <span className="rating-readout">
            {draft.rating === null ? "Unrated" : `${draft.rating.toFixed(1)} / 10`}
          </span>
        </div>
        <div className="rating-row">
          <input
            className="rating-slider"
            type="range"
            min={1}
            max={10}
            step={0.5}
            value={draft.rating ?? 5}
            onChange={(event) => update({ rating: Number(event.target.value) })}
            aria-label="Rating from 1 to 10 in half steps"
          />
          <button
            type="button"
            className="button button-quiet button-tiny"
            onClick={() => update({ rating: null })}
            disabled={draft.rating === null}
          >
            Clear
          </button>
        </div>
        <p className={`hint ${ratingNeedsReason ? "hint-warn" : ""}`}>
          {ratingNeedsReason
            ? "A rating needs at least one reason below: pick what worked or what did not."
            : "Whole and half steps only, from 1.0 to 10.0."}
        </p>
      </div>

      <div className="editor-block">
        <div className="editor-label-row">
          <span className="field-label">Structured taste</span>
          <div className="segmented segmented-small" role="group" aria-label="Aspect side">
            <button
              type="button"
              className={side === "liked" ? "segmented-item is-active" : "segmented-item"}
              onClick={() => setSide("liked")}
              aria-pressed={side === "liked"}
            >
              What worked
              {draft.likedAspects.length > 0 ? ` · ${draft.likedAspects.length}` : ""}
            </button>
            <button
              type="button"
              className={side === "disliked" ? "segmented-item is-active" : "segmented-item"}
              onClick={() => setSide("disliked")}
              aria-pressed={side === "disliked"}
            >
              What didn’t
              {draft.dislikedAspects.length > 0 ? ` · ${draft.dislikedAspects.length}` : ""}
            </button>
          </div>
        </div>

        <div className="chip-row">
          {aspects.map((word) => {
            const active = side === "liked"
              ? draft.likedAspects.includes(word)
              : draft.dislikedAspects.includes(word);
            const otherSide = side === "liked"
              ? draft.dislikedAspects.includes(word)
              : draft.likedAspects.includes(word);
            return (
              <button
                key={word}
                type="button"
                className={`chip ${active ? "chip-active" : ""} ${otherSide ? "chip-other" : ""}`}
                onClick={() => toggleAspect(word)}
                aria-pressed={active}
              >
                {aspectLabel(word)}
              </button>
            );
          })}
          {aspects.length === 0 ? <span className="muted">Loading vocabulary…</span> : null}
        </div>
        <p className="hint">
          A closed vocabulary, so the same words mean the same thing across every title.
        </p>
      </div>

      <div className="editor-block">
        <span className="field-label">Vibe tags</span>
        <div className="tag-input-row">
          <input
            className="input"
            value={tagInput}
            onChange={(event) => setTagInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === ",") {
                event.preventDefault();
                addTag(tagInput);
              }
            }}
            placeholder="cozy, slow burn, rewatchable…"
            aria-label="Add a vibe tag"
          />
          <button
            type="button"
            className="button"
            onClick={() => addTag(tagInput)}
            disabled={!tagInput.trim()}
          >
            Add
          </button>
        </div>
        {tagError ? <p className="hint hint-warn">{tagError}</p> : null}
        {draft.vibeTags.length > 0 ? (
          <div className="chip-row chip-row-tight">
            {draft.vibeTags.map((tag) => (
              <button
                key={tag}
                type="button"
                className="chip chip-active chip-removable"
                onClick={() => update({ vibeTags: draft.vibeTags.filter((value) => value !== tag) })}
                title="Remove this tag"
              >
                {tag} <span aria-hidden="true">×</span>
              </button>
            ))}
          </div>
        ) : null}
      </div>

      <div className="editor-two">
        <label className="switch">
          <input
            type="checkbox"
            checked={draft.recommend}
            onChange={(event) => update({ recommend: event.target.checked })}
          />
          <span className="switch-track" aria-hidden="true" />
          <span>
            <strong>Would recommend</strong>
            <small>You would tell a friend to watch this.</small>
          </span>
        </label>

        <div className="rewatch">
          <span className="field-label">Rewatches</span>
          <div className="stepper">
            <button
              type="button"
              className="stepper-button"
              onClick={() => update({ rewatchCount: Math.max(0, draft.rewatchCount - 1) })}
              disabled={draft.rewatchCount === 0}
              aria-label="Decrease rewatch count"
            >
              −
            </button>
            <output>{draft.rewatchCount}</output>
            <button
              type="button"
              className="stepper-button"
              onClick={() => update({ rewatchCount: Math.min(1000, draft.rewatchCount + 1) })}
              aria-label="Increase rewatch count"
            >
              +
            </button>
          </div>
          <button type="button" className="button button-tiny" onClick={logRewatch}>
            Log a rewatch today
          </button>
        </div>

        <div className="field">
          <label className="field-label" htmlFor={`last-watched-${titleId}`}>
            Last watched
          </label>
          <input
            id={`last-watched-${titleId}`}
            className="input"
            type="date"
            value={draft.lastWatchedAt}
            onChange={(event) => update({ lastWatchedAt: event.target.value })}
          />
        </div>
      </div>

      <div className="editor-block">
        <label className="field-label" htmlFor={`note-${titleId}`}>
          What you liked / what you didn’t
        </label>
        <textarea
          id={`note-${titleId}`}
          className="input textarea"
          rows={3}
          maxLength={4000}
          value={draft.note}
          onChange={(event) => update({ note: event.target.value })}
          placeholder="The one thing worth remembering about this."
        />
      </div>

      {error ? (
        <div className="banner banner-error" role="alert">
          <strong>That did not save.</strong>
          <p>{error}</p>
        </div>
      ) : null}
      {savedNote ? (
        <div className="banner banner-ok" role="status">
          {savedNote}
        </div>
      ) : null}
      {blocked && !error ? (
        <div className="banner banner-warn" role="status">
          {wishlistRated
            ? "Move this out of the wishlist before rating it."
            : "Pick at least one taste aspect to keep this rating."}
        </div>
      ) : null}

      <div className="actions">
        <button
          type="button"
          className="button button-primary"
          onClick={() => void save()}
          disabled={saving || !dirty || blocked}
        >
          {saving ? "Saving…" : exists ? "Save changes" : "Add to library"}
        </button>
        {exists ? (
          <button
            type="button"
            className="button button-quiet"
            onClick={() => void remove()}
            disabled={saving}
          >
            Remove from library
          </button>
        ) : null}
        {dirty && exists ? (
          <button
            type="button"
            className="button button-quiet"
            onClick={() => {
              const next = JSON.parse(baseline) as Draft;
              setDraft(next);
              setError(null);
            }}
            disabled={saving}
          >
            Discard changes
          </button>
        ) : null}
      </div>
    </section>
  );
}
