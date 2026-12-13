import { useEffect, useState } from "react";

import { getTasteVocabulary } from "./api";
import type { TasteSnapshot } from "./types";

let cached: TasteSnapshot | null = null;
let inFlight: Promise<TasteSnapshot> | null = null;

/** The vocabulary comes from Rust so the UI can never drift from the stored contract. */
export function useTasteVocabulary(): TasteSnapshot | null {
  const [vocabulary, setVocabulary] = useState<TasteSnapshot | null>(cached);

  useEffect(() => {
    if (cached) return;
    if (!inFlight) {
      inFlight = getTasteVocabulary().then((value) => {
        cached = value;
        inFlight = null;
        return value;
      });
    }
    const request = inFlight;
    let cancelled = false;
    request
      .then((value) => {
        if (!cancelled) setVocabulary(value);
      })
      .catch(() => {
        inFlight = null;
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return vocabulary;
}
